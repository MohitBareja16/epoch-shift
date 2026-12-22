import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cvProgressionChart, shiftTimelineChart, trainValidationGapChart } from "../src/report/charts.ts";
import { renderReport } from "../src/report/render.ts";
import type { RunReceipt } from "../src/types.ts";

function receipt(runId: string, outcome: RunReceipt["outcome"], cvScore: number | null): RunReceipt {
  return {
    schemaVersion: 1, shiftId: "report-test", runId, attempt: 0, outcome,
    hypothesis: runId === "run-000" ? null : { id: "hyp-1", title: "Regularize", category: "regularization", rationale: "Reduce overfit", expectedDirection: "increase", plannedChange: "Increase alpha", targetFiles: ["target/train.py"], fingerprint: "hash" },
    branch: `exp/${runId}`, commitSha: null, changedFiles: [], runnerHandle: null,
    metrics: cvScore === null ? null : { schemaVersion: 1, runId, splitHash: "split-a", seed: 42, metricName: "harrell_c_index", cvScore, trainScore: cvScore + 0.1, foldScores: [cvScore, cvScore], durationSeconds: 3, modelFamily: "fixture", featureCount: 2 },
    baselineScore: 0.65, previousBestScore: 0.65, deltaFromBest: cvScore === null ? null : cvScore - 0.65,
    overfitGap: cvScore === null ? null : 0.1, verifierErrors: [], sonarGate: null, draftPrUrl: null,
    startedAt: "2026-12-21T00:00:00.000Z", finishedAt: "2026-12-21T00:00:03.000Z", durationSeconds: 3,
    honestNote: outcome === "READY_FOR_REVIEW" ? "Verified and ready." : "Training failed safely.",
  };
}

async function withTemp(callback: (directory: string) => Promise<void>): Promise<void> {
  const directory = await mkdtemp(join(tmpdir(), "epochshift-report-"));
  try { await callback(directory); } finally { await rm(directory, { recursive: true, force: true }); }
}

