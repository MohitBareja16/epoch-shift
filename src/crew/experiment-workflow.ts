/**
 * One experiment attempt as an Omega workflow. ShiftCheckpoint stays the durable record of side effects:
 * every step reads it first and skips work that is already done, so a step can safely run again after a
 * crash, or in a fresh Omega run when the Omega checkpoint is unusable.
 *
 * No step sets a timeout and Omega applies none by default: a Kaggle training step may run for 30 minutes or more.
 */
import { randomUUID } from "node:crypto";
import { mkdir, open, readFile, rename, unlink } from "node:fs/promises";
import { dirname, join } from "node:path";
import {
  AgentWorkflowRunner, OmegaRuntime, ToolRegistry, defineWorkflow, inputStep, outputStep, tool, toolStep, workflowEdge,
  type AgentWorkflowCheckpoint, type AgentWorkflowStreamEvent, type JsonObject, type ToolDefinition,
} from "@future-agi/omega-core";
import { saveCheckpoint } from "../checkpoint.ts";
import type { VerificationResult } from "../gates/verifier.ts";
import { appendEvent, redactText } from "../logger.ts";
import type { GateResult, RunHandle, RunReceipt, RunStatusSnapshot, ShiftCheckpoint, StepName } from "../types.ts";
import type { WorkflowInput, WorkflowServices } from "./workflow.ts";

const ORDER: StepName[] = ["PLANNED", "HYPOTHESIS_READY", "CODE_EDITED", "SCOPE_CHECKED", "RUNNING", "ARTIFACTS_FETCHED", "VERIFIED", "PR_OPENED", "SONAR_CHECKED", "RECEIPT_WRITTEN"];
const REVISABLE: RunReceipt["outcome"][] = ["BLOCKED_SCOPE", "BLOCKED_INVALID_METRICS", "BLOCKED_GATE"];
const FAILED_RUNNER_STATES = new Set(["failed", "cancelled", "timed_out", "unknown"]);

type ActiveRun = NonNullable<ShiftCheckpoint["activeRun"]>;

export interface ExperimentContext {
  input: WorkflowInput;
  services: WorkflowServices;
  checkpoint: ShiftCheckpoint;
  active: ActiveRun;
  runsDir: string;
  /** In-memory only; recomputed after a restart so they never enter an Omega checkpoint. */
  verification?: VerificationResult;
  gate?: GateResult;
  /** How the run concluded: a written receipt, or a scheduled revision. */
  receipt?: RunReceipt;
  revise?: boolean;
  stepStarted?: boolean;
  /** Original error from the record step; Omega masks tool errors. */
  failure?: { error: unknown };
}

/** The only data passed between steps: ids and statuses. */
type StepResult =
  | { status: "ok" | "recorded" | "revise" }
  | { status: "blocked"; outcome: RunReceipt["outcome"]; unexpected: boolean };

const OK: StepResult = { status: "ok" };

/** Attribute an unexpected step failure to the last durable step that was reached. */
export function outcomeForFailedStep(step: StepName): RunReceipt["outcome"] {
  switch (step) {
    case "PLANNED":
    case "HYPOTHESIS_READY": return "BLOCKED_TIRION";
    case "CODE_EDITED": return "BLOCKED_SCOPE";
    case "SCOPE_CHECKED":
    case "RUNNING": return "BLOCKED_RUNNER";
    case "ARTIFACTS_FETCHED": return "BLOCKED_INVALID_METRICS";
    default: return "BLOCKED_GATE";
  }
}

export function describeFailure(error: unknown): string {
  const message = redactText(error instanceof Error ? error.message : String(error)).trim();
  return message.length > 600 ? `${message.slice(0, 200)} … ${message.slice(-400)}` : message;
}

function notPast(context: ExperimentContext, step: StepName): boolean {
  return ORDER.indexOf(context.active.step) <= ORDER.indexOf(step);
}

async function save(context: ExperimentContext): Promise<void> {
  context.checkpoint.updatedAt = new Date().toISOString();
  await saveCheckpoint(context.input.shiftId, context.checkpoint, context.runsDir);
}

