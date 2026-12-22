import { execFile as nodeExecFile } from "node:child_process";
import { readFile, readdir } from "node:fs/promises";
import { join, resolve as resolvePath } from "node:path";
import { loadConfig } from "./config.ts";
import { acquireLock } from "./lock.ts";
import { appendEvent } from "./logger.ts";
import { loadCheckpoint, saveCheckpoint } from "./checkpoint.ts";
import { writeReceiptFile, type WorkflowServices } from "./crew/workflow.ts";
import { Analyst, OmegaReceiptMemory } from "./crew/analyst.ts";
import { buildLessons, memoryLine, pastFailures } from "./crew/lessons.ts";
import { Engineer } from "./crew/engineer.ts";
import { MorningEditor } from "./crew/morning-editor.ts";
import { createTirionModelRunner } from "./crew/tirion-model.ts";
import { DurableWorkflow } from "./crew/workflow.ts";
import { assertWorktreeRoot, resetWorktree, WorktreeManager } from "./worktree.ts";
import { LocalRunner } from "./runners/local-runner.ts";
import { KaggleRunner } from "./runners/kaggle-runner.ts";
import { verifyRun } from "./gates/verifier.ts";
import { GitHubDraftPullRequest, pullRequestText } from "./gates/github-pr.ts";
import { SonarQubeGate } from "./gates/sonarqube.ts";
import { loadDiagnostics } from "./report/diagnostics.ts";
import { trackShift } from "./tracking/shift-tracking.ts";
import { renderReport, summarizeExperiments, summarizeReport } from "./report/render.ts";
import type { EpochShiftConfig, GateResult, MetricPayload, RunReceipt, RunnerAdapter } from "./types.ts";

interface CliArgs { command: string; options: Map<string, string>; flags: Set<string>; }

function parseArgs(argv: string[]): CliArgs {
  const [command = "help", ...tail] = argv;
  const options = new Map<string, string>();
  const flags = new Set<string>();
  for (let index = 0; index < tail.length; index += 1) {
    const item = tail[index];
    if (!item?.startsWith("--")) continue;
    const next = tail[index + 1];
    if (next && !next.startsWith("--")) { options.set(item, next); index += 1; }
    else flags.add(item);
  }
  return { command, options, flags };
}

function git(args: string[], cwd = process.cwd()): Promise<string> {
  return new Promise((resolve, reject) => {
    nodeExecFile("/usr/bin/git", args, { cwd, shell: false, encoding: "utf8", env: { ...process.env, PATH: "/usr/bin:/bin" } }, (error, stdout, stderr) => {
      if (error) reject(new Error(stderr || error.message));
      else resolve(stdout.trim());
    });
  });
}

function createRunner(config: EpochShiftConfig, synthetic: boolean): RunnerAdapter {
  if (synthetic || config.runner === "local") {
    if (!config.local) throw new Error("config.local is required for LocalRunner");
    return new LocalRunner({ pythonBin: config.local.pythonBin, runTimeoutSeconds: config.local.runTimeoutSeconds, synthetic });
  }
  if (!config.kaggle) throw new Error("config.kaggle is required for KaggleRunner");
  return new KaggleRunner({ config: config.kaggle, pollTimeoutSeconds: config.kaggle.pollTimeoutSeconds });
}

