import type { RunnerState } from "../types.ts";

export type { RunnerState } from "../types.ts";

export interface RunHandle {
  runner: "local" | "kaggle";
  runId: string;
  submittedAt: string;
  artifactDir: string;
  pid?: number;
  kernelRef?: string;
  kernelVersion?: number;
}

export interface RunStatusSnapshot {
  state: RunnerState;
  exitCode?: number;
  message?: string;
  checkedAt: string;
}

export interface RunnerAdapter {
  readonly kind: "local" | "kaggle";
  submit(ctx: { runId: string; worktreeDir: string; artifactDir: string; seed: number }): Promise<RunHandle>;
  poll(handle: RunHandle): Promise<RunStatusSnapshot>;
  reattach(handle: RunHandle): Promise<RunStatusSnapshot>;
  fetchArtifacts(handle: RunHandle): Promise<{ metricsPath: string; logPath: string }>;
  cancel(handle: RunHandle): Promise<void>;
}

export interface CommandResult {
  stdout: string;
  stderr: string;
}

export type CommandExecutor = (command: string, args: string[], options: { cwd?: string; timeout?: number }) => Promise<CommandResult>;