async function logEvent(context: ExperimentContext, event: string, detail: Record<string, unknown>, role: "system" | "runner" = "system"): Promise<void> {
  await appendEvent(context.input.shiftId, { runId: context.input.runId, role, event, step: context.active.step, detail }, context.runsDir);
}

async function persist(context: ExperimentContext, step: StepName): Promise<void> {
  context.active.step = step;
  await save(context);
  await logEvent(context, "workflow_step", { attempt: context.active.attempt });
}

/** The note is kept in ShiftCheckpoint, so the record step still has it after a restart. */
async function block(context: ExperimentContext, outcome: RunReceipt["outcome"], note: string, unexpected = false): Promise<StepResult> {
  context.active.lastFailureFeedback = note;
  await save(context);
  return { status: "blocked", outcome, unexpected };
}

function scopeViolation(files: string[], input: WorkflowInput): string | null {
  const outside = files.filter((file) => !input.allowedEditPaths.includes(file));
  const frozen = files.filter((file) => input.frozenPaths.some((path) => file === path || file.startsWith(`${path}/`)));
  return outside.length > 0 || frozen.length > 0 ? `Scope check failed: outside=${outside.join(",")}; frozen=${frozen.join(",")}` : null;
}

async function ensureVerification(context: ExperimentContext): Promise<VerificationResult> {
  const { input, services } = context;
  context.verification ??= await services.verify({ changedFiles: await services.changedFiles(input.worktreeDir, input.baseSha), artifactDir: input.artifactDir });
  return context.verification;
}

async function ensureGate(context: ExperimentContext): Promise<GateResult> {
  const { input, services, active } = context;
  context.gate ??= await services.checkSonar({ branch: active.branch, commitSha: active.commitSha ?? input.baseSha, draftPrUrl: active.draftPrUrl ?? "" });
  return context.gate;
}

async function propose(context: ExperimentContext): Promise<StepResult> {
  const { input, services, checkpoint, active } = context;
  if (!notPast(context, "PLANNED")) return OK;
  await persist(context, "PLANNED");
  active.hypothesis = await services.propose({ receipts: input.receipts, seenFingerprints: checkpoint.seenHypothesisFingerprints, retryFeedback: active.lastFailureFeedback });
  checkpoint.seenHypothesisFingerprints.push(active.hypothesis.fingerprint);
  await persist(context, "HYPOTHESIS_READY");
  return OK;
}

async function edit(context: ExperimentContext): Promise<StepResult> {
  const { input, services, active } = context;
  if (!notPast(context, "HYPOTHESIS_READY")) return OK;
  if (!active.hypothesis) throw new Error("Cannot edit without a checkpointed hypothesis");
  const startSha = active.commitSha ?? input.baseSha;
  await services.resetWorktree(input.worktreeDir, startSha);
  await services.edit({ attempt: active.attempt, worktreeDir: input.worktreeDir, hypothesis: active.hypothesis, retryFeedback: active.lastFailureFeedback });
  const edited = await services.changedFiles(input.worktreeDir, startSha);
  if (edited.length === 0) return block(context, "BLOCKED_TIRION", "Tirion produced no diff");
  const violation = scopeViolation(edited, input);
  if (violation) return block(context, "BLOCKED_SCOPE", violation);
  active.commitSha = await services.commit(input.worktreeDir, input.allowedEditPaths, input.runId);
  await persist(context, "CODE_EDITED");
  return OK;
}

async function scope(context: ExperimentContext): Promise<StepResult> {
  const { input, services } = context;
  if (!notPast(context, "SCOPE_CHECKED")) return OK;
  const files = await services.changedFiles(input.worktreeDir, input.baseSha);
  const violation = scopeViolation(files, input);
  if (context.active.step === "CODE_EDITED") await persist(context, "SCOPE_CHECKED");
  if (files.length === 0) return block(context, "BLOCKED_TIRION", "Tirion produced no diff");
  return violation ? block(context, "BLOCKED_SCOPE", violation) : OK;
}

async function recordRunner(context: ExperimentContext, event: string): Promise<void> {
  const handle = context.active.runnerHandle;
  await logEvent(context, event, { attempt: context.active.attempt, runner: handle?.runner, kernelRef: handle?.kernelRef, pid: handle?.pid }, "runner");
}

