import { execFile as nodeExecFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { EpochShiftConfig, MetricPayload } from "../types.ts";
import type { GitExecutor } from "../worktree.ts";

export interface VerificationInput {
  worktreeDir: string;
  artifactDir: string;
  changedFiles: string[];
  config: Pick<EpochShiftConfig, "allowedEditPaths" | "frozenPaths" | "metricName" | "metricDirection" | "minDelta" | "seed">;
  baselineScore: number;
  bestScore: number;
  splitHash: string;
  runId: string;
  baseSha?: string;
  pythonBin?: string;
  gitDiff?: GitExecutor;
}

export interface VerificationResult {
  passed: boolean;
  errors: string[];
  outcome: "READY_FOR_REVIEW" | "DISCARDED_NO_GAIN" | "BLOCKED_SCOPE" | "BLOCKED_INVALID_METRICS";
  metrics: MetricPayload | null;
  delta: number | null;
  overfitGap: number | null;
}

const SECRET_PATTERN = /\b(?:gh[pousr]_[A-Za-z0-9]{12,}|github_pat_\w{12,}|KGAT_[\w-]{12,}|sk-[A-Za-z0-9_-]{16,}|sq[pua]_[A-Za-z0-9]{12,}|AKIA[A-Z0-9]{12,})/;

function matchesPath(path: string, allowed: string): boolean {
  if (allowed.endsWith("/**")) return path.startsWith(allowed.slice(0, -3));
  return path === allowed;
}

function finite(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function defaultGitDiff(args: string[], cwd: string): Promise<string> {
  return new Promise((resolve, reject) => {
    nodeExecFile("/usr/bin/git", args, { cwd, shell: false, encoding: "utf8", env: { ...process.env, PATH: "/usr/bin:/bin" } }, (error, stdout, stderr) => {
      if (error) reject(new Error(stderr || error.message));
      else resolve(stdout);
    });
  });
}

async function hasSyntaxError(file: string, pythonBin: string, cwd: string): Promise<boolean> {
  return new Promise((resolve) => {
    nodeExecFile(pythonBin, ["-m", "py_compile", file], { cwd, shell: false, encoding: "utf8" }, (error) => resolve(Boolean(error)));
  });
}

async function scanDiffForSecrets(input: VerificationInput): Promise<boolean> {
  const gitDiff = input.gitDiff ?? defaultGitDiff;
  for (const file of input.changedFiles) {
    const args = input.baseSha ? ["diff", input.baseSha, "--", file] : ["diff", "--", file];
    const patch = await gitDiff(args, input.worktreeDir);
    if (patch.split("\n").some((line) => line.startsWith("+") && SECRET_PATTERN.test(line))) return true;
  }
  return false;
}

async function loadMetrics(input: VerificationInput): Promise<unknown> {
  const content = await readFile(join(input.artifactDir, "metrics.json"), "utf8");
  return JSON.parse(content) as unknown;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export async function verifyRun(input: VerificationInput): Promise<VerificationResult> {
  const errors: string[] = [];
  const changed = input.changedFiles;
  const outside = changed.filter((file) => !input.config.allowedEditPaths.some((allowed) => matchesPath(file, allowed)));
  const frozen = changed.filter((file) => input.config.frozenPaths.some((blocked) => matchesPath(file, blocked)));
  if (changed.length === 0 || outside.length > 0 || frozen.length > 0) {
    errors.push(`V1 scope check failed: changed=${changed.length}, outOfScope=${outside.join(",")}, frozen=${frozen.join(",")}`);
  }
  if (changed.length > 0) {
    const pythonFiles = changed.filter((file) => file.endsWith(".py"));
    for (const file of pythonFiles) {
      if (await hasSyntaxError(file, input.pythonBin ?? "python3", input.worktreeDir)) errors.push(`V2 Python syntax check failed: ${file}`);
    }
    try {
      if (await scanDiffForSecrets(input)) errors.push("V2 secret-like value detected in diff");
    } catch (error) {
      errors.push(`V2 diff scan failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  let metrics: MetricPayload | null = null;
  try {
    const payload = await loadMetrics(input);
    if (!isRecord(payload) || payload.schemaVersion !== 1 || payload.runId !== input.runId) {
      errors.push("V3 metrics.json schemaVersion or runId is invalid");
    } else {
      metrics = payload as unknown as MetricPayload;
    }
  } catch (error) {
    errors.push(`V3 metrics.json is missing or invalid: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (metrics) {
    if (!finite(metrics.cvScore) || !finite(metrics.trainScore) || !finite(metrics.durationSeconds) || !Array.isArray(metrics.foldScores) || metrics.foldScores.length < 2 || metrics.foldScores.some((score) => !finite(score))) {
      errors.push("V4 metrics contain non-finite values or fewer than two fold scores");
    }
    if (metrics.splitHash !== input.splitHash || metrics.metricName !== input.config.metricName || metrics.seed !== input.config.seed) {
      errors.push("V5 splitHash, metricName, or seed does not match the configured baseline");
    }
  }
  let delta: number | null = null;
  let overfitGap: number | null = null;
  if (metrics && finite(metrics.cvScore) && finite(metrics.trainScore)) {
    delta = input.config.metricDirection === "maximize" ? metrics.cvScore - input.bestScore : input.bestScore - metrics.cvScore;
    overfitGap = input.config.metricDirection === "maximize" ? metrics.trainScore - metrics.cvScore : metrics.cvScore - metrics.trainScore;
    if (delta < input.config.minDelta) errors.push(`V6 improvement ${delta} is below minDelta ${input.config.minDelta}`);
  }
  const hasInvalidMetrics = errors.some((error) => /^V[345]/.test(error));
  const hasScopeFailure = errors.some((error) => /^V[12]/.test(error));
  const outcome = hasInvalidMetrics ? "BLOCKED_INVALID_METRICS" : hasScopeFailure ? "BLOCKED_SCOPE" : errors.length > 0 ? "DISCARDED_NO_GAIN" : "READY_FOR_REVIEW";
  return { passed: errors.length === 0, errors, outcome, metrics, delta, overfitGap };
}

export function changedFilesFromWorktree(baseSha: string, worktreeDir: string, gitDiff: GitExecutor = defaultGitDiff): Promise<string[]> {
  return gitDiff(["diff", "--name-only", baseSha], worktreeDir).then((output) => output.split("\n").map((file) => file.trim()).filter(Boolean));
}
