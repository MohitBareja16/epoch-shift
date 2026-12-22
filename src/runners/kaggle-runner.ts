import { execFile as nodeExecFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { EpochShiftConfig } from "../types.ts";
import { failureCause } from "./failure-cause.ts";
import type { RunHandle, RunStatusSnapshot, RunnerAdapter, RunnerState, CommandExecutor } from "./adapter.ts";

export interface KaggleRunnerOptions {
  config: NonNullable<EpochShiftConfig["kaggle"]>;
  sourceRoot?: string;
  stageRoot?: string;
  pollTimeoutSeconds?: number;
  maxConsecutivePollErrors?: number;
  execFile?: CommandExecutor;
  now?: () => number;
}

const COMMAND_TIMEOUT_MS = 120_000;

function defaultExecFile(command: string, args: string[], options: { cwd?: string; timeout?: number }): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    nodeExecFile(command, args, { timeout: COMMAND_TIMEOUT_MS, ...options, shell: false, encoding: "utf8" }, (error, stdout, stderr) => {
      if (error) reject(error);
      else resolve({ stdout, stderr });
    });
  });
}

const MAX_KERNEL_NAME_LENGTH = 50;

/** Give each shift, run, and attempt its own kernel so an older version's status or output is never read. */
export function kernelNameFor(baseSlug: string, shiftId: string, runId: string, attempt: number): string {
  const shiftHash = createHash("sha256").update(shiftId, "utf8").digest("hex").slice(0, 8);
  const name = `${baseSlug}-${runId}-a${attempt}-${shiftHash}`.toLowerCase().replace(/[^a-z0-9]+/g, "-");
  if (name.length > MAX_KERNEL_NAME_LENGTH) throw new Error(`Kaggle kernel name '${name}' exceeds ${MAX_KERNEL_NAME_LENGTH} characters; shorten config.kaggle.kernelSlug`);
  return name;
}

function parseRunnerState(text: string): RunnerState {
  const value = text.toLowerCase();
  if (value.includes("complete")) return "completed";
  if (value.includes("error") || value.includes("fail")) return "failed";
  if (value.includes("cancel")) return "cancelled";
  if (value.includes("running") || value.includes("queued") || value.includes("submitted")) return "running";
  return "unknown";
}

export class KaggleRunner implements RunnerAdapter {
  readonly kind = "kaggle" as const;
  private readonly execute: CommandExecutor;
  private readonly now: () => number;
  private readonly stageRoot: string;
  private readonly options: KaggleRunnerOptions;
  private consecutivePollErrors = 0;

  constructor(options: KaggleRunnerOptions) {
    this.options = options;
    this.execute = options.execFile ?? defaultExecFile;
    this.now = options.now ?? Date.now;
    this.stageRoot = options.stageRoot ?? join(process.cwd(), ".epochshift-stage");
  }

  async submit(ctx: { shiftId: string; runId: string; attempt: number; worktreeDir: string; artifactDir: string; seed: number }): Promise<RunHandle> {
    if (!/^[A-Za-z0-9._-]+$/.test(ctx.runId)) throw new Error("Kaggle runId contains unsafe characters");
    const kernelName = kernelNameFor(this.options.config.kernelSlug, ctx.shiftId, ctx.runId, ctx.attempt);
    const stageDir = join(this.stageRoot, ctx.runId);
    await mkdir(stageDir, { recursive: true });
    if (!Number.isInteger(ctx.seed)) throw new Error("Kaggle run seed must be an integer");
    const competition = this.options.config.competitionSources[0];
    if (!competition || !/^[A-Za-z0-9._-]+$/.test(competition)) throw new Error("Kaggle competitionSources[0] must be a non-empty safe slug");
    const files: Record<string, string> = {};
    for (const name of ["run_experiment.py", "score.py", "diagnostics.py", "explain.py", "train.py", "evaluate.py", "prepare_split.py", "synthetic_fixture.py", "path_safety.py"]) {
      const content = await readFile(join(ctx.worktreeDir, "target", name), "utf8");
      files[name] = Buffer.from(content, "utf8").toString("base64");
    }
    await writeFile(join(stageDir, "launcher.py"), this.launcher(ctx.seed, ctx.runId, competition, files), { encoding: "utf-8", mode: 0o600 });
    const metadata = {
      id: `${this.options.config.username}/${kernelName}`,
      title: kernelName,
      code_file: "launcher.py",
      language: "python",
      kernel_type: "script",
      is_private: this.options.config.isPrivate,
      enable_gpu: this.options.config.enableGpu,
      enable_internet: this.options.config.enableInternet,
      competition_sources: this.options.config.competitionSources,
      dataset_sources: this.options.config.datasetSources,
    };
    await writeFile(join(stageDir, "kernel-metadata.json"), `${JSON.stringify(metadata, null, 2)}\n`, { encoding: "utf-8", mode: 0o600 });
    const fallbackRef = `${this.options.config.username}/${kernelName}`;
    for (const name of ["metrics.json", "diagnostics.json"]) await rm(join(ctx.artifactDir, name), { force: true });
    const pushResult = await this.execute("kaggle", ["kernels", "push", "-p", stageDir], { cwd: stageDir });
    const pushedRef = /code\/([A-Za-z0-9._-]+\/[A-Za-z0-9._-]+)/.exec(pushResult.stdout)?.[1];
    return { runner: "kaggle", runId: ctx.runId, submittedAt: new Date(this.now()).toISOString(), artifactDir: ctx.artifactDir, kernelRef: pushedRef ?? fallbackRef };
  }