/** Submit a new job, or reattach to the saved one. A saved handle is never submitted again. */
async function startOrReattach(context: ExperimentContext): Promise<{ handle: RunHandle; status?: RunStatusSnapshot }> {
  const { input, services, active } = context;
  if (active.step !== "RUNNING") {
    const handle = await services.runner.submit({ shiftId: input.shiftId, runId: input.runId, attempt: active.attempt, worktreeDir: input.worktreeDir, artifactDir: input.artifactDir, seed: input.seed });
    active.runnerHandle = handle;
    await persist(context, "RUNNING");
    await recordRunner(context, "runner_submitted");
    return { handle };
  }
  if (!active.runnerHandle) throw new Error("Cannot resume training without a checkpointed runner handle");
  const status = await services.runner.reattach(active.runnerHandle);
  await recordRunner(context, "runner_reattached");
  return { handle: active.runnerHandle, status };
}

function wait(context: ExperimentContext): Promise<void> {
  const milliseconds = context.input.pollIntervalMs ?? 1000;
  if (context.services.sleep) return context.services.sleep(milliseconds);
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

async function pollUntilDone(context: ExperimentContext, handle: RunHandle, first?: RunStatusSnapshot): Promise<RunStatusSnapshot> {
  let status = first;
  while (!status || (status.state !== "completed" && !FAILED_RUNNER_STATES.has(status.state))) {
    await wait(context);
    status = await context.services.runner.poll(handle);
  }
  return status;
}

async function train(context: ExperimentContext): Promise<StepResult> {
  if (!notPast(context, "RUNNING")) return OK;
  const { handle, status } = await startOrReattach(context);
  const final = await pollUntilDone(context, handle, status);
  if (final.state !== "completed") return block(context, "BLOCKED_RUNNER", final.message ?? final.state);
  await context.services.runner.fetchArtifacts(handle);
  await persist(context, "ARTIFACTS_FETCHED");
  return OK;
}

async function verify(context: ExperimentContext): Promise<StepResult> {
  const { step } = context.active;
  if (step !== "ARTIFACTS_FETCHED" && step !== "VERIFIED") return OK;
  const verification = await ensureVerification(context);
  if (step === "ARTIFACTS_FETCHED") await persist(context, "VERIFIED");
  return verification.passed ? OK : block(context, verification.outcome, verification.errors.join("; "));
}

async function publish(context: ExperimentContext): Promise<StepResult> {
  const { input, services, active } = context;
  if (active.step !== "VERIFIED") return OK;
  const verification = await ensureVerification(context);
  active.draftPrUrl = await services.createPullRequest({ branch: active.branch, runId: active.runId, commitSha: active.commitSha ?? input.baseSha, hypothesis: active.hypothesis, verification });
  await persist(context, "PR_OPENED");
  return OK;
}

function gateNote(gate: GateResult): string {
  return gate.failedConditions?.join("; ") ?? gate.status;
}

async function gate(context: ExperimentContext): Promise<StepResult> {
  const { step } = context.active;
  if (step !== "PR_OPENED" && step !== "SONAR_CHECKED") return OK;
  const result = await ensureGate(context);
  if (step === "PR_OPENED") await persist(context, "SONAR_CHECKED");
  return result.status === "OK" ? OK : block(context, "BLOCKED_GATE", gateNote(result));
}

export async function recordBlocked(context: ExperimentContext, outcome: RunReceipt["outcome"], note: string, verification?: VerificationResult | null, sonarGate?: GateResult | null): Promise<void> {
  const { input, services, checkpoint, active } = context;
  const receipt: RunReceipt = { schemaVersion: 1, shiftId: input.shiftId, runId: input.runId, attempt: active.attempt, outcome, hypothesis: active.hypothesis, branch: active.branch, commitSha: active.commitSha, changedFiles: [], runnerHandle: active.runnerHandle, metrics: verification?.metrics ?? null, baselineScore: input.baselineScore, previousBestScore: input.bestScore, deltaFromBest: verification?.delta ?? null, overfitGap: verification?.overfitGap ?? null, verifierErrors: verification?.errors ?? [note], sonarGate: sonarGate ?? null, draftPrUrl: active.draftPrUrl, startedAt: input.startedAt, finishedAt: new Date().toISOString(), durationSeconds: verification?.metrics?.durationSeconds ?? 0, honestNote: note, baseRunId: active.baseRunId };
  await services.writeReceipt(receipt);
  active.step = "RECEIPT_WRITTEN";
  checkpoint.completedRunIds.push(input.runId);
  checkpoint.activeRun = null;
  await save(context);
  await logEvent(context, "receipt_written", { outcome });
  context.receipt = receipt;
}

function canRevise(context: ExperimentContext, outcome: RunReceipt["outcome"]): boolean {
  if (context.active.attempt >= (context.input.maxRevisionsPerRun ?? 1)) return false;
  if (outcome === "BLOCKED_GATE" && context.gate?.status !== "ERROR") return false;
  return REVISABLE.includes(outcome);
}

async function scheduleRevision(context: ExperimentContext): Promise<StepResult> {
  const { active } = context;
  active.attempt += 1;
  active.runnerHandle = null;
  active.draftPrUrl = null;
  active.step = "HYPOTHESIS_READY";
  await save(context);
  context.revise = true;
  return { status: "revise" };
}

async function concludeBlocked(context: ExperimentContext, outcome: RunReceipt["outcome"], unexpected: boolean): Promise<StepResult> {
  const note = context.active.lastFailureFeedback ?? outcome;
  if (unexpected) {
    await recordBlocked(context, outcome, note);
    return { status: "recorded" };
  }
  if (context.active.step === "VERIFIED" || context.active.step === "SONAR_CHECKED") await ensureVerification(context);
  if (context.active.step === "SONAR_CHECKED") await ensureGate(context);
  if (canRevise(context, outcome)) return scheduleRevision(context);
  await recordBlocked(context, outcome, note, context.verification, context.gate);
  return { status: "recorded" };
}

function createReceipt(context: ExperimentContext, verification: VerificationResult, sonarGate: GateResult | null, changedFiles: string[]): RunReceipt {
  const { input, active } = context;
  const metrics = verification.metrics;
  const passedGate = sonarGate?.status === "OK";
  return { schemaVersion: 1, shiftId: input.shiftId, runId: input.runId, attempt: active.attempt, outcome: passedGate ? "READY_FOR_REVIEW" : verification.outcome, hypothesis: active.hypothesis, branch: active.branch, commitSha: active.commitSha, changedFiles, runnerHandle: active.runnerHandle, metrics, baselineScore: input.baselineScore, previousBestScore: input.bestScore, deltaFromBest: verification.delta, overfitGap: verification.overfitGap, verifierErrors: verification.errors, sonarGate, draftPrUrl: active.draftPrUrl, startedAt: input.startedAt, finishedAt: new Date().toISOString(), durationSeconds: metrics?.durationSeconds ?? 0, honestNote: passedGate ? "Metrics passed deterministic verification and SonarQube quality gate." : verification.errors.join("; "), baseRunId: active.baseRunId };
}

async function concludePassed(context: ExperimentContext): Promise<StepResult> {
  const { input, services, checkpoint, active } = context;
  const verification = await ensureVerification(context);
  const sonarGate = active.step === "SONAR_CHECKED" ? await ensureGate(context) : null;
  // After a restart the gate is asked again, and its current answer counts.
  if (sonarGate && sonarGate.status !== "OK") {
    active.lastFailureFeedback = gateNote(sonarGate);
    return concludeBlocked(context, "BLOCKED_GATE", false);
  }
  const receipt = createReceipt(context, verification, sonarGate, await services.changedFiles(input.worktreeDir, input.baseSha));
  await services.writeReceipt(receipt);
  await persist(context, "RECEIPT_WRITTEN");
  checkpoint.completedRunIds.push(input.runId);
  checkpoint.bestScore = verification.metrics?.cvScore ?? checkpoint.bestScore;
  checkpoint.bestRunId = input.runId;
  checkpoint.bestCommitSha = active.commitSha;
  checkpoint.activeRun = null;
  await saveCheckpoint(input.shiftId, checkpoint, context.runsDir);
  context.receipt = receipt;
  return { status: "recorded" };
}

/** `args` is the tool result of the step that led here. */
async function record(context: ExperimentContext, args: JsonObject): Promise<StepResult> {
  const previous = args.content as StepResult | undefined;
  try {
    if (previous?.status === "blocked") return await concludeBlocked(context, previous.outcome, previous.unexpected);
    if (previous?.status !== "ok") throw new Error("Record step received no step status");
    return await concludePassed(context);
  } catch (error) {
    context.failure = { error };
    throw error;
  }
}

/** Turn an unexpected error into a blocked status, so the graph routes to record. */
async function guarded(context: ExperimentContext, body: (context: ExperimentContext) => Promise<StepResult>): Promise<StepResult> {
  try {
    return await body(context);
  } catch (error) {
    const { step, attempt } = context.active;
    const note = `Unexpected failure after step ${step}: ${describeFailure(error)}`;
    await logEvent(context, "run_failed", { attempt, error: note });
    return block(context, outcomeForFailedStep(step), note, true);
  }
}

interface StepDefinition {
  id: string;
  label: string;
  description: string;
  run(context: ExperimentContext, args: JsonObject): Promise<StepResult>;
  /** Least ShiftCheckpoint step that must have been saved if this step reported "ok". */
  reaches: StepName;
}

const STEPS: StepDefinition[] = [
  { id: "propose", label: "Propose a hypothesis", description: "The Analyst proposes one experiment idea that has not been tried.", reaches: "HYPOTHESIS_READY", run: (context) => guarded(context, propose) },
  { id: "edit", label: "Edit the code", description: "Tirion Engineer implements the idea in the isolated worktree and the change is committed.", reaches: "CODE_EDITED", run: (context) => guarded(context, edit) },
  { id: "scope", label: "Check the edit scope", description: "Only allowed files may change, and frozen files must not.", reaches: "SCOPE_CHECKED", run: (context) => guarded(context, scope) },
  { id: "train", label: "Train the model", description: "Submit the job or reattach to it, wait for it to finish and fetch its artifacts.", reaches: "ARTIFACTS_FETCHED", run: (context) => guarded(context, train) },
  { id: "verify", label: "Verify the metrics", description: "Deterministic checks of the metrics against the baseline and best score.", reaches: "VERIFIED", run: (context) => guarded(context, verify) },
  { id: "publish", label: "Open a draft PR", description: "Push the candidate branch and open or update its draft pull request.", reaches: "PR_OPENED", run: (context) => guarded(context, publish) },
  { id: "gate", label: "Check the quality gate", description: "Wait for the SonarQube quality gate of the exact commit.", reaches: "SONAR_CHECKED", run: (context) => guarded(context, gate) },
  { id: "record", label: "Record the result", description: "Write the receipt, or send a fixable failure back to Tirion as a revision.", reaches: "RECEIPT_WRITTEN", run: record },
];

function stepTool(context: ExperimentContext, step: StepDefinition): ToolDefinition {
  return tool({
    name: `epochshift_${step.id}`,
    description: step.description,
    inputSchema: { type: "object", properties: {}, additionalProperties: true },
    // Safe to run again after an interruption: ShiftCheckpoint records each side effect.
    annotations: { idempotent: true },
    async execute(args: JsonObject) {
      context.stepStarted = true;
      return { ...await step.run(context, args) };
    },
  });
}

function statusIs(status: "ok" | "blocked") {
  return { condition: { path: "output.content.status", equals: status } };
}

function buildEdges() {
  const ids = STEPS.map((step) => step.id);
  const guardedIds = ids.slice(0, -2);
  return [
    workflowEdge("input", ids[0] as string),
    ...guardedIds.flatMap((id, index) => [
      workflowEdge(id, ids[index + 1] as string, { label: "passed", ...statusIs("ok") }),
      workflowEdge(id, "record", { label: "blocked", ...statusIs("blocked") }),
    ]),
    workflowEdge("gate", "record"),
    workflowEdge("record", "output"),
  ];
}

export function experimentWorkflow(context: ExperimentContext) {
  return defineWorkflow({
    id: "epochshift-experiment",
    name: "EpochShift experiment",
    description: "One bounded experiment: propose, edit, train, verify, publish and record.",
    steps: [
      inputStep("input", { label: "Experiment", description: "Shift, run and attempt ids." }),
      ...STEPS.map((step) => toolStep(step.id, stepTool(context, step), { label: step.label, description: step.description })),
      outputStep("output", { label: "Result", description: "How the attempt concluded." }),
    ],
    edges: buildEdges(),
  });
}

function omegaCheckpointPath(context: ExperimentContext): string {
  return join(context.runsDir, context.input.shiftId, "omega", `${context.input.runId}-a${context.active.attempt}.json`);
}

async function writeOmegaCheckpoint(path: string, checkpoint: AgentWorkflowCheckpoint): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const temporary = join(dirname(path), `.omega-${randomUUID()}.tmp`);
  const handle = await open(temporary, "wx", 0o600);
  try {
    await handle.writeFile(`${JSON.stringify(checkpoint)}\n`, "utf8");
    await handle.sync();
    await handle.close();
    await rename(temporary, path);
  } catch (error) {
    await handle.close();
    await unlink(temporary).catch(() => undefined);
    throw error;
  }
}

