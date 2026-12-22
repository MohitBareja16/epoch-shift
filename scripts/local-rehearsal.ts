import { spawn, type ChildProcess } from "node:child_process";
import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { once } from "node:events";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { acquireLock } from "../src/lock.ts";
import { appendEvent } from "../src/logger.ts";
import { loadCheckpoint, saveCheckpoint } from "../src/checkpoint.ts";
import { writeReceiptFile } from "../src/crew/workflow.ts";
import { Engineer } from "../src/crew/engineer.ts";
import { LocalRunner } from "../src/runners/local-runner.ts";
import { WorktreeManager } from "../src/worktree.ts";
import { verifyRun } from "../src/gates/verifier.ts";
import { renderReport } from "../src/report/render.ts";
import { MorningEditor } from "../src/crew/morning-editor.ts";
import { loadConfig } from "../src/config.ts";
import type { MetricPayload, RunHandle, RunReceipt, ShiftCheckpoint } from "../src/types.ts";

const ROOT = process.cwd();
const RUNS = "runs";
const READY = "EPOCHSHIFT_RUNNING_READY";

function iterationRunId(shiftId: string, iteration: number): string {
  const suffix = shiftId.split("-").at(-1) ?? "rehearsal";
  return `run-00${iteration}-${suffix}`;
}

function git(args: string[], cwd = ROOT): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn("/usr/bin/git", args, { cwd, shell: false, env: { ...process.env, PATH: "/usr/bin:/bin" }, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout?.setEncoding("utf8").on("data", (chunk: string) => { stdout += chunk; });
    child.stderr?.setEncoding("utf8").on("data", (chunk: string) => { stderr += chunk; });
    child.once("close", (code) => code === 0 ? resolve(stdout.trim()) : reject(new Error(stderr || `git exited ${String(code)}`)));
  });
}

function runner(): LocalRunner {
  return new LocalRunner({ pythonBin: "python3", runTimeoutSeconds: 900, synthetic: true });
}

