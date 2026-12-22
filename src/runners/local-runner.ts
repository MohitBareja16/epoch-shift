import { spawn as nodeSpawn, type ChildProcess } from "node:child_process";
import { closeSync, openSync } from "node:fs";
import { mkdir, access, rm, readFile } from "node:fs/promises";
import { constants } from "node:fs";
import { join, resolve } from "node:path";
import { failureCause } from "./failure-cause.ts";
import type { RunHandle, RunStatusSnapshot, RunnerAdapter } from "./adapter.ts";

export type ProcessSpawner = (command: string, args: string[], options: { cwd: string; shell: false; detached: true; stdio: ["ignore", number, number] }) => ChildProcess;

export interface LocalRunnerOptions {
  pythonBin?: string;
  synthetic?: boolean;
  runTimeoutSeconds?: number;
  spawnProcess?: ProcessSpawner;
  isPidAlive?: (pid: number) => boolean;
  killProcess?: (pid: number, signal: NodeJS.Signals) => void;
  now?: () => number;
}

export class LocalRunner implements RunnerAdapter {
  readonly kind = "local" as const;
  private readonly spawnProcess: ProcessSpawner;
  private readonly now: () => number;
  private readonly options: LocalRunnerOptions;
  private readonly isPidAlive: (pid: number) => boolean;
  private readonly killProcess: (pid: number, signal: NodeJS.Signals) => void;

  constructor(options: LocalRunnerOptions = {}) {
    this.options = options;
    this.spawnProcess = options.spawnProcess ?? nodeSpawn;
    this.isPidAlive = options.isPidAlive ?? ((pid) => {
      try { process.kill(pid, 0); return true; } catch (error) {
        if (error instanceof Error && "code" in error && error.code === "ESRCH") return false;
        throw error;
      }
    });
    this.killProcess = options.killProcess ?? ((pid, signal) => process.kill(pid, signal));
    this.now = options.now ?? Date.now;
  }

  async submit(ctx: { shiftId: string; runId: string; attempt: number; worktreeDir: string; artifactDir: string; seed: number }): Promise<RunHandle> {
    await mkdir(ctx.artifactDir, { recursive: true });
    for (const name of ["metrics.json", "diagnostics.json"]) await rm(join(ctx.artifactDir, name), { force: true });
    const logPath = join(ctx.artifactDir, "train.log");
    const logFd = openSync(logPath, "a", 0o600);
    const outputDir = resolve(ctx.artifactDir);
    const args = [join(resolve(ctx.worktreeDir), "target", "run_experiment.py"), "--out", outputDir, "--seed", String(ctx.seed), "--run-id", ctx.runId];
    if (this.options.synthetic) args.push("--synthetic", "--data-dir", join(outputDir, "synthetic-data"));
    let child: ChildProcess;
    try {
      child = this.spawnProcess(this.options.pythonBin ?? "python3", args, { cwd: outputDir, shell: false, detached: true, stdio: ["ignore", logFd, logFd] });
    } finally {
      closeSync(logFd);
    }
    if (child.pid === undefined) {
      throw new Error("Failed to start local training process: no PID returned");
    }
    return { runner: "local", runId: ctx.runId, submittedAt: new Date(this.now()).toISOString(), artifactDir: ctx.artifactDir, pid: child.pid };
  }

  async poll(handle: RunHandle): Promise<RunStatusSnapshot> {
    if (handle.runner !== "local" || handle.pid === undefined) return this.snapshot("failed", "Local run handle is missing PID");
    const current = await this.inspectPid(handle.pid, handle.artifactDir);
    if (current.state !== "running") return current;
    const timeoutMs = (this.options.runTimeoutSeconds ?? 900) * 1000;
    if (this.now() - Date.parse(handle.submittedAt) >= timeoutMs) return this.snapshot("timed_out", "Local training timeout exceeded");
    return current;
  }

  async reattach(handle: RunHandle): Promise<RunStatusSnapshot> {
    return this.poll(handle);
  }

  async fetchArtifacts(handle: RunHandle): Promise<{ metricsPath: string; logPath: string }> {
    const metricsPath = join(handle.artifactDir, "metrics.json");
    await access(metricsPath, constants.R_OK);
    return { metricsPath, logPath: join(handle.artifactDir, "train.log") };
  }

  async cancel(handle: RunHandle): Promise<void> {
    if (handle.runner !== "local" || handle.pid === undefined) throw new Error("Local run handle is missing PID");
    try {
      this.killProcess(handle.pid, "SIGTERM");
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ESRCH") return;
      throw error;
    }
  }

  private async inspectPid(pid: number, artifactDir: string): Promise<RunStatusSnapshot> {
    if (this.isPidAlive(pid)) return this.snapshot("running", `Training process ${pid} is running`);
    try {
      await access(join(artifactDir, "metrics.json"), constants.R_OK);
      return this.snapshot("completed", "Training process exited with metrics.json present");
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") return this.snapshot("failed", await this.explainExit(artifactDir));
      throw error;
    }
  }

  private async explainExit(artifactDir: string): Promise<string> {
    const cause = failureCause(await readFile(join(artifactDir, "train.log"), "utf8").catch(() => ""));
    return `Training process exited without metrics.json${cause ? `: ${cause}` : ""}`;
  }

  private snapshot(state: RunStatusSnapshot["state"], message: string): RunStatusSnapshot {
    return { state, message, checkedAt: new Date(this.now()).toISOString() };
  }
}
