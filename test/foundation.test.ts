import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { validateConfig } from "../src/config.ts";
import { acquireLock } from "../src/lock.ts";
import { appendEvent } from "../src/logger.ts";
import { loadCheckpoint, saveCheckpoint } from "../src/checkpoint.ts";
import type { EpochShiftConfig, ShiftCheckpoint } from "../src/types.ts";

function configFixture(): EpochShiftConfig {
  return {
    shiftId: "night-test", projectName: "EpochShift", runner: "local", metricName: "roc_auc", metricDirection: "maximize", minDelta: 0.01,
    seed: 42, maxIterations: 2, maxDurationHours: 6, slotIntervalMinutes: 1, maxRevisionsPerRun: 1,
    allowedEditPaths: ["target/train.py"], frozenPaths: ["target/evaluate.py"],
    sonarqube: { hostUrl: "https://sonarcloud.io", projectKey: "project", branchBase: "main", pollTimeoutSeconds: 30, pollIntervalSeconds: 5 },
    github: { repo: "owner/repo", baseBranch: "main", openDraftPrs: true },
    local: { pythonBin: "python3", trainScript: "target/train.py", runTimeoutSeconds: 300 },
    models: { analyst: "echo", morningEditor: "echo", tirionAccess: "workspace" }
  };
}

function checkpointFixture(): ShiftCheckpoint {
  return { schemaVersion: 1, shiftId: "night-test", startedAt: new Date().toISOString(), updatedAt: new Date().toISOString(), baseline: null, bestScore: null, bestRunId: null, completedRunIds: [], seenHypothesisFingerprints: [], activeRun: null };
}

test("config validation rejects missing required fields", () => {
  const config = configFixture() as unknown as Record<string, unknown>;
  delete config.shiftId;
  assert.throws(() => validateConfig(config), /config.shiftId/);
  const invalidId = configFixture() as unknown as Record<string, unknown>;
  invalidId.shiftId = "../escape";
  assert.throws(() => validateConfig(invalidId), /shiftId may contain only/);
  const overlapping = configFixture() as unknown as Record<string, unknown>;
  overlapping.allowedEditPaths = ["target/train.py"];
  overlapping.frozenPaths = ["target/train.py"];
  assert.throws(() => validateConfig(overlapping), /must not overlap/);
});

test("Kaggle config keeps local settings used for Tirion timeouts", () => {
  const config = { ...configFixture(), runner: "kaggle", kaggle: { username: "tester", kernelSlug: "slug", datasetSources: [], competitionSources: ["comp"], isPrivate: true, enableGpu: false, enableInternet: false, pollTimeoutSeconds: 30, pollIntervalSeconds: 5 } };
  assert.equal(validateConfig(config).local?.runTimeoutSeconds, 300);
  const withoutLocal: Record<string, unknown> = { ...config };
  delete withoutLocal.local;
  assert.equal(validateConfig(withoutLocal).local, undefined);
});

test("lock prevents a second live controller and releases cleanly", async () => {
  const directory = await mkdtemp(join(tmpdir(), "epochshift-lock-"));
  try {
    const path = join(directory, "shift.lock");
    const first = await acquireLock(path);
    assert.equal(first.recovered, false);
    await assert.rejects(acquireLock(path), /live PID/);
    await first.release();
    const next = await acquireLock(path);
    await next.release();
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("lock takes over a dead PID lock and reports recovery", async () => {
  const directory = await mkdtemp(join(tmpdir(), "epochshift-stale-lock-"));
  try {
    const path = join(directory, "shift.lock");
    await import("node:fs/promises").then(({ writeFile }) => writeFile(path, JSON.stringify({ pid: 2147483647, createdAt: "old" })));
    const acquisition = await acquireLock(path);
    assert.equal(acquisition.recovered, true);
    assert.equal(acquisition.previousPid, 2147483647);
    await acquisition.release();
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("logger appends ISO JSONL and redacts secret values", async () => {
  const directory = await mkdtemp(join(tmpdir(), "epochshift-log-"));
  try {
    await appendEvent("night-test", { runId: "run-001", role: "system", event: "test", step: "PLANNED", detail: { apiToken: "private-value", message: "ghp_abcdefghijklmnopqrstuv KGAT_abcdefghijklmnopqrstuv sqp_abcdefghijklmnopqrstuv squ_abcdefghijklmnopqrstuv" } }, directory);
    const line = (await readFile(join(directory, "night-test", "events.jsonl"), "utf8")).trim();
    const parsed = JSON.parse(line) as { ts: string; detail: Record<string, string> };
    assert.match(parsed.ts, /^\d{4}-\d\d-\d\dT.*Z$/);
    assert.equal(parsed.detail.apiToken, "[REDACTED]");
    assert.equal(parsed.detail.message, "[REDACTED] [REDACTED] [REDACTED] [REDACTED]");
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("checkpoint is persisted as valid JSON", async () => {
  const directory = await mkdtemp(join(tmpdir(), "epochshift-checkpoint-"));
  try {
    await saveCheckpoint("night-test", checkpointFixture(), directory);
    const content = await readFile(join(directory, "night-test", "checkpoint.json"), "utf8");
    assert.equal((JSON.parse(content) as ShiftCheckpoint).shiftId, "night-test");
    assert.equal((await loadCheckpoint("night-test", directory))?.schemaVersion, 1);
    assert.equal(await loadCheckpoint("missing", directory), null);
  } finally { await rm(directory, { recursive: true, force: true }); }
});
