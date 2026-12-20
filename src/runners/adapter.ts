export type { RunHandle, RunStatusSnapshot, RunnerAdapter, RunnerState } from "../types.ts";

export interface CommandResult {
  stdout: string;
  stderr: string;
}

export type CommandExecutor = (command: string, args: string[], options: { cwd?: string; timeout?: number }) => Promise<CommandResult>;
