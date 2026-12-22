import test from "node:test";
import { failureCause } from "../src/runners/failure-cause.ts";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import type { ChildProcess } from "node:child_process";
import { KaggleRunner, kernelNameFor } from "../src/runners/kaggle-runner.ts";
import { LocalRunner, type ProcessSpawner } from "../src/runners/local-runner.ts";
import type { CommandExecutor } from "../src/runners/adapter.ts";
import type { RunHandle } from "../src/types.ts";

function kaggleConfig() {
  return { username: "tester", kernelSlug: "epochshift-test", datasetSources: [], competitionSources: ["novartis-breastcancer"], isPrivate: true, enableGpu: false, enableInternet: false, pollTimeoutSeconds: 30, pollIntervalSeconds: 1 };
}

async function createSources(root: string): Promise<string> {
  const target = join(root, "target");
  await mkdir(target, { recursive: true });
  for (const file of ["run_experiment.py", "score.py", "diagnostics.py", "explain.py", "train.py", "evaluate.py", "prepare_split.py", "synthetic_fixture.py", "path_safety.py"]) await writeFile(join(target, file), "# source\n", "utf8");
  return root;
}

function localProcess(pid: number): ChildProcess {
  const processLike = new PassThrough() as unknown as ChildProcess;
  Object.assign(processLike, { pid, stdout: new PassThrough(), stderr: new PassThrough(), kill: () => true });
  setImmediate(() => processLike.emit("close", 0, null));
  return processLike;
}