test("charts gracefully render no-run and single-run cases with descriptions", () => {
  assert.match(cvProgressionChart([], null), /No experiment runs recorded/);
  assert.match(trainValidationGapChart([]), /No experiment runs recorded/);
  assert.match(shiftTimelineChart([]), /No timeline events recorded/);
  const one = receipt("run-000", "BASELINE", 0.65);
  assert.match(cvProgressionChart([one], 0.65), /aria-label="run-000: Starting model/);
  assert.match(trainValidationGapChart([one]), /Train vs\. validation gap/);
  assert.match(shiftTimelineChart([{ label: "run-000", startedAt: one.startedAt, finishedAt: one.finishedAt, outcome: one.outcome }]), /data-tip="run-000: Baseline/);
});

test("charts render all-failed and mixed outcome statuses", () => {
  const failed = [receipt("run-001", "BLOCKED_RUNNER", null), receipt("run-002", "BLOCKED_GATE", null)];
  assert.match(cvProgressionChart(failed, 0.65), /no valid CV score/);
  assert.match(trainValidationGapChart(failed), /No valid train\/validation pairs recorded/);
  const mixed = [receipt("run-001", "READY_FOR_REVIEW", 0.8), receipt("run-002", "DISCARDED_NO_GAIN", 0.7), receipt("run-003", "BLOCKED_RUNNER", null)];
  const chart = cvProgressionChart(mixed, 0.65);
  assert.match(chart, /point accepted/);
  assert.match(chart, /point no-gain/);
  assert.match(chart, /point blocked/);
  assert.match(chart, /stroke-dasharray/);
});

test("renderer writes self-contained HTML and Markdown including corrupt receipt warning", async () => withTemp(async (directory) => {
  const shiftDir = join(directory, "report-test");
  const receiptDir = join(shiftDir, "receipts");
  await mkdir(receiptDir, { recursive: true });
  await writeFile(join(receiptDir, "run-001.json"), JSON.stringify(receipt("run-001", "READY_FOR_REVIEW", 0.82)), "utf8");
  await writeFile(join(receiptDir, "run-002.json"), "{broken", "utf8");
  await writeFile(join(shiftDir, "events.jsonl"), [
    JSON.stringify({ ts: "2026-12-21T00:00:00.000Z", runId: "run-001", event: "tirion_started" }),
    JSON.stringify({ ts: "2026-12-21T00:00:01.000Z", runId: "run-001", event: "lock_recovered" }),
  ].join("\n"), "utf8");
  const result = await renderReport({ shiftId: "report-test", runsDir: directory, brief: { narrative: "A concise account.", nextNightQueue: ["Review the blocked evidence", "Test one regularization change"] } });
  const html = await readFile(result.htmlPath, "utf8");
  const markdown = await readFile(result.markdownPath, "utf8");
  assert.match(html, /Needs you today/);
  assert.match(html, /Experiment leaderboard/);
  assert.match(html, /what went wrong/);
  assert.match(html, /MISSING\/CORRUPT RECEIPT/);
  assert.match(html, /Crash recovery and audit integrity/);
  assert.equal(html.match(/<script/g)?.length, 1);
  assert.doesNotMatch(html, /<script[^>]*src|<link|@import|url\(|https?:\/\//i);
  assert.match(markdown, /What went wrong/);
  assert.match(markdown, /MISSING\/CORRUPT RECEIPT/);
  assert.equal(result.stats.recoveries, 1);
  assert.equal(result.stats.duplicateTirionRunIds.length, 0);
  assert.deepEqual(result.warnings, ["run-002.json: MISSING/CORRUPT RECEIPT"]);
}));

test("report does not count skipped SonarQube checks as blocked", async () => withTemp(async (directory) => {
  const receiptDir = join(directory, "report-test", "receipts");
  await mkdir(receiptDir, { recursive: true });
  const statuses = ["SKIPPED", "OK", "PENDING"] as const;
  for (const [index, status] of statuses.entries()) {
    const entry = { ...receipt(`run-00${index}`, index === 0 ? "BASELINE" : "READY_FOR_REVIEW", 0.7), sonarGate: { status, commitSha: "sha", checkedAt: "2026-12-21T00:00:00.000Z" } };
    await writeFile(join(receiptDir, `run-00${index}.json`), JSON.stringify(entry), "utf8");
  }
  const { stats } = await renderReport({ shiftId: "report-test", runsDir: directory });
  assert.equal(stats.gatePassed, 1);
  assert.equal(stats.gateBlocked, 1);
}));

test("report flags repeated Tirion calls only within the same attempt", async () => withTemp(async (directory) => {
  const shiftDir = join(directory, "report-test");
  await mkdir(shiftDir, { recursive: true });
  const starts: Array<[string, number]> = [["run-001", 0], ["run-001", 1], ["run-002", 0], ["run-002", 0]];
  await writeFile(join(shiftDir, "events.jsonl"), starts.map(([runId, attempt]) => JSON.stringify({ ts: "2026-12-21T00:00:00.000Z", runId, event: "tirion_started", detail: { attempt } })).join("\n"), "utf8");
  const { stats } = await renderReport({ shiftId: "report-test", runsDir: directory });
  assert.deepEqual(stats.duplicateTirionRunIds, ["run-002"]);
}));

test("best score uses accepted runs only and reports the gain over baseline", async () => withTemp(async (directory) => {
  const receiptDir = join(directory, "report-test", "receipts");
  await mkdir(receiptDir, { recursive: true });
  const entries = [receipt("run-000", "BASELINE", 0.65), receipt("run-001", "READY_FOR_REVIEW", 0.7), { ...receipt("run-002", "READY_FOR_REVIEW", 0.72), baseRunId: "run-001", deltaFromBest: 0.02 }, receipt("run-003", "BLOCKED_GATE", 0.9)];
  for (const [index, entry] of entries.entries()) await writeFile(join(receiptDir, `${entry.runId}.json`), JSON.stringify({ ...entry, startedAt: `2026-12-21T0${index}:00:00.000Z` }), "utf8");
  const { stats, markdownPath } = await renderReport({ shiftId: "report-test", runsDir: directory });
  assert.equal(stats.bestScore, 0.72);
  assert.ok(Math.abs((stats.bestDelta ?? 0) - 0.07) < 1e-12);
  const markdown = await readFile(markdownPath, "utf8");
  assert.match(markdown, /\| run-002 .*\| 2\/2 \|/);
  assert.match(markdown, /likely optimistic/);
  assert.match(markdown, /Inspect run-003/);
}));

test("empty report explicitly records zero failures and baseline/dashboard sections", async () => withTemp(async (directory) => {
  const result = await renderReport({ shiftId: "empty", runsDir: directory });
  const html = await readFile(result.htmlPath, "utf8");
  assert.match(html, /0 failures recorded — verify logs for completeness\./);
  assert.match(html, /Best CV score/);
  assert.match(html, /Next night&#39;s queue/);
}));

test("report explains results in plain words, lists every failure, and escapes model text", async () => withTemp(async (directory) => {
  const receiptDir = join(directory, "report-test", "receipts");
  await mkdir(receiptDir, { recursive: true });
  const accepted = receipt("run-001", "READY_FOR_REVIEW", 0.7);
  const second = { ...receipt("run-002", "READY_FOR_REVIEW", 0.72), baseRunId: "run-001", deltaFromBest: 0.02, draftPrUrl: "javascript:alert(1)" };
  const noGain = { ...receipt("run-003", "DISCARDED_NO_GAIN", 0.721), deltaFromBest: 0.001, verifierErrors: ["V6 improvement 0.001 is below minDelta 0.002"] };
  const gate = { ...receipt("run-004", "BLOCKED_GATE", 0.73), deltaFromBest: 0.01, sonarGate: { status: "ERROR" as const, commitSha: "sha", checkedAt: "2026-12-21T00:00:00.000Z", failedConditions: ["SonarQube quality gate is ERROR", "target/train.py:9: fix me"] } };
  if (gate.hypothesis) gate.hypothesis = { ...gate.hypothesis, title: "<img src=x>" };
  const entries = [receipt("run-000", "BASELINE", 0.65), accepted, second, noGain, gate];
  for (const [index, entry] of entries.entries()) await writeFile(join(receiptDir, `${entry.runId}.json`), JSON.stringify({ ...entry, startedAt: `2026-12-21T0${index}:00:00.000Z` }), "utf8");
  const { htmlPath } = await renderReport({ shiftId: "report-test", runsDir: directory });
  const html = await readFile(htmlPath, "utf8");
  assert.match(html, /<h1>The model improved from 0\.6500 to 0\.7200<\/h1>/);
  assert.match(html, /4 experiments: 2 accepted, 1 without a gain, 1 blocked/);
  assert.match(html, /Gained only 0\.0010; it needed at least 0\.002\./);
  assert.match(html, /SonarQube rejected the code: target\/train\.py:9: fix me\./);
  assert.match(html, /It would have gained \+0\.0100/);
  assert.match(html, /all 2 accepted changes/);
  assert.doesNotMatch(html, /<img src=x>|href="javascript:|BLOCKED_GATE|READY_FOR_REVIEW|Demo data/);
}));

function diagnosticsFixture(cvScore: number): Record<string, unknown> {
  const curve = { x: [0, 0.5, 1], y: [0, 0.7, 1] };
  return {
    schemaVersion: 1, runId: "run-001", splitHash: "split-a", cvScore, patients: 40, events: 20, cvInterval: [0.6, 0.8],
    roc: { ...curve, auc: 0.712 }, pr: { ...curve, ap: 0.69, prevalence: 0.5 }, calibration: null,
    distribution: { edges: [0, 0.5, 1], noEvent: [0.6, 0.4], event: [0.3, 0.7] },
    survival: { days: [0, 100], groups: [{ label: "Low risk", patients: 20, survival: [1, 0.8] }, { label: "High risk", patients: 20, survival: [1, 0.2] }] },
    confusion: { truePositive: 12, falsePositive: 8, falseNegative: 8, trueNegative: 12 },
    training: { learningCurve: { iterations: [1, 2, 3], train: [0.7, 0.6, 0.5], validation: [0.7, 0.65, 0.68] }, importance: { folds: 5, features: [{ name: "<img src=x>", drop: 0.02 }] } },
  };
}

test("report draws evaluation curves that match the receipt and escapes trainer text", async () => withTemp(async (directory) => {
  const shiftDir = join(directory, "report-test");
  await mkdir(join(shiftDir, "receipts"), { recursive: true });
  await mkdir(join(shiftDir, "artifacts", "run-001"), { recursive: true });
  await writeFile(join(shiftDir, "receipts", "run-001.json"), JSON.stringify(receipt("run-001", "READY_FOR_REVIEW", 0.7)), "utf8");
  const save = (value: unknown): Promise<void> => writeFile(join(shiftDir, "artifacts", "run-001", "diagnostics.json"), JSON.stringify(value), "utf8");
  const render = async (): Promise<string> => readFile((await renderReport({ shiftId: "report-test", runsDir: directory })).htmlPath, "utf8");
  await save(diagnosticsFixture(0.7));
  const html = await render();
  for (const expected of [/AUC 0\.712/, /Kaplan-Meier/, /Confusion matrix/, /Lowest at 2/, /95% interval 0\.600 to 0\.800/, /rankings, not probabilities/, /&lt;img src=x&gt;/]) assert.match(html, expected);
  assert.doesNotMatch(html, /<img|NaN|undefined/);
  await save(diagnosticsFixture(0.9));
  assert.match(await render(), /No evaluation curves were saved for run-001/);
  await save({ ...diagnosticsFixture(0.7), roc: { auc: 0.7, x: [0, "1"], y: [0, 1] } });
  assert.match(await render(), /No evaluation curves were saved for run-001/);
  await save({ ...diagnosticsFixture(0.7), training: { learningCurve: "bad" } });
  assert.match(await render(), /does not record a loss per iteration/);
}));