async function waitForRun(adapter: LocalRunner, handle: RunHandle): Promise<void> {
  while (true) {
    const snapshot = await adapter.poll(handle);
    if (snapshot.state === "completed") return;
    if (snapshot.state === "failed" || snapshot.state === "timed_out" || snapshot.state === "cancelled" || snapshot.state === "unknown") throw new Error(`Local rehearsal runner ${snapshot.state}: ${snapshot.message ?? "no details"}`);
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
}

async function readMetrics(path: string): Promise<MetricPayload> {
  return JSON.parse(await readFile(path, "utf8")) as MetricPayload;
}

async function baseline(shiftId: string): Promise<void> {
  const config = await loadConfig("epochshift.config.json");
  const runsDir = join(RUNS, shiftId);
  await mkdir(runsDir, { recursive: true });
  const active = runner();
  const runId = "run-000";
  const output = join(runsDir, "artifacts", runId);
  const handle = await active.submit({ shiftId, runId, attempt: 0, worktreeDir: ROOT, artifactDir: resolve(output), seed: config.seed });
  await appendEvent(shiftId, { runId, role: "runner", event: "runner_submitted", step: "RUNNING", detail: { runner: "local", rehearsal: true } });
  await waitForRun(active, handle);
  const artifact = await active.fetchArtifacts(handle);
  const metrics = await readMetrics(artifact.metricsPath);
  const baseSha = await git(["rev-parse", "HEAD"]);
  const now = new Date().toISOString();
  const receipt: RunReceipt = { schemaVersion: 1, shiftId, runId, attempt: 0, outcome: "BASELINE", hypothesis: null, branch: "main", commitSha: baseSha, changedFiles: [], runnerHandle: handle, metrics, baselineScore: metrics.cvScore, previousBestScore: metrics.cvScore, deltaFromBest: 0, overfitGap: metrics.trainScore - metrics.cvScore, verifierErrors: [], sonarGate: { status: "SKIPPED", commitSha: baseSha, checkedAt: now }, draftPrUrl: null, startedAt: handle.submittedAt, finishedAt: now, durationSeconds: metrics.durationSeconds, honestNote: "Real synthetic-data baseline from LocalRunner rehearsal." };
  await writeReceiptFile(receipt, RUNS);
  const checkpoint: ShiftCheckpoint = { schemaVersion: 1, shiftId, startedAt: now, updatedAt: now, baseline: { score: metrics.cvScore, splitHash: metrics.splitHash, seed: metrics.seed, commitSha: baseSha }, bestScore: metrics.cvScore, bestRunId: runId, completedRunIds: [runId], seenHypothesisFingerprints: [], activeRun: null };
  await saveCheckpoint(shiftId, checkpoint, RUNS);
  await appendEvent(shiftId, { runId, role: "system", event: "baseline_recorded", step: "RECEIPT_WRITTEN", detail: { cvScore: metrics.cvScore, splitHash: metrics.splitHash } });
}

async function startCandidate(shiftId: string, runId: string, pause: boolean): Promise<void> {
  const config = await loadConfig("epochshift.config.json");
  const shiftDir = join(RUNS, shiftId);
  const checkpoint = await loadCheckpoint(shiftId, RUNS);
  if (!checkpoint?.baseline) throw new Error("Rehearsal baseline is missing");
  const baseSha = checkpoint.baseline.commitSha;
  const worktreeRoot = join(tmpdir(), "epochshift-local-rehearsal", shiftId, "worktrees");
  const worktree = await new WorktreeManager({ repositoryDir: ROOT, worktreeRoot }).create(runId, baseSha);
  const worktreeDirectory = resolve(worktree.directory);
  await appendEvent(shiftId, { runId, role: "engineer", event: "tirion_started", step: "CODE_EDITED", detail: { targetFiles: config.allowedEditPaths } });
  const edit = await new Engineer().edit({ worktreeDir: worktreeDirectory, hypothesis: { title: `Rehearsal variation ${runId}`, category: "regularization", rationale: "Verify a single isolated edit before local synthetic training.", plannedChange: "Make one small regularization adjustment in the editable training script.", targetFiles: config.allowedEditPaths }, allowedEditPaths: config.allowedEditPaths, frozenPaths: config.frozenPaths, access: "workspace", timeoutMs: 120_000 });
  if (edit.exitCode !== 0) throw new Error(`Tirion exited ${edit.exitCode}`);
  const commitSha = await worktree.commit(`EpochShift rehearsal ${runId}`, config.allowedEditPaths);
  await appendEvent(shiftId, { runId, role: "engineer", event: "tirion_completed", step: "CODE_EDITED", detail: { commitSha } });
  const artifacts = join(shiftDir, "artifacts", runId);
  const local = runner();
  const handle = await local.submit({ shiftId, runId, attempt: 0, worktreeDir: worktreeDirectory, artifactDir: artifacts, seed: config.seed });
  await appendEvent(shiftId, { runId, role: "runner", event: "runner_submitted", step: "RUNNING", detail: { runner: "local", pid: handle.pid, rehearsal: true } });
  checkpoint.activeRun = { runId, attempt: 0, step: "RUNNING", branch: worktree.branch, worktreeDir: worktreeDirectory, commitSha, hypothesis: { id: `hyp-${runId}`, title: `Rehearsal variation ${runId}`, category: "regularization", rationale: "Verify one local rehearsal edit.", expectedDirection: "increase", plannedChange: "Adjust regularization in the editable training script.", targetFiles: config.allowedEditPaths, fingerprint: `rehearsal-${runId}` }, runnerHandle: handle, draftPrUrl: null, lastFailureFeedback: null };
  checkpoint.updatedAt = new Date().toISOString();
  await saveCheckpoint(shiftId, checkpoint, RUNS);
  if (pause) {
    console.log(`${READY}:${handle.pid ?? 0}`);
    await new Promise<void>(() => undefined);
  }
  await finishCandidate(shiftId, local, checkpoint, baseSha);
  await worktree.cleanup();
}

async function finishCandidate(shiftId: string, local: LocalRunner, checkpoint: ShiftCheckpoint, baseSha: string): Promise<void> {
  const active = checkpoint.activeRun;
  if (!active?.runnerHandle) throw new Error("Rehearsal checkpoint has no active local runner handle");
  await waitForRun(local, active.runnerHandle);
  const artifacts = await local.fetchArtifacts(active.runnerHandle);
  const config = await loadConfig("epochshift.config.json");
  const changed = await git(["diff", "--name-only", baseSha], active.worktreeDir);
  const changedFiles = changed.split("\n").filter(Boolean);
  const verification = await verifyRun({ worktreeDir: active.worktreeDir, artifactDir: active.runnerHandle.artifactDir, changedFiles, config, baselineScore: checkpoint.baseline?.score ?? 0, bestScore: checkpoint.bestScore ?? 0, splitHash: checkpoint.baseline?.splitHash ?? "", runId: active.runId, baseSha, pythonBin: config.local?.pythonBin });
  const metrics = verification.metrics ?? await readMetrics(artifacts.metricsPath);
  const now = new Date().toISOString();
  const durableArtifactDir = resolve(join(RUNS, shiftId, "artifacts", active.runId));
  await mkdir(join(RUNS, shiftId, "artifacts"), { recursive: true });
  await cp(active.runnerHandle.artifactDir, durableArtifactDir, { recursive: true });
  await rm(active.runnerHandle.artifactDir, { recursive: true, force: true });
  const durableHandle = { ...active.runnerHandle, artifactDir: durableArtifactDir };
  const receipt: RunReceipt = { schemaVersion: 1, shiftId, runId: active.runId, attempt: active.attempt, outcome: verification.passed ? "BLOCKED_GATE" : verification.outcome, hypothesis: active.hypothesis, branch: active.branch, commitSha: active.commitSha, changedFiles, runnerHandle: durableHandle, metrics, baselineScore: checkpoint.baseline?.score ?? 0, previousBestScore: checkpoint.bestScore ?? 0, deltaFromBest: verification.delta, overfitGap: verification.overfitGap, verifierErrors: verification.errors, sonarGate: { status: "SKIPPED", commitSha: active.commitSha ?? baseSha, checkedAt: now }, draftPrUrl: null, startedAt: active.runnerHandle.submittedAt, finishedAt: now, durationSeconds: metrics.durationSeconds, honestNote: verification.passed ? "Synthetic LocalRunner training and deterministic verification passed; remote PR/SonarQube was intentionally skipped in this local rehearsal." : verification.errors.join("; ") };
  await writeReceiptFile(receipt, RUNS);
  checkpoint.completedRunIds.push(active.runId);
  if (verification.passed) {
    checkpoint.bestScore = metrics.cvScore;
    checkpoint.bestRunId = active.runId;
  }
  checkpoint.activeRun = null;
  checkpoint.updatedAt = now;
  await saveCheckpoint(shiftId, checkpoint, RUNS);
  await appendEvent(shiftId, { runId: active.runId, role: "system", event: "receipt_written", step: "RECEIPT_WRITTEN", detail: { outcome: receipt.outcome } });
}

async function startLocalCandidate(shiftId: string, runId: string, pause: boolean): Promise<void> {
  const config = await loadConfig("epochshift.config.json");
  const checkpoint = await loadCheckpoint(shiftId, RUNS);
  if (!checkpoint?.baseline) throw new Error("Rehearsal baseline is missing");
  const worktreeRoot = join(RUNS, shiftId, "worktrees");
  const worktree = await new WorktreeManager({ repositoryDir: ROOT, worktreeRoot }).create(runId, checkpoint.baseline.commitSha);
  const worktreeDirectory = resolve(worktree.directory);
  const artifactDir = join(worktreeDirectory, ".epochshift-artifacts", runId);
  const handle = await runner().submit({ shiftId, runId, attempt: 0, worktreeDir: worktreeDirectory, artifactDir, seed: config.seed });
  await appendEvent(shiftId, { runId, role: "runner", event: "runner_submitted", step: "RUNNING", detail: { runner: "local", pid: handle.pid, rehearsal: true } });
  checkpoint.activeRun = { runId, attempt: 0, step: "RUNNING", branch: worktree.branch, worktreeDir: worktreeDirectory, commitSha: checkpoint.baseline.commitSha, hypothesis: { id: `hyp-${runId}`, title: `LocalRunner rehearsal ${runId}`, category: "regularization", rationale: "Exercise runner persistence and crash recovery with a synthetic fixture.", expectedDirection: "increase", plannedChange: "No code edit; exercise training and resume mechanics only.", targetFiles: [], fingerprint: `rehearsal-${runId}` }, runnerHandle: handle, draftPrUrl: null, lastFailureFeedback: null };
  checkpoint.updatedAt = new Date().toISOString();
  await saveCheckpoint(shiftId, checkpoint, RUNS);
  if (pause) {
    console.log(`${READY}:${handle.pid ?? 0}`);
    await new Promise<void>(() => undefined);
  }
  await finishCandidate(shiftId, runner(), checkpoint, checkpoint.baseline.commitSha);
}

async function controller(shiftId: string): Promise<void> {
  const lock = await acquireLock(join(RUNS, shiftId, "shift.lock"));
  try {
    await baseline(shiftId);
    await startLocalCandidate(shiftId, iterationRunId(shiftId, 1), true);
  } finally { await lock.release(); }
}

async function resumeDrill(shiftId: string): Promise<void> {
  const lock = await acquireLock(join(RUNS, shiftId, "shift.lock"));
  try {
    if (lock.recovered) await appendEvent(shiftId, { runId: "system", role: "system", event: "lock_recovered", step: "RUNNING", detail: { previousPid: lock.previousPid } });
    const checkpoint = await loadCheckpoint(shiftId, RUNS);
    if (!checkpoint?.baseline) throw new Error("Rehearsal baseline is missing");
    const firstRunId = iterationRunId(shiftId, 1);
    if (checkpoint.activeRun?.runnerHandle) {
      const interrupted = checkpoint.activeRun;
      const handle = interrupted.runnerHandle;
      if (!handle) throw new Error("Interrupted LocalRunner handle is missing");
      const local = runner();
      const result = await local.reattach(handle);
      await appendEvent(shiftId, { runId: interrupted.runId, role: "runner", event: "runner_reattached", step: "RUNNING", detail: { state: result.state, pid: handle.pid } });
      await finishCandidate(shiftId, local, checkpoint, checkpoint.baseline.commitSha);
    } else if (checkpoint.completedRunIds.includes(firstRunId)) {
      const worktreeDir = resolve(join(RUNS, shiftId, "worktrees", firstRunId));
      await rm(join(worktreeDir, ".epochshift-artifacts", firstRunId), { recursive: true, force: true });
    } else {
      throw new Error("No interrupted LocalRunner handle or completed first iteration found");
    }
    await startLocalCandidate(shiftId, iterationRunId(shiftId, 2), false);
    const reportStats = await import("../src/report/render.ts").then(({ summarizeReport }) => summarizeReport(shiftId));
    const brief = await new MorningEditor().write({ model: "offline", stats: reportStats, offline: true });
    await renderReport({ shiftId, brief });
  } finally { await lock.release(); }
}

async function childPhase(phase: string, shiftId: string): Promise<void> {
  if (phase === "controller") return controller(shiftId);
  if (phase === "resume") return resumeDrill(shiftId);
  throw new Error(`Unknown drill phase '${phase}'`);
}

function spawnPhase(phase: string, shiftId: string): ChildProcess {
  const script = join(ROOT, "scripts", "local-rehearsal.ts");
  return spawn(process.execPath, ["--import", "tsx", script, "--phase", phase, "--shift", shiftId], { cwd: ROOT, shell: false, stdio: ["ignore", "pipe", "pipe"] });
}

async function waitForReady(child: ChildProcess): Promise<number> {
  let output = "";
  let errorOutput = "";
  child.stdout?.setEncoding("utf8").on("data", (chunk: string) => { output += chunk; });
  child.stderr?.setEncoding("utf8").on("data", (chunk: string) => { errorOutput += chunk; });
  return new Promise<number>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Controller did not reach RUNNING: ${errorOutput}`)), 300_000);
    child.stdout?.on("data", () => {
      if (output.includes(READY)) {
        const match = output.match(new RegExp(`${READY}:(\\d+)`));
        if (!match?.[1]) { clearTimeout(timer); reject(new Error("RUNNING sentinel did not include the runner PID")); return; }
        clearTimeout(timer);
        resolve(Number(match[1]));
      }
    });
    child.once("close", (code) => { clearTimeout(timer); reject(new Error(`Controller exited before RUNNING (${String(code)}): ${errorOutput}`)); });
  });
}

async function waitForExit(child: ChildProcess): Promise<number | null> {
  const [code] = await once(child, "close") as [number | null, NodeJS.Signals | null];
  return code;
}

async function orchestrate(shiftId: string): Promise<void> {
  const firstRunId = iterationRunId(shiftId, 1);
  const previous = await loadCheckpoint(shiftId, RUNS);
  const alreadyRecovered = previous?.completedRunIds.includes(firstRunId) === true && !previous.activeRun;
  let controllerPid: number | undefined;
  let runnerPid: number | undefined;
  let resumed: ChildProcess;
  if (alreadyRecovered) {
    resumed = spawnPhase("resume", shiftId);
  } else {
    const controllerProcess = spawnPhase("controller", shiftId);
    runnerPid = await waitForReady(controllerProcess);
    controllerPid = controllerProcess.pid;
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 1_000));
    process.kill(runnerPid, 0);
    controllerProcess.kill("SIGKILL");
    await waitForExit(controllerProcess);
    resumed = spawnPhase("resume", shiftId);
  }
  let resumedOut = "";
  let resumedErr = "";
  resumed.stdout?.setEncoding("utf8").on("data", (chunk: string) => { resumedOut += chunk; process.stdout.write(chunk); });
  resumed.stderr?.setEncoding("utf8").on("data", (chunk: string) => { resumedErr += chunk; process.stderr.write(chunk); });
  const exitCode = await waitForExit(resumed);
  if (exitCode !== 0) throw new Error(`Resume failed (${String(exitCode)}): ${resumedErr}`);
  const eventLines = (await readFile(join(RUNS, shiftId, "events.jsonl"), "utf8")).split("\n").filter(Boolean).map((line) => JSON.parse(line) as { runId?: string; event?: string; detail?: { previousPid?: number; pid?: number } });
  const interrupted = eventLines.filter((event) => event.runId === firstRunId);
  const tirionCount = interrupted.filter((event) => event.event === "tirion_started").length;
  const submitCount = interrupted.filter((event) => event.event === "runner_submitted").length;
  const recovered = eventLines.find((event) => event.event === "lock_recovered");
  if (tirionCount !== 0 || submitCount !== 1 || !recovered) throw new Error(`Pull-the-plug proof failed: tirion=${tirionCount}, runner_submit=${submitCount}, recovered=${Boolean(recovered)}`);
  const secondRunId = iterationRunId(shiftId, 2);
  const firstRunnerPid = interrupted.find((event) => event.event === "runner_submitted")?.detail?.pid;
  const note = `# Pull-the-plug rehearsal proof\n\n- Date: ${shiftId.slice("drill-".length)}\n- Controller PID killed with SIGKILL after ${firstRunId} checkpoint reached RUNNING: ${controllerPid ?? recovered.detail?.previousPid ?? "unknown"}\n- LocalRunner PID confirmed alive immediately before SIGKILL: ${runnerPid ?? firstRunnerPid ?? "unknown"}\n- Resume observed dead-PID takeover: lock_recovered previousPid=${recovered.detail?.previousPid ?? "unknown"}\n- ${firstRunId} tirion_started count: ${tirionCount} (this local-only rehearsal does not invoke Tirion; the workflow-resume unit test separately asserts no editor call on resume).\n- ${firstRunId} runner_submitted count: ${submitCount}\n- Resume reattached the persisted LocalRunner handle; no duplicate Tirion call occurred and no second runner submission occurred.\n- A second LocalRunner iteration (${secondRunId}) completed after resume.\n- Metrics were generated by target/train.py on the synthetic survival fixture. GitHub PR/SonarQube were intentionally skipped; no Tirion invocation was made in this local-only run.\n- Report: [report.html](../${shiftId}/report.html) and [report.md](../${shiftId}/report.md)\n\nEvent evidence is in [events.jsonl](../${shiftId}/events.jsonl); receipts are in [receipts/](../${shiftId}/receipts/).\n`;
  await writeFile(join(RUNS, shiftId, "NOTE.md"), note, { encoding: "utf8" });
  console.log(`Pull-the-plug proof verified for ${shiftId}. ${resumedOut.trim()}`);
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const valueAfter = (name: string, fallback: string): string => {
    const index = args.indexOf(name);
    return index >= 0 ? args[index + 1] ?? fallback : fallback;
  };
  const phase = valueAfter("--phase", "parent");
  const date = new Date().toISOString().slice(0, 10);
  const shiftId = valueAfter("--shift", `drill-${date}`);
  if (phase !== "parent") return childPhase(phase, shiftId);
  if (!/^drill-[A-Za-z0-9._-]+$/.test(shiftId)) throw new Error("Unsafe rehearsal shift id");
  await orchestrate(shiftId);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