async function awaitRun(runner: RunnerAdapter, handle: Awaited<ReturnType<RunnerAdapter["submit"]>>, intervalMs: number): Promise<void> {
  while (true) {
    const snapshot = await runner.poll(handle);
    if (snapshot.state === "completed") return;
    if (["failed", "cancelled", "timed_out", "unknown"].includes(snapshot.state)) throw new Error(`Baseline runner ${snapshot.state}: ${snapshot.message ?? "no details"}`);
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
}

async function loadReceipts(shiftId: string, runsDir: string): Promise<RunReceipt[]> {
  const directory = join(runsDir, shiftId, "receipts");
  let files: string[];
  try { files = (await readdir(directory)).filter((file) => file.endsWith(".json")).sort((a, b) => a.localeCompare(b)); }
  catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return [];
    throw error;
  }
  const receipts: RunReceipt[] = [];
  for (const file of files) {
    try {
      const parsed: unknown = JSON.parse(await readFile(join(directory, file), "utf8"));
      if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) && (parsed as Record<string, unknown>).schemaVersion === 1) receipts.push(parsed as RunReceipt);
    } catch (error) {
      console.error(`Ignoring corrupt receipt ${file}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return receipts;
}

async function ensureBaseline(config: EpochShiftConfig, runner: RunnerAdapter, runsDir: string, seed: number): Promise<void> {
  const existing = await loadCheckpoint(config.shiftId, runsDir);
  if (existing?.baseline) return;
  const dirty = await git(["status", "--porcelain", "--", "target"]);
  if (dirty) throw new Error(`Commit or discard changes under target/ first; the baseline must match a commit:\n${dirty}`);
  const runId = "run-000";
  const artifactDir = join(runsDir, config.shiftId, "artifacts", runId);
  const handle = await runner.submit({ shiftId: config.shiftId, runId, attempt: 0, worktreeDir: process.cwd(), artifactDir, seed });
  await appendEvent(config.shiftId, { runId, role: "runner", event: "baseline_submitted", step: "RUNNING", detail: { runner: handle.runner } }, runsDir);
  await awaitRun(runner, handle, (config.runner === "kaggle" && config.kaggle ? config.kaggle.pollIntervalSeconds : 5) * 1000);
  const paths = await runner.fetchArtifacts(handle);
  const metrics = JSON.parse(await readFile(paths.metricsPath, "utf8")) as MetricPayload;
  const commitSha = await git(["rev-parse", "HEAD"]);
  const now = new Date().toISOString();
  const receipt: RunReceipt = { schemaVersion: 1, shiftId: config.shiftId, runId, attempt: 0, outcome: "BASELINE", hypothesis: null, branch: config.github.baseBranch, commitSha, changedFiles: [], runnerHandle: handle, metrics, baselineScore: metrics.cvScore, previousBestScore: metrics.cvScore, deltaFromBest: 0, overfitGap: metrics.trainScore - metrics.cvScore, verifierErrors: [], sonarGate: { status: "SKIPPED", commitSha, checkedAt: now }, draftPrUrl: null, startedAt: handle.submittedAt, finishedAt: now, durationSeconds: metrics.durationSeconds, honestNote: "Frozen baseline metrics recorded for the shift." };
  await writeReceiptFile(receipt, runsDir);
  const checkpoint = { schemaVersion: 1 as const, shiftId: config.shiftId, startedAt: now, updatedAt: now, baseline: { score: metrics.cvScore, splitHash: metrics.splitHash, seed: metrics.seed, commitSha }, bestScore: metrics.cvScore, bestRunId: runId, bestCommitSha: commitSha, completedRunIds: [runId], seenHypothesisFingerprints: [], activeRun: null };
  await saveCheckpoint(config.shiftId, checkpoint, runsDir);
  await appendEvent(config.shiftId, { runId, role: "system", event: "baseline_recorded", step: "RECEIPT_WRITTEN", detail: { splitHash: metrics.splitHash, score: metrics.cvScore } }, runsDir);
}

/** Store what happened, not only what was proposed. Memory helps the next idea but must not stop the shift. */
async function rememberOutcome(memory: OmegaReceiptMemory, receipt: RunReceipt, receipts: RunReceipt[]): Promise<void> {
  try { await memory.remember(memoryLine(receipt, receipts)); }
  catch (error) { console.error(`Omega memory was not updated: ${error instanceof Error ? error.message : String(error)}`); }
}

async function uploadToWandb(config: EpochShiftConfig): Promise<void> {
  if (!config.wandb?.enabled) throw new Error("Set wandb.enabled to true in epochshift.config.json first");
  const receipts = await loadReceipts(config.shiftId, "runs");
  if (receipts.length === 0) throw new Error(`Shift ${config.shiftId} has no receipts to upload`);
  if (!await trackShift({ config, receipts, runsDir: "runs", overview: true })) throw new Error("Upload to W&B failed");
  console.log(`Shift ${config.shiftId} is in W&B project ${config.wandb.project}. Links: runs/${config.shiftId}/wandb.json`);
}

async function runShift(config: EpochShiftConfig, args: CliArgs, resume: boolean): Promise<void> {
  const runsDir = "runs";
  const lock = await acquireLock(join(runsDir, config.shiftId, "shift.lock"));
  try {
    if (lock.recovered) await appendEvent(config.shiftId, { runId: "system", role: "system", event: "lock_recovered", step: "PLANNED", detail: { previousPid: lock.previousPid } }, runsDir);
    const synthetic = args.flags.has("--synthetic");
    const runner = createRunner(config, synthetic);
    await ensureBaseline(config, runner, runsDir, config.seed);
    let checkpoint = await loadCheckpoint(config.shiftId, runsDir);
    if (!checkpoint?.baseline) throw new Error("Baseline checkpoint was not created");
    const tracking = !synthetic && !args.flags.has("--offline");
    if (tracking) await trackShift({ config, receipts: await loadReceipts(config.shiftId, runsDir), runsDir, overview: false });
    const startTime = Date.now();
    const maxIterations = Number(args.options.get("--max-iterations") ?? config.maxIterations);
    let completedCandidates = Math.max(0, checkpoint.completedRunIds.length - 1);
    while (completedCandidates < maxIterations && (Date.now() - startTime) / 3_600_000 < config.maxDurationHours) {
      checkpoint = await loadCheckpoint(config.shiftId, runsDir);
      if (!checkpoint?.baseline) throw new Error("Baseline checkpoint disappeared");
      const activeRun = checkpoint.activeRun;
      const runId = activeRun?.runId ?? `run-${String(checkpoint.completedRunIds.length).padStart(3, "0")}`;
      const worktreeRoot = join(runsDir, config.shiftId, "worktrees");
      const worktreeDir = activeRun?.worktreeDir ?? join(worktreeRoot, runId);
      const branch = activeRun?.branch ?? `exp/${config.shiftId}/${runId}`;
      const baseSha = activeRun
        ? activeRun.baseSha ?? await git(["merge-base", "HEAD", config.github.baseBranch], worktreeDir)
        : checkpoint.bestCommitSha ?? checkpoint.baseline.commitSha;
      const baseRunId = activeRun?.baseRunId ?? checkpoint.bestRunId ?? "run-000";
      if (!activeRun) await new WorktreeManager({ repositoryDir: process.cwd(), worktreeRoot }).create(runId, baseSha, branch);
      const receipts = await loadReceipts(config.shiftId, runsDir);
      const analystModelRunner = config.models.analyst === "tirion" ? createTirionModelRunner(undefined, {
        cwd: resolvePath(worktreeDir),
        onRun: (evidence) => appendEvent(config.shiftId, { runId, role: "analyst", event: "omega_agent_run", step: "PLANNED", detail: { ...evidence } }, runsDir),
      }) : undefined;
      const memory = new OmegaReceiptMemory(join(runsDir, config.shiftId, "omega-memory.json"));
      const analyst = new Analyst(memory, analystModelRunner);
      const bestRunId = checkpoint.bestRunId ?? "run-000";
      const bestCurves = await loadDiagnostics(join(runsDir, config.shiftId), receipts.find((receipt) => receipt.runId === bestRunId));
      const engineer = new Engineer();
      const prClient = new GitHubDraftPullRequest();
      const services: WorkflowServices = {
        propose: async (proposalInput) => analyst.propose({
          lessons: buildLessons(proposalInput.receipts, bestRunId, bestCurves),
          currentSource: await git(["show", `${baseSha}:${config.allowedEditPaths[0]}`]),
          metric: { name: config.metricName, direction: config.metricDirection, minDelta: config.minDelta, bestScore: checkpoint?.bestScore ?? 0, bestRunId: baseRunId },
           model: config.models.analyst, allowedEditPaths: config.allowedEditPaths, receipts: proposalInput.receipts, seenFingerprints: proposalInput.seenFingerprints, offline: args.flags.has("--offline") || synthetic }),
        edit: async (editInput) => {
          await appendEvent(config.shiftId, { runId, role: "engineer", event: "tirion_started", step: "CODE_EDITED", detail: { attempt: editInput.attempt, targetFiles: editInput.hypothesis.targetFiles } }, runsDir);
          await engineer.edit({ worktreeDir: editInput.worktreeDir, hypothesis: editInput.hypothesis, allowedEditPaths: config.allowedEditPaths, frozenPaths: config.frozenPaths, retryFeedback: editInput.retryFeedback, pastFailures: pastFailures(receipts), access: config.models.tirionAccess, timeoutMs: config.local?.runTimeoutSeconds ? config.local.runTimeoutSeconds * 1000 : 120_000 });
        },
        resetWorktree: (directory, commitSha) => resetWorktree(directory, commitSha),
        commit: async (directory, allowedPaths) => {
          await assertWorktreeRoot(directory);
          const changed = await git(["diff", "--name-only", "HEAD"], directory);
          const files = changed.split("\n").filter(Boolean);
          if (!files.length || files.some((file) => !allowedPaths.includes(file))) throw new Error("Worktree commit blocked: empty or out-of-allowlist diff");
          await git(["add", "--", ...files], directory);
          await git(["commit", "-m", `EpochShift ${runId}`], directory);
          return git(["rev-parse", "HEAD"], directory);
        },
        changedFiles: async (directory, base) => {
          const tracked = await git(["diff", "--name-only", base], directory);
          const untracked = await git(["ls-files", "--others", "--exclude-standard"], directory);
          return [...new Set(`${tracked}\n${untracked}`.split("\n").filter(Boolean))].sort((a, b) => a.localeCompare(b));
        },
        verify: async ({ changedFiles, artifactDir: artifacts }) => verifyRun({ worktreeDir, artifactDir: artifacts, changedFiles, config, baselineScore: checkpoint?.baseline?.score ?? 0, bestScore: checkpoint?.bestScore ?? 0, splitHash: checkpoint?.baseline?.splitHash ?? "", runId, baseSha, pythonBin: config.local?.pythonBin }),
        runner,
        createPullRequest: async ({ branch: requestedBranch, runId: requestedRunId, hypothesis, verification }) => {
          if (!config.github.openDraftPrs) throw new Error("Draft PRs are disabled by config.github.openDraftPrs, so the SonarQube gate cannot run");
          const text = pullRequestText({ runId: requestedRunId, baseRunId, hypothesis, metrics: verification?.metrics ?? null, metricName: config.metricName, baselineScore: checkpoint?.baseline?.score ?? 0, delta: verification?.delta ?? null, overfitGap: verification?.overfitGap ?? null });
          return prClient.publish({ repoDir: process.cwd(), branch: requestedBranch, baseBranch: config.github.baseBranch, runId: requestedRunId, ...text });
        },
        checkSonar: async ({ commitSha, draftPrUrl }) => {
          const match = /\/(\d+)(?:\?.*)?$/.exec(draftPrUrl);
          if (!match?.[1]) return { status: "UNREACHABLE", commitSha, checkedAt: new Date().toISOString(), failedConditions: ["Draft PR number could not be parsed"] } satisfies GateResult;
          const result = await new SonarQubeGate({ hostUrl: config.sonarqube.hostUrl, projectKey: config.sonarqube.projectKey, pullRequest: match[1], commitSha, pollIntervalMs: config.sonarqube.pollIntervalSeconds * 1000, timeoutMs: config.sonarqube.pollTimeoutSeconds * 1000, token: process.env.SONAR_TOKEN }).check();
          return result.result;
        },
        writeReceipt: (receipt) => writeReceiptFile(receipt, runsDir),
      };
      const workflow = new DurableWorkflow(services);
      const result = await workflow.run({ shiftId: config.shiftId, runId, baseSha, baseRunId, worktreeDir, artifactDir: join(runsDir, config.shiftId, "artifacts", runId), branch, startedAt: new Date().toISOString(), baselineScore: checkpoint.baseline.score, bestScore: checkpoint.bestScore ?? checkpoint.baseline.score, receipts, services, runsDir, allowedEditPaths: config.allowedEditPaths, frozenPaths: config.frozenPaths, seed: config.seed, maxRevisionsPerRun: config.maxRevisionsPerRun, pollIntervalMs: runner.kind === "kaggle" && config.kaggle ? config.kaggle.pollIntervalSeconds * 1000 : 1000 });
      completedCandidates += 1;
      const finished = await loadReceipts(config.shiftId, runsDir);
      if (result.receipt) await rememberOutcome(memory, result.receipt, finished);
      if (tracking) await trackShift({ config, receipts: finished, runsDir, overview: false });
      if (result.checkpoint.activeRun) break;
      if (completedCandidates < maxIterations && config.slotIntervalMinutes > 0) await new Promise((resolve) => setTimeout(resolve, config.slotIntervalMinutes * 60_000));
    }
    if (tracking) await trackShift({ config, receipts: await loadReceipts(config.shiftId, runsDir), runsDir, overview: true });
    try {
      await report(config, args);
    } catch (error) {
      console.error(`Report failed; rerun shift:report: ${error instanceof Error ? error.message : String(error)}`);
    }
    console.log(`Shift ${config.shiftId} ${resume ? "resumed and finished" : "finished"}: ${completedCandidates} candidate run(s) recorded.`);
  } finally {
    await lock.release();
  }
}

async function status(shiftId: string): Promise<void> {
  const checkpoint = await loadCheckpoint(shiftId, "runs");
  if (!checkpoint) { console.log(JSON.stringify({ shiftId, status: "not_started" })); return; }
  console.log(JSON.stringify({ shiftId, activeRun: checkpoint.activeRun, bestScore: checkpoint.bestScore, bestRunId: checkpoint.bestRunId, completedRunIds: checkpoint.completedRunIds }, null, 2));
}

async function report(config: EpochShiftConfig, args: CliArgs): Promise<void> {
  const stats = await summarizeReport(config.shiftId);
  const editorModelRunner = config.models.morningEditor === "tirion" ? createTirionModelRunner(undefined, {
    onRun: (evidence) => appendEvent(config.shiftId, { runId: "system", role: "editor", event: "omega_agent_run", step: "RECEIPT_WRITTEN", detail: { ...evidence } }),
  }) : undefined;
  const editor = new MorningEditor(editorModelRunner);
  const offline = args.flags.has("--offline") || args.flags.has("--synthetic") || (!args.flags.has("--online") && config.models.morningEditor !== "tirion");
  const editorInput = { model: config.models.morningEditor, stats: { ...stats, experiments: await summarizeExperiments(config.shiftId) } };
  const brief = await editor.write({ ...editorInput, offline }).catch((error: unknown) => {
    console.error(`Morning Editor failed, using the offline brief: ${error instanceof Error ? error.message : String(error)}`);
    return editor.write({ ...editorInput, offline: true });
  });
  const result = await renderReport({ shiftId: config.shiftId, brief });
  console.log(`Wrote ${result.htmlPath} and ${result.markdownPath}${result.warnings.length ? `; warnings: ${result.warnings.join("; ")}` : ""}`);
}

export async function main(argv = process.argv.slice(2)): Promise<void> {
  const args = parseArgs(argv);
  if (!["start", "resume", "status", "report", "wandb"].includes(args.command)) {
    console.log("Usage: epochshift <start|resume|status|report|wandb> [--config path] [--shift id] [--synthetic] [--offline]");
    return;
  }
  const config = await loadConfig(args.options.get("--config") ?? "epochshift.config.json");
  const shiftId = args.options.get("--shift");
  if (shiftId && !/^[A-Za-z0-9._-]+$/.test(shiftId)) throw new Error("--shift contains unsafe characters");
  if (shiftId) config.shiftId = shiftId;
  if (args.command === "status") return status(config.shiftId);
  if (args.command === "report") return report(config, args);
  if (args.command === "wandb") return uploadToWandb(config);
  return runShift(config, args, args.command === "resume");
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
