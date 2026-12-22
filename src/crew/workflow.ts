import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { appendEvent } from "../logger.ts";
import { loadCheckpoint, saveCheckpoint } from "../checkpoint.ts";
import type { ExperimentHypothesis, RunReceipt, ShiftCheckpoint } from "../types.ts";
import type { RunnerAdapter } from "../types.ts";
import type { VerificationResult } from "../gates/verifier.ts";
import type { GateResult } from "../types.ts";
import { describeFailure, outcomeForFailedStep, recordBlocked, runExperimentAttempt, type ExperimentContext } from "./experiment-workflow.ts";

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
    const context: ExperimentContext = { input, services: this.services, checkpoint, active, runsDir };
    try {
      await runExperimentAttempt(context);
    } catch (error) {
      if (active.step === "RECEIPT_WRITTEN") throw error;
      const note = `Unexpected failure after step ${active.step}: ${describeFailure(error)}`;
      await appendEvent(input.shiftId, { runId: input.runId, role: "system", event: "run_failed", step: active.step, detail: { attempt: active.attempt, error: note } }, runsDir);
      await recordBlocked(context, outcomeForFailedStep(active.step), note);
    }
    // A scheduled revision is a fresh Omega run of the next attempt, from the saved checkpoint.
    if (context.revise) return this.run(input);
    return { checkpoint, receipt: context.receipt ?? null };
  }
}

export async function writeReceiptFile(receipt: RunReceipt, runsDir = "runs"): Promise<void> {
  const directory = join(runsDir, receipt.shiftId, "receipts");
  await mkdir(directory, { recursive: true });
  const path = join(directory, `${receipt.runId}.json`);
  await writeFile(path, `${JSON.stringify(receipt, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
}