  async poll(handle: RunHandle): Promise<RunStatusSnapshot> {
    if (handle.runner !== "kaggle" || !handle.kernelRef) return this.status("failed", "Kaggle run handle is missing kernelRef");
    const timeoutMs = (this.options.pollTimeoutSeconds ?? 1800) * 1000;
    const elapsed = this.now() - Date.parse(handle.submittedAt);
    const timedOut = elapsed >= timeoutMs;
    try {
      const result = await this.execute("kaggle", ["kernels", "status", handle.kernelRef], {});
      this.consecutivePollErrors = 0;
      const state = parseRunnerState(`${result.stdout}\n${result.stderr}`);
      // Check status first: a kernel that finished while the controller was down is still usable.
      if (timedOut && state !== "completed") return this.status("timed_out", "Kaggle polling timeout exceeded");
      const message = result.stdout || result.stderr;
      if (state !== "failed") return this.status(state, message);
      const cause = await this.readFailure(handle, handle.kernelRef);
      return this.status(state, cause ? `Kaggle training failed: ${cause}` : message);
    } catch (error) {
      this.consecutivePollErrors += 1;
      const message = error instanceof Error ? error.message : String(error);
      if (!timedOut && this.consecutivePollErrors < (this.options.maxConsecutivePollErrors ?? 5)) return this.status("running", `Transient Kaggle status error ${this.consecutivePollErrors}: ${message}`);
      this.consecutivePollErrors = 0;
      return this.status("failed", message);
    }
  }

  reattach(handle: RunHandle): Promise<RunStatusSnapshot> {
    return this.poll(handle);
  }

  async fetchArtifacts(handle: RunHandle): Promise<{ metricsPath: string; logPath: string }> {
    if (handle.runner !== "kaggle" || !handle.kernelRef) throw new Error("Kaggle run handle is missing kernelRef");
    await mkdir(handle.artifactDir, { recursive: true });
    await this.execute("kaggle", ["kernels", "output", handle.kernelRef, "-p", handle.artifactDir], {});
    const metricsPath = join(handle.artifactDir, "metrics.json");
    await readFile(metricsPath, "utf8");
    return { metricsPath, logPath: join(handle.artifactDir, "train.log") };
  }

  async cancel(handle: RunHandle): Promise<void> {
    if (handle.runner !== "kaggle") throw new Error("Cannot cancel a non-Kaggle run with KaggleRunner");
    throw new Error("Kaggle CLI does not provide a safe kernel cancellation command");
  }

  /** Best effort: a missing log must not hide the failure itself. */
  private async readFailure(handle: RunHandle, kernelRef: string): Promise<string | null> {
    try {
      await mkdir(handle.artifactDir, { recursive: true });
      await this.execute("kaggle", ["kernels", "output", kernelRef, "-p", handle.artifactDir], {});
      const log = `${kernelRef.split("/").at(-1)}.log`;
      if (!(await readdir(handle.artifactDir)).includes(log)) return null;
      return failureCause(await readFile(join(handle.artifactDir, log), "utf8"));
    } catch { return null; }
  }

  private status(state: RunnerState, message: string): RunStatusSnapshot {
    return { state, message: message.trim(), checkedAt: new Date(this.now()).toISOString() };
  }

  private launcher(seed: number, runId: string, competition: string, files: Record<string, string>): string {
    return [
      "import base64",
      "import subprocess",
      "import sys",
      "import tempfile",
      "from pathlib import Path",
      `FILES = ${JSON.stringify(files, null, 2)}`,
      "with tempfile.TemporaryDirectory() as temporary_directory:",
      "    root = Path(temporary_directory)",
      "    for name, encoded in FILES.items():",
      "        (root / name).write_bytes(base64.b64decode(encoded))",
      "    candidates = sorted(Path('/kaggle/input').rglob('train.csv'))",
      "    data_dir = candidates[0].parent if candidates else Path('/kaggle/input/" + competition + "')",
      "    if not (data_dir / 'train.csv').is_file():",
      "        print('Available under /kaggle/input:', [str(p) for p in sorted(Path('/kaggle/input').rglob('*'))][:40])",
      `    subprocess.run([sys.executable, str(root / 'run_experiment.py'), '--data-dir', str(data_dir), '--out', '/kaggle/working', '--seed', '${seed}', '--run-id', '${runId}'], cwd=root, check=True)`,
      "",
    ].join("\n");
  }
}
