import { execFile as nodeExecFile } from "node:child_process";
import { resolve } from "node:path";
import type { CommandResult } from "../runners/adapter.ts";

export type TirionExecutor = (command: string, args: string[], options: { cwd: string; timeout: number; shell: false }) => Promise<CommandResult>;

export interface EngineerInput {
  worktreeDir: string;
  hypothesis: { title: string; category: string; rationale: string; plannedChange: string; targetFiles: string[] };
  allowedEditPaths: string[];
  frozenPaths: string[];
  retryFeedback?: string | null;
  /** Why earlier runs in this shift were blocked. */
  pastFailures?: string[];
  access?: "workspace" | "auto";
  timeoutMs?: number;
}

export interface EngineerResult {
  stdout: string;
  stderr: string;
  exitCode: number;
}

function defaultTirion(command: string, args: string[], options: { cwd: string; timeout: number; shell: false }): Promise<CommandResult> {
  return new Promise((resolve, reject) => {
    nodeExecFile(command, args, { cwd: options.cwd, timeout: options.timeout, shell: false, encoding: "utf8", maxBuffer: 32 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (error) reject(new Error(`Tirion failed: ${stderr || error.message}`));
      else resolve({ stdout, stderr });
    });
  });
}

export class Engineer {
  private readonly execute: TirionExecutor;
  private readonly command: string;

  constructor(execute: TirionExecutor = defaultTirion, command = "tirion") {
    this.execute = execute;
    this.command = command;
  }

  async edit(input: EngineerInput): Promise<EngineerResult> {
    const prompt = [
      "Implement exactly one hypothesis in the isolated worktree.",
      `Hypothesis: ${input.hypothesis.title} (${input.hypothesis.category})`,
      `Rationale: ${input.hypothesis.rationale}`,
      `Exact planned change: ${input.hypothesis.plannedChange}`,
      `Target files: ${input.hypothesis.targetFiles.join(", ")}`,
      `Allowed edit paths: ${input.allowedEditPaths.join(", ")}`,
      `Frozen paths: ${input.frozenPaths.join(", ")}`,
      input.retryFeedback ? `Retry #1 failure feedback (address exactly): ${input.retryFeedback}` : "",
      input.pastFailures?.length ? `Problems that blocked earlier runs tonight; do not repeat them: ${input.pastFailures.join(" | ")}` : "",
      "Keep the train(data_dir, output_dir, seed, run_id) signature and the metrics.json fields, and write oof.csv (USUBJID, risk) with one out-of-fold prediction per training subject; a frozen scorer recomputes the score from it. Keep the TrainingNotes calls (pass each fitted fold model and its held-out rows); they feed the morning report.",
      "Never use PROGRESS or PROGRESSDAY as predictors, and never fit a model, encoder, or imputer on the fold being predicted.",
      "Do not run commands outside the supplied worktree. Do not change frozen or unlisted files.",
      "Check only that the edited Python file compiles with python3 -m py_compile; do not run test suites or training, because the controller trains, scores and verifies the change afterwards.",
    ].filter(Boolean).join("\n");
    const absoluteWorktree = resolve(input.worktreeDir);
    const result = await this.execute(this.command, ["-C", absoluteWorktree, "-p", prompt, "--access", input.access ?? "workspace", "--format", "result-json", "--ephemeral"], { cwd: absoluteWorktree, timeout: input.timeoutMs ?? 120_000, shell: false });
    return { stdout: result.stdout, stderr: result.stderr, exitCode: 0 };
  }
}
