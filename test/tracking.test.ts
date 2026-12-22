import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig, validateConfig } from "../src/config.ts";
import { readTrackingLinks, trackShift } from "../src/tracking/shift-tracking.ts";
import { WandbTracker, type TrackingPayload } from "../src/tracking/wandb.ts";
import type { EpochShiftConfig, RunReceipt } from "../src/types.ts";

function run(runId: string, outcome: RunReceipt["outcome"], score: number | null): RunReceipt {
  return {
    schemaVersion: 1, shiftId: "s", runId, attempt: 0, outcome, hypothesis: null, branch: "b", commitSha: "abc", changedFiles: [], runnerHandle: null,
    metrics: score === null ? null : { schemaVersion: 1, runId, splitHash: "split", seed: 42, metricName: "harrell_c_index", cvScore: score, trainScore: score + 0.1, foldScores: [score, score], durationSeconds: 1, modelFamily: "fixture", featureCount: 2 },
    baselineScore: 0.6, previousBestScore: 0.6, deltaFromBest: score === null ? null : score - 0.6, overfitGap: 0.1, verifierErrors: [], sonarGate: null, draftPrUrl: null, startedAt: `2026-12-22T0${runId.at(-1)}:00:00.000Z`, finishedAt: "2026-12-22T09:00:00.000Z", durationSeconds: 1, honestNote: "note",
  };
}

async function withShift(callback: (runsDir: string, config: EpochShiftConfig) => Promise<void>): Promise<void> {
  const runsDir = await mkdtemp(join(tmpdir(), "epochshift-tracking-"));
  try {
    await mkdir(join(runsDir, "s"), { recursive: true });
    await callback(runsDir, { ...await loadConfig(), shiftId: "s", wandb: { enabled: true, project: "demo" } });
  } finally { await rm(runsDir, { recursive: true, force: true }); }
}

test("tracking uploads each receipt once and always refreshes the overview", async () => withShift(async (runsDir, config) => {
  const sent: TrackingPayload[] = [];
  const tracker = new WandbTracker({ enabled: true, project: "demo" }, "python3", async (payload) => {
    sent.push(payload);
    return `noise\n${JSON.stringify(Object.fromEntries(payload.runs.map((entry) => [entry.id, `https://example.invalid/${entry.id}`])))}\n`;
  });
  const receipts = [run("run-000", "BASELINE", 0.6), run("run-001", "READY_FOR_REVIEW", 0.62), run("run-002", "BLOCKED_RUNNER", null)];
  assert.equal(await trackShift({ config, receipts: receipts.slice(0, 2), runsDir, overview: false, tracker }), true);
  assert.equal(await trackShift({ config, receipts, runsDir, overview: true, tracker }), true);
  assert.deepEqual(sent.map((payload) => payload.runs.map((entry) => entry.id)), [["s-run-000", "s-run-001"], ["s-run-002", "s-overview"]]);
  assert.deepEqual(sent[1]?.runs[1]?.history.map((row) => row.best_cv_score), [0.6, 0.62, 0.62]);
  assert.equal(Object.keys(await readTrackingLinks(join(runsDir, "s"))).length, 4);
}));

test("a W&B outage is logged and never stops the shift", async () => withShift(async (runsDir, config) => {
  const tracker = new WandbTracker({ enabled: true, project: "demo" }, "python3", async () => { throw new Error("network down"); });
  assert.equal(await trackShift({ config, receipts: [run("run-000", "BASELINE", 0.6)], runsDir, overview: false, tracker }), false);
  assert.match(await readFile(join(runsDir, "s", "events.jsonl"), "utf8"), /wandb_failed.*network down/);
  assert.equal(await trackShift({ config: { ...config, wandb: undefined }, receipts: [run("run-000", "BASELINE", 0.6)], runsDir, overview: false }), false);
}));

test("W&B config is optional and rejects unsafe project names", async () => {
  const raw = JSON.parse(await readFile("epochshift.config.json", "utf8")) as Record<string, unknown>;
  assert.equal(validateConfig({ ...raw, wandb: undefined }).wandb, undefined);
  assert.throws(() => validateConfig({ ...raw, wandb: { enabled: true, project: "a/b" } }), /project/);
  await assert.rejects(new WandbTracker({ enabled: true, project: "demo" }, "python3", async () => "[]").log([]), /no links/);
});