test("Kaggle submit stages clean metadata and pushes with arguments", async () => {
  const directory = await mkdtemp(join(tmpdir(), "epochshift-kaggle-submit-"));
  try {
    const sourceRoot = await createSources(join(directory, "worktree"));
    const calls: string[][] = [];
    const execute: CommandExecutor = async (_command, args) => { calls.push(args); return { stdout: "Kernel pushed to https://www.kaggle.com/code/actual-owner/actual-kernel", stderr: "" }; };
    const runner = new KaggleRunner({ config: kaggleConfig(), sourceRoot, stageRoot: join(directory, "stage"), execFile: execute });
    const handle = await runner.submit({ shiftId: "night-1", runId: "run-1", attempt: 0, worktreeDir: sourceRoot, artifactDir: join(directory, "out"), seed: 17 });
    assert.equal(handle.kernelRef, "actual-owner/actual-kernel");
    assert.deepEqual(calls[0].slice(0, 3), ["kernels", "push", "-p"]);
    const metadata = JSON.parse(await readFile(join(directory, "stage", "run-1", "kernel-metadata.json"), "utf8")) as Record<string, unknown>;
    assert.equal(metadata.is_private, true);
    const kernelName = kernelNameFor("epochshift-test", "night-1", "run-1", 0);
    assert.equal(metadata.title, kernelName);
    assert.equal(metadata.id, `tester/${kernelName}`);
    assert.deepEqual(metadata.competition_sources, ["novartis-breastcancer"]);
    assert.equal(JSON.stringify(metadata).includes("secret"), false);
    const launcher = await readFile(join(directory, "stage", "run-1", "launcher.py"), "utf8");
    assert.equal(launcher.includes("/kaggle/working"), true);
    assert.equal(launcher.includes("/kaggle/input/novartis-breastcancer"), true);
    assert.equal(launcher.includes("'--run-id', 'run-1'"), true);
    const filesStart = launcher.indexOf("FILES = ") + "FILES = ".length;
    const filesEnd = launcher.indexOf("\nwith tempfile", filesStart);
    const bundled = JSON.parse(launcher.slice(filesStart, filesEnd)) as Record<string, string>;
    assert.deepEqual(Object.keys(bundled).sort(), ["diagnostics.py", "evaluate.py", "explain.py", "path_safety.py", "prepare_split.py", "run_experiment.py", "score.py", "synthetic_fixture.py", "train.py"]);
    for (const encoded of Object.values(bundled)) assert.equal(Buffer.from(encoded, "base64").toString("utf8"), "# source\n");
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("Kaggle kernel names are unique per shift, run and attempt and fit the title limit", () => {
  const slug = "epochshift-runner";
  const names = [
    kernelNameFor(slug, "night-kaggle-20261220", "run-001", 0),
    kernelNameFor(slug, "night-kaggle-20261220", "run-001", 1),
    kernelNameFor(slug, "night-kaggle-20261220", "run-002", 0),
    kernelNameFor(slug, "gate-check-1222", "run-001", 0),
  ];
  assert.equal(new Set(names).size, names.length);
  for (const name of names) assert.match(name, /^[a-z0-9-]{5,50}$/);
  assert.equal(kernelNameFor(slug, "night-kaggle-20261220", "run-001", 0), names[0]);
  assert.throws(() => kernelNameFor("x".repeat(45), "night", "run-001", 0), /exceeds 50/);
});

test("Local submit clears metrics left by an earlier attempt", async () => {
  const directory = await mkdtemp(join(tmpdir(), "epochshift-stale-metrics-"));
  try {
    await writeFile(join(directory, "metrics.json"), "{}", "utf8");
    const runner = new LocalRunner({ spawnProcess: () => localProcess(987654321), isPidAlive: () => false });
    const handle = await runner.submit({ shiftId: "night-1", runId: "run-1", attempt: 1, worktreeDir: directory, artifactDir: directory, seed: 1 });
    assert.equal((await runner.poll(handle)).state, "failed");
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("Kaggle rejects unsafe run IDs before staging", async () => {
  const directory = await mkdtemp(join(tmpdir(), "epochshift-kaggle-invalid-"));
  try {
    const runner = new KaggleRunner({ config: kaggleConfig(), stageRoot: join(directory, "stage"), execFile: async () => ({ stdout: "", stderr: "" }) });
    await assert.rejects(runner.submit({ shiftId: "night-1", runId: "../escaped", attempt: 0, worktreeDir: directory, artifactDir: join(directory, "out"), seed: 1 }), /unsafe/);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("Kaggle reattach polls saved kernel without pushing; poll handles errors and timeout", async () => {
  let now = 1_000_000;
  const calls: string[][] = [];
  let failPoll = false;
  let remote = "KernelWorkerStatus.RUNNING";
  const execute: CommandExecutor = async (_command, args) => {
    calls.push(args);
    if (failPoll) throw new Error("Kaggle unavailable");
    return { stdout: remote, stderr: "" };
  };
  const runner = new KaggleRunner({ config: kaggleConfig(), pollTimeoutSeconds: 5, execFile: execute, now: () => now });
  const handle: RunHandle = { runner: "kaggle", runId: "run-1", submittedAt: new Date(now).toISOString(), artifactDir: "/tmp/output", kernelRef: "tester/epochshift-test" };
  assert.equal((await runner.reattach(handle)).state, "running");
  assert.deepEqual(calls[0], ["kernels", "status", "tester/epochshift-test"]);
  failPoll = true;
  for (let attempt = 0; attempt < 4; attempt += 1) assert.equal((await runner.poll(handle)).state, "running");
  failPoll = false;
  assert.equal((await runner.poll(handle)).state, "running");
  failPoll = true;
  for (let attempt = 0; attempt < 4; attempt += 1) assert.equal((await runner.poll(handle)).state, "running");
  assert.equal((await runner.poll(handle)).state, "failed");
  failPoll = false;
  now += 5000;
  assert.equal((await runner.poll(handle)).state, "timed_out");
  remote = "KernelWorkerStatus.COMPLETE";
  assert.equal((await runner.reattach(handle)).state, "completed");
  assert.equal(calls.length, 13);
});

test("Local submit, poll and reattach retain PID without a second spawn", async () => {
  const directory = await mkdtemp(join(tmpdir(), "epochshift-local-"));
  try {
    let spawns = 0;
    const spawner: ProcessSpawner = (_command, args, options) => {
      spawns += 1;
      assert.equal(options.shell, false);
      assert.equal(options.detached, true);
      assert.equal(typeof options.stdio[1], "number");
      assert.ok(args.includes("--synthetic"));
      assert.deepEqual(args.slice(args.indexOf("--run-id"), args.indexOf("--run-id") + 2), ["--run-id", "run-2"]);
      return localProcess(987654321);
    };
    const runner = new LocalRunner({ synthetic: true, spawnProcess: spawner, isPidAlive: () => true });
    const handle = await runner.submit({ shiftId: "night-1", runId: "run-2", attempt: 0, worktreeDir: directory, artifactDir: join(directory, "out"), seed: 23 });
    assert.equal(handle.pid, 987654321);
    assert.equal((await runner.reattach(handle)).state, "running");
    assert.equal(spawns, 1);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("Local reattach detects completed, failed, timeout and cancellation", async () => {
  const directory = await mkdtemp(join(tmpdir(), "epochshift-local-states-"));
  try {
    const artifactDir = join(directory, "artifacts");
    await mkdir(artifactDir);
    const now = Date.now();
    const runner = new LocalRunner({ runTimeoutSeconds: 1, now: () => now, isPidAlive: () => false, killProcess: () => { throw new Error("no process"); } });
    const dead: RunHandle = { runner: "local", runId: "run-x", submittedAt: new Date(now - 2000).toISOString(), artifactDir, pid: 987654321 };
    assert.equal((await runner.reattach(dead)).state, "failed");
    const liveTimedOutRunner = new LocalRunner({ runTimeoutSeconds: 1, now: () => now, isPidAlive: () => true });
    assert.equal((await liveTimedOutRunner.poll(dead)).state, "timed_out");
    await writeFile(join(artifactDir, "metrics.json"), "{}", "utf8");
    const generousRunner = new LocalRunner({ runTimeoutSeconds: 60, isPidAlive: () => false, killProcess: () => { throw new Error("no process"); } });
    const refreshed = { ...dead, submittedAt: new Date().toISOString() };
    assert.equal((await generousRunner.reattach(refreshed)).state, "completed");
    await rm(join(artifactDir, "metrics.json"));
    assert.equal((await generousRunner.poll(refreshed)).state, "failed");
    await assert.rejects(generousRunner.cancel(refreshed), /ESRCH|process/i);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("failure cause skips wrapper errors in local and Kaggle logs", () => {
  const text = "Traceback (most recent call last):\n  File \"train.py\", line 9\nKeyError: 'AGE'\nRuntimeError: train.py failed with exit code 1\nsubprocess.CalledProcessError: Command returned non-zero exit status 1.\n";
  assert.equal(failureCause(text), "KeyError: 'AGE'");
  assert.equal(failureCause(JSON.stringify([{ data: text.slice(0, 70) }, { data: text.slice(70) }])), "KeyError: 'AGE'");
  assert.equal(failureCause("all fine\n"), null);
});

test("a failed Kaggle kernel reports the training error from its log", async () => {
  const artifactDir = await mkdtemp(join(tmpdir(), "epochshift-kaggle-log-"));
  try {
    const runner = new KaggleRunner({ config: { username: "u", kernelSlug: "k", datasetSources: [], competitionSources: ["c"], isPrivate: true, enableGpu: false, enableInternet: false, pollTimeoutSeconds: 60, pollIntervalSeconds: 1 }, execFile: async (_command, args) => {
      if (args[1] === "output") await writeFile(join(artifactDir, "k-run.log"), JSON.stringify([{ stream_name: "stderr", data: "ValueError: bad fold\n" }]), "utf8");
      return { stdout: args[1] === "status" ? "KernelWorkerStatus.ERROR" : "", stderr: "" };
    } });
    const status = await runner.poll({ runner: "kaggle", runId: "run-001", submittedAt: new Date().toISOString(), artifactDir, kernelRef: "u/k-run" });
    assert.equal(status.state, "failed");
    assert.equal(status.message, "Kaggle training failed: ValueError: bad fold");
  } finally { await rm(artifactDir, { recursive: true, force: true }); }
});
