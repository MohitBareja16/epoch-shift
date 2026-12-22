import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { appendEvent, redactText } from "../logger.ts";
import { loadCheckpoint, saveCheckpoint } from "../checkpoint.ts";
import type { ExperimentHypothesis, RunHandle, RunReceipt, ShiftCheckpoint, StepName } from "../types.ts";
import type { RunnerAdapter } from "../types.ts";
import type { VerificationResult } from "../gates/verifier.ts";
import type { GateResult } from "../types.ts";

const ORDER: StepName[] = ["PLANNED", "HYPOTHESIS_READY", "CODE_EDITED", "SCOPE_CHECKED", "RUNNING", "ARTIFACTS_FETCHED", "VERIFIED", "PR_OPENED", "SONAR_CHECKED", "RECEIPT_WRITTEN"];

export interface WorkflowServices {
  propose(input: { receipts: RunReceipt[]; seenFingerprints: string[]; retryFeedback?: string | null }): Promise<ExperimentHypothesis>;
  edit(input: { attempt: number; worktreeDir: string; hypothesis: ExperimentHypothesis; retryFeedback?: string | null }): Promise<void>;
  resetWorktree(worktreeDir: string, commitSha: string): Promise<void>;
  commit(worktreeDir: string, allowedPaths: string[], runId: string): Promise<string>;
  changedFiles(worktreeDir: string, baseSha: string): Promise<string[]>;
  verify(input: { changedFiles: string[]; artifactDir: string }): Promise<VerificationResult>;
  runner: RunnerAdapter;
  createPullRequest(input: { branch: string; runId: string; commitSha: string; hypothesis: ExperimentHypothesis | null; verification: VerificationResult | null }): Promise<string>;
  checkSonar(input: { branch: string; commitSha: string; draftPrUrl: string }): Promise<GateResult>;
  writeReceipt(receipt: RunReceipt): Promise<void>;
  sleep?(milliseconds: number): Promise<void>;
}

export interface WorkflowInput {
  shiftId: string;
  runId: string;
  baseSha: string;
  baseRunId?: string;
  worktreeDir: string;
  artifactDir: string;
  branch: string;
  startedAt: string;
  baselineScore: number;
  bestScore: number;
  receipts: RunReceipt[];
  services: WorkflowServices;
  runsDir?: string;
  worktreeCommitSha?: string;
  retryFeedback?: string;
  maxRevisionsPerRun?: number;
  pollIntervalMs?: number;
  allowedEditPaths: string[];
  frozenPaths: string[];
  seed: number;
}

export interface WorkflowResult {
  checkpoint: ShiftCheckpoint;
  receipt: RunReceipt | null;
}

function newCheckpoint(input: WorkflowInput): ShiftCheckpoint {
  return {
    schemaVersion: 1, shiftId: input.shiftId, startedAt: input.startedAt, updatedAt: new Date().toISOString(),
    baseline: null, bestScore: input.bestScore, bestRunId: null, completedRunIds: [], seenHypothesisFingerprints: [],
    activeRun: { runId: input.runId, attempt: 0, step: "PLANNED", branch: input.branch, worktreeDir: input.worktreeDir, commitSha: input.worktreeCommitSha ?? null, hypothesis: null, runnerHandle: null, draftPrUrl: null, lastFailureFeedback: input.retryFeedback ?? null, baseSha: input.baseSha, baseRunId: input.baseRunId },
  };
}