/** A checkpoint that claims more progress than ShiftCheckpoint recorded is stale. */
function agreesWithShiftCheckpoint(context: ExperimentContext, saved: AgentWorkflowCheckpoint): boolean {
  const outputs = saved.state.nodes as Record<string, { content?: StepResult }>;
  return saved.completedNodeIds.every((id) => {
    const step = STEPS.find((candidate) => candidate.id === id);
    return !step || outputs[id]?.content?.status === "blocked" || ORDER.indexOf(context.active.step) >= ORDER.indexOf(step.reaches);
  });
}

/** Null when the file is missing, corrupt or stale; the caller then continues from ShiftCheckpoint. */
async function loadOmegaCheckpoint(context: ExperimentContext, path: string): Promise<AgentWorkflowCheckpoint | null> {
  try {
    const saved = JSON.parse(await readFile(path, "utf8")) as AgentWorkflowCheckpoint;
    return saved.phase !== "finished" && agreesWithShiftCheckpoint(context, saved) ? saved : null;
  } catch {
    // Unreadable or malformed: the Omega file only saves repeat work, so it is not needed to continue.
    return null;
  }
}

function concluded(context: ExperimentContext): boolean {
  return context.receipt !== undefined || context.revise === true;
}

/** Run one attempt until it has written a receipt or scheduled a revision. */
export async function runExperimentAttempt(context: ExperimentContext): Promise<void> {
  const path = omegaCheckpointPath(context);
  const attempt = context.active.attempt;
  const definition = experimentWorkflow(context);
  const registry = new ToolRegistry();
  for (const stepDefinition of definition.tools) registry.register(stepDefinition);
  const runner = new AgentWorkflowRunner({
    runtime: new OmegaRuntime({ tools: registry }),
    // ShiftCheckpoint is the side-effect journal; an interrupted step must run again.
    journal: false,
    durability: "sync",
    onCheckpoint: (checkpoint) => writeOmegaCheckpoint(path, checkpoint),
    onEvent: async (event: AgentWorkflowStreamEvent) => {
      if (event.kind === "workflow.step.finished" && event.nodeKind === "tool") await logEvent(context, "omega_step_finished", { step: event.nodeId });
    },
  });
  const input = { input: { shiftId: context.input.shiftId, runId: context.input.runId, attempt } };
  const saved = await loadOmegaCheckpoint(context, path);
  if (saved) {
    await logEvent(context, "omega_workflow_resumed", { attempt, completedStepIds: saved.completedNodeIds, nextStepIds: saved.nextNodeIds });
    try {
      await runner.resume(definition.workflow, input, { checkpoint: saved });
    } catch (error) {
      // Refused before any step ran (changed graph or invalid checkpoint): start a fresh run below.
      if (context.stepStarted) throw context.failure?.error ?? error;
    }
    if (concluded(context)) return;
  }
  if (!context.stepStarted) {
    await logEvent(context, "omega_workflow_started", { attempt });
    await runner.run(definition.workflow, input);
  }
  if (context.failure) throw context.failure.error;
  if (!concluded(context)) throw new Error("Omega workflow ended without recording the run");
}