/** Attribute an unexpected step failure to the last durable step that was reached. */
function outcomeForFailedStep(step: StepName): RunReceipt["outcome"] {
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

function describeFailure(error: unknown): string {
  const message = redactText(error instanceof Error ? error.message : String(error)).trim();
  return message.length > 600 ? `${message.slice(0, 200)} … ${message.slice(-400)}` : message;
}

function assertActive(checkpoint: ShiftCheckpoint): NonNullable<ShiftCheckpoint["activeRun"]> {
  if (!checkpoint.activeRun) throw new Error("Workflow checkpoint has no active run");
  return checkpoint.activeRun;
}

export class DurableWorkflow {
  private readonly services: WorkflowServices;

  constructor(services: WorkflowServices) {
    this.services = services;
  }

  async run(input: WorkflowInput): Promise<WorkflowResult> {
    if (!/^[A-Za-z0-9._-]+$/.test(input.runId)) throw new Error("runId contains unsafe characters");
    const runsDir = input.runsDir ?? "runs";
    await mkdir(join(runsDir, input.shiftId), { recursive: true });
    let checkpoint = await loadCheckpoint(input.shiftId, runsDir) ?? newCheckpoint(input);
    if (checkpoint.activeRun === null && !checkpoint.completedRunIds.includes(input.runId)) {
      checkpoint.activeRun = newCheckpoint(input).activeRun;
      checkpoint.updatedAt = new Date().toISOString();
      await saveCheckpoint(input.shiftId, checkpoint, runsDir);
    }
    const active = assertActive(checkpoint);
    if (active.runId !== input.runId) throw new Error(`Checkpoint active run '${active.runId}' does not match '${input.runId}'`);
    try {
      return await this.execute(input, checkpoint, active, runsDir);
    } catch (error) {
      if (active.step === "RECEIPT_WRITTEN") throw error;
      const note = `Unexpected failure after step ${active.step}: ${describeFailure(error)}`;
      await appendEvent(input.shiftId, { runId: input.runId, role: "system", event: "run_failed", step: active.step, detail: { attempt: active.attempt, error: note } }, runsDir);
      return this.recordBlocked(input, checkpoint, active, outcomeForFailedStep(active.step), note, runsDir);
    }
  }

  private async execute(input: WorkflowInput, checkpoint: ShiftCheckpoint, active: NonNullable<ShiftCheckpoint["activeRun"]>, runsDir: string): Promise<WorkflowResult> {
    const persist = async (step: StepName): Promise<void> => {
      active.step = step;
      checkpoint.updatedAt = new Date().toISOString();
      await saveCheckpoint(input.shiftId, checkpoint, runsDir);
      await appendEvent(input.shiftId, { runId: input.runId, role: "system", event: "workflow_step", step, detail: { attempt: active.attempt } }, runsDir);
    };
    if (ORDER.indexOf(active.step) <= ORDER.indexOf("PLANNED")) {
      await persist("PLANNED");
      active.hypothesis = await this.services.propose({ receipts: input.receipts, seenFingerprints: checkpoint.seenHypothesisFingerprints, retryFeedback: active.lastFailureFeedback });
      checkpoint.seenHypothesisFingerprints.push(active.hypothesis.fingerprint);
      await persist("HYPOTHESIS_READY");
    }
    if (ORDER.indexOf(active.step) <= ORDER.indexOf("HYPOTHESIS_READY")) {
      if (!active.hypothesis) throw new Error("Cannot edit without a checkpointed hypothesis");
      const startSha = active.commitSha ?? input.baseSha;
      await this.services.resetWorktree(input.worktreeDir, startSha);
      await this.services.edit({ attempt: active.attempt, worktreeDir: input.worktreeDir, hypothesis: active.hypothesis, retryFeedback: active.lastFailureFeedback });
      const edited = await this.services.changedFiles(input.worktreeDir, startSha);
      if (edited.length === 0) return this.finishBlocked(input, checkpoint, active, "BLOCKED_TIRION", "Tirion produced no diff", runsDir);
      const violation = this.scopeViolation(edited, input);
      if (violation) return this.finishBlocked(input, checkpoint, active, "BLOCKED_SCOPE", violation, runsDir);
      active.commitSha = await this.services.commit(input.worktreeDir, input.allowedEditPaths, input.runId);
      await persist("CODE_EDITED");
    }
    if (ORDER.indexOf(active.step) <= ORDER.indexOf("CODE_EDITED")) {
      const files = await this.services.changedFiles(input.worktreeDir, input.baseSha);
      const violation = this.scopeViolation(files, input);
      await persist("SCOPE_CHECKED");
      if (files.length === 0) return this.finishBlocked(input, checkpoint, active, "BLOCKED_TIRION", "Tirion produced no diff", runsDir);
      if (violation) return this.finishBlocked(input, checkpoint, active, "BLOCKED_SCOPE", violation, runsDir);
    }
    let runnerStatus;
    if (ORDER.indexOf(active.step) <= ORDER.indexOf("SCOPE_CHECKED")) {
      active.runnerHandle = await this.services.runner.submit({ shiftId: input.shiftId, runId: input.runId, attempt: active.attempt, worktreeDir: input.worktreeDir, artifactDir: input.artifactDir, seed: input.seed });
      await persist("RUNNING");
      await this.recordRunner(input, active, "runner_submitted", runsDir);
    } else if (active.step === "RUNNING" && active.runnerHandle) {
      runnerStatus = await this.services.runner.reattach(active.runnerHandle);
      await this.recordRunner(input, active, "runner_reattached", runsDir);
    }
    while (active.step === "RUNNING" && active.runnerHandle) {
      if (!runnerStatus) {
        await (this.services.sleep ?? ((milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds))))(input.pollIntervalMs ?? 1000);
        runnerStatus = await this.services.runner.poll(active.runnerHandle);
      }
      if (runnerStatus.state === "completed") break;
      if (["failed", "cancelled", "timed_out", "unknown"].includes(runnerStatus.state)) return this.finishBlocked(input, checkpoint, active, "BLOCKED_RUNNER", runnerStatus.message ?? runnerStatus.state, runsDir);
      runnerStatus = undefined;
    }
    if (active.step === "RUNNING") {
      await this.services.runner.fetchArtifacts(active.runnerHandle as RunHandle);
      await persist("ARTIFACTS_FETCHED");
    }
    let verification: VerificationResult | null = null;
    if (active.step === "ARTIFACTS_FETCHED") {
      const files = await this.services.changedFiles(input.worktreeDir, input.baseSha);
      verification = await this.services.verify({ changedFiles: files, artifactDir: input.artifactDir });
      await persist("VERIFIED");
      if (!verification.passed) return this.finishBlocked(input, checkpoint, active, verification.outcome, verification.errors.join("; "), runsDir, verification);
    }
    if (active.step === "VERIFIED") {
      verification ??= await this.services.verify({ changedFiles: await this.services.changedFiles(input.worktreeDir, input.baseSha), artifactDir: input.artifactDir });
      active.draftPrUrl = await this.services.createPullRequest({ branch: active.branch, runId: active.runId, commitSha: active.commitSha ?? input.baseSha, hypothesis: active.hypothesis, verification });
      await persist("PR_OPENED");
    }
    let sonarGate: GateResult | null = null;
    if (active.step === "PR_OPENED" || active.step === "SONAR_CHECKED") {
      sonarGate = await this.services.checkSonar({ branch: active.branch, commitSha: active.commitSha ?? input.baseSha, draftPrUrl: active.draftPrUrl ?? "" });
      if (active.step === "PR_OPENED") await persist("SONAR_CHECKED");
      if (sonarGate.status !== "OK") return this.finishBlocked(input, checkpoint, active, "BLOCKED_GATE", sonarGate.failedConditions?.join("; ") ?? sonarGate.status, runsDir, verification, sonarGate);
    }
    const finalVerification = verification ?? await this.services.verify({ changedFiles: await this.services.changedFiles(input.worktreeDir, input.baseSha), artifactDir: input.artifactDir });
    const changedFiles = await this.services.changedFiles(input.worktreeDir, input.baseSha);
    const receipt = this.createReceipt(input, active, finalVerification, sonarGate, changedFiles);
    await this.services.writeReceipt(receipt);
    await persist("RECEIPT_WRITTEN");
    checkpoint.completedRunIds.push(input.runId);
    checkpoint.bestScore = finalVerification.metrics?.cvScore ?? checkpoint.bestScore;
    checkpoint.bestRunId = input.runId;
    checkpoint.bestCommitSha = active.commitSha;
    checkpoint.activeRun = null;
    await saveCheckpoint(input.shiftId, checkpoint, runsDir);
    return { checkpoint, receipt };
  }

  private async recordRunner(input: WorkflowInput, active: NonNullable<ShiftCheckpoint["activeRun"]>, event: string, runsDir: string): Promise<void> {
    const handle = active.runnerHandle;
    await appendEvent(input.shiftId, { runId: input.runId, role: "runner", event, step: "RUNNING", detail: { attempt: active.attempt, runner: handle?.runner, kernelRef: handle?.kernelRef, pid: handle?.pid } }, runsDir);
  }

  private scopeViolation(files: string[], input: WorkflowInput): string | null {
    const outside = files.filter((file) => !input.allowedEditPaths.includes(file));
    const frozen = files.filter((file) => input.frozenPaths.some((path) => file === path || file.startsWith(`${path}/`)));
    return outside.length > 0 || frozen.length > 0 ? `Scope check failed: outside=${outside.join(",")}; frozen=${frozen.join(",")}` : null;
  }

  private createReceipt(input: WorkflowInput, active: NonNullable<ShiftCheckpoint["activeRun"]>, verification: VerificationResult, gate: GateResult | null, changedFiles: string[]): RunReceipt {
    const metrics = verification.metrics;
    return { schemaVersion: 1, shiftId: input.shiftId, runId: input.runId, attempt: active.attempt, outcome: gate?.status === "OK" ? "READY_FOR_REVIEW" : verification.outcome, hypothesis: active.hypothesis, branch: active.branch, commitSha: active.commitSha, changedFiles, runnerHandle: active.runnerHandle, metrics, baselineScore: input.baselineScore, previousBestScore: input.bestScore, deltaFromBest: verification.delta, overfitGap: verification.overfitGap, verifierErrors: verification.errors, sonarGate: gate, draftPrUrl: active.draftPrUrl, startedAt: input.startedAt, finishedAt: new Date().toISOString(), durationSeconds: metrics?.durationSeconds ?? 0, honestNote: gate?.status === "OK" ? "Metrics passed deterministic verification and SonarQube quality gate." : verification.errors.join("; "), baseRunId: active.baseRunId };
  }

  private async finishBlocked(input: WorkflowInput, checkpoint: ShiftCheckpoint, active: NonNullable<ShiftCheckpoint["activeRun"]>, outcome: RunReceipt["outcome"], note: string, runsDir: string, verification?: VerificationResult | null, gate?: GateResult | null): Promise<WorkflowResult> {
    const canRetryGate = outcome !== "BLOCKED_GATE" || gate?.status === "ERROR";
    if (active.attempt < (input.maxRevisionsPerRun ?? 1) && canRetryGate && ["BLOCKED_SCOPE", "BLOCKED_INVALID_METRICS", "BLOCKED_GATE"].includes(outcome)) {
      active.attempt += 1;
      active.lastFailureFeedback = note;
      active.runnerHandle = null;
      active.draftPrUrl = null;
      active.step = "HYPOTHESIS_READY";
      checkpoint.updatedAt = new Date().toISOString();
      await saveCheckpoint(input.shiftId, checkpoint, runsDir);
      return this.run(input);
    }
    return this.recordBlocked(input, checkpoint, active, outcome, note, runsDir, verification, gate);
  }

  private async recordBlocked(input: WorkflowInput, checkpoint: ShiftCheckpoint, active: NonNullable<ShiftCheckpoint["activeRun"]>, outcome: RunReceipt["outcome"], note: string, runsDir: string, verification?: VerificationResult | null, gate?: GateResult | null): Promise<WorkflowResult> {
    const receipt: RunReceipt = { schemaVersion: 1, shiftId: input.shiftId, runId: input.runId, attempt: active.attempt, outcome, hypothesis: active.hypothesis, branch: active.branch, commitSha: active.commitSha, changedFiles: [], runnerHandle: active.runnerHandle, metrics: verification?.metrics ?? null, baselineScore: input.baselineScore, previousBestScore: input.bestScore, deltaFromBest: verification?.delta ?? null, overfitGap: verification?.overfitGap ?? null, verifierErrors: verification?.errors ?? [note], sonarGate: gate ?? null, draftPrUrl: active.draftPrUrl, startedAt: input.startedAt, finishedAt: new Date().toISOString(), durationSeconds: verification?.metrics?.durationSeconds ?? 0, honestNote: note, baseRunId: active.baseRunId };
    await this.services.writeReceipt(receipt);
    active.step = "RECEIPT_WRITTEN";
    checkpoint.completedRunIds.push(input.runId);
    checkpoint.activeRun = null;
    checkpoint.updatedAt = new Date().toISOString();
    await saveCheckpoint(input.shiftId, checkpoint, runsDir);
    await appendEvent(input.shiftId, { runId: input.runId, role: "system", event: "receipt_written", step: "RECEIPT_WRITTEN", detail: { outcome } }, runsDir);
    return { checkpoint, receipt };
  }
}

export async function writeReceiptFile(receipt: RunReceipt, runsDir = "runs"): Promise<void> {
  const directory = join(runsDir, receipt.shiftId, "receipts");
  await mkdir(directory, { recursive: true });
  const path = join(directory, `${receipt.runId}.json`);
  await writeFile(path, `${JSON.stringify(receipt, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
}
