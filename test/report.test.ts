import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gainWaterfall, shiftTimelineChart, trainValidationGapChart } from "../src/report/charts.ts";
import { explainRun } from "../src/report/describe.ts";
import { skyHero, type HeroInput } from "../src/report/hero.ts";
import { learningSection } from "../src/report/learning.ts";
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

function hero(receipts: RunReceipt[], over: Partial<HeroInput> = {}): string {
  return skyHero({ receipts, baselineScore: 0.65, bestScore: 0.65, bestDelta: 0, startedAt: receipts[0]?.startedAt ?? null, finishedAt: receipts.at(-1)?.finishedAt ?? null, totalHours: 0, accepted: 0, gatePassed: 0, gateBlocked: 0, recoveries: 0, interval: null, crashes: [], caveat: "", wandbUrl: null, ...over });
}

/** Render receipts and event lines into a temp shift and return both reports. */
async function rendered(directory: string, entries: RunReceipt[], events: object[] = []): Promise<{ html: string; markdown: string }> {
  const shiftDir = join(directory, "report-test");
  await mkdir(join(shiftDir, "receipts"), { recursive: true });
  for (const entry of entries) await writeFile(join(shiftDir, "receipts", `${entry.runId}.json`), JSON.stringify(entry), "utf8");
  await writeFile(join(shiftDir, "events.jsonl"), events.map((event) => JSON.stringify(event)).join("\n"), "utf8");
  const result = await renderReport({ shiftId: "report-test", runsDir: directory });
  return { html: await readFile(result.htmlPath, "utf8"), markdown: await readFile(result.markdownPath, "utf8") };
}

test("charts gracefully render no-run and single-run cases with descriptions", () => {
  assert.match(hero([]), /No experiment runs recorded/);
  assert.match(trainValidationGapChart([]), /No experiment runs recorded/);
  assert.match(shiftTimelineChart([]), /No timeline events recorded/);
  const one = receipt("run-000", "BASELINE", 0.65);
  assert.match(hero([one]), /aria-label="run-000: Starting model/);
  assert.match(trainValidationGapChart([one]), /Train vs\. validation gap/);
  assert.match(shiftTimelineChart([{ label: "run-000", startedAt: one.startedAt, finishedAt: one.finishedAt, outcome: one.outcome }]), /data-tip="run-000: Baseline/);
});

test("charts render all-failed and mixed outcome statuses", () => {
  const failed = [receipt("run-001", "BLOCKED_RUNNER", null), receipt("run-002", "BLOCKED_GATE", null)];
  assert.match(hero(failed), /no valid CV score/);
  assert.match(trainValidationGapChart(failed), /No valid train\/validation pairs recorded/);
  const mixed = [receipt("run-001", "READY_FOR_REVIEW", 0.8), receipt("run-002", "DISCARDED_NO_GAIN", 0.7), receipt("run-003", "BLOCKED_RUNNER", null)];
  const chart = hero(mixed);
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
  assert.match(html, /What went wrong/);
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

test("hero with one run shorter than an hour has minute labels and no broken numbers", () => {
  const one = { ...receipt("run-000", "BASELINE", 0.65), finishedAt: "2026-12-21T00:12:00.000Z" };
  const html = hero([one], { totalHours: 0.2 });
  assert.match(html, /class="night wide"/);
  assert.match(html, /class="night narrow"/);
  assert.match(html, /class="point baseline" href="#run-000"/);
  assert.match(html, /12 min/);
  assert.match(html, /class="hour"/);
  assert.doesNotMatch(html, /NaN|Infinity|undefined/);
});

test("hero with no accepted runs says nothing beat the baseline", async () => withTemp(async (directory) => {
  const { html } = await rendered(directory, [receipt("run-000", "BASELINE", 0.65), { ...receipt("run-001", "DISCARDED_NO_GAIN", 0.64), deltaFromBest: -0.01 }]);
  assert.match(html, /<h1>Nothing beat the baseline of 0\.6500<\/h1>/);
  assert.match(html, /Same as the baseline/);
  assert.match(html, /0 of 1/);
  assert.doesNotMatch(html, /class="best-label"|id="learned"|NaN/);
}));

test("a crash is drawn and reported with the real stop and resume times", async () => withTemp(async (directory) => {
  const stopped = new Date(2026, 11, 21, 3, 12);
  const resumed = new Date(2026, 11, 21, 3, 13);
  const entry = { ...receipt("run-001", "READY_FOR_REVIEW", 0.7), startedAt: new Date(2026, 11, 21, 3, 0).toISOString(), finishedAt: new Date(2026, 11, 21, 3, 30).toISOString() };
  const { html, markdown } = await rendered(directory, [entry], [{ ts: stopped.toISOString(), runId: "run-001", event: "workflow_step" }, { ts: resumed.toISOString(), runId: "system", event: "lock_recovered" }]);
  assert.match(html, /Controller stopped 03:12, resumed 03:13/);
  assert.match(html, /1 min with the controller down/);
  assert.match(markdown, /Controller stopped 03:12, resumed 03:13/);
}));

function idea(runId: string, outcome: RunReceipt["outcome"], basedOnRuns: string[] | undefined, hour: number, title = runId): RunReceipt {
  const entry = receipt(runId, outcome, 0.7);
  const hypothesis = entry.hypothesis ? { ...entry.hypothesis, title, basedOnRuns } : null;
  return { ...entry, hypothesis, startedAt: `2026-12-21T0${hour}:00:00.000Z` };
}

test("the learning chain nests each idea under its recorded source only", () => {
  const html = learningSection([idea("run-001", "READY_FOR_REVIEW", undefined, 1), idea("run-002", "DISCARDED_NO_GAIN", ["run-001"], 2), idea("run-003", "BLOCKED_RUNNER", ["run-002", "run-001"], 3), idea("run-004", "DISCARDED_NO_GAIN", ["run-009"], 4)]);
  assert.match(html, /href="#run-001">run-001<[\s\S]*<ul><li>[\s\S]*href="#run-002"[\s\S]*<ul><li>[\s\S]*href="#run-003"/);
  assert.match(html, /Also drew on <span class="run-id">run-001<\/span>\./);
  assert.match(html, /no recorded link[\s\S]*href="#run-004"[\s\S]*Drew on <span class="run-id">run-009<\/span>\./);
  assert.match(html, /<a class="run-id" href="#run-002">run-002<\/a>/);
  assert.equal(learningSection([receipt("run-000", "BASELINE", 0.65), idea("run-001", "READY_FOR_REVIEW", ["run-000"], 1)]), "");
});

test("new sections escape hostile text", async () => withTemp(async (directory) => {
  const hostile = "\"><script>alert(1)</script>";
  const first = idea("run-001", "BLOCKED_RUNNER", undefined, 1, hostile);
  const second = idea("run-002", "BLOCKED_GATE", ["run-001"], 2, hostile);
  if (second.hypothesis) second.hypothesis = { ...second.hypothesis, rationale: hostile, plannedChange: hostile };
  const { html, markdown } = await rendered(directory, [
    { ...first, honestNote: hostile },
    { ...second, sonarGate: { status: "ERROR", commitSha: "sha", checkedAt: second.startedAt, failedConditions: [hostile] } },
  ]);
  assert.equal(html.match(/<script/g)?.length, 1);
  assert.match(html, /id="learned"/);
  assert.match(html, /&lt;script&gt;/);
  assert.doesNotMatch(markdown, /<script/);
}));

test("what improved the model shows the score and folds up, not the planned change", () => {
  const base = receipt("run-000", "BASELINE", 0.65);
  const better = receipt("run-001", "READY_FOR_REVIEW", 0.618);
  if (better.metrics) better.metrics.foldScores = [0.7, 0.7, 0.7, 0.7, 0.6];
  if (base.metrics) base.metrics.foldScores = [0.65, 0.65, 0.65, 0.65, 0.65];
  const html = gainWaterfall([better], 0.6, [base, better]);
  assert.match(html, /<h3>Regularize<\/h3><p>0\.6180 after this change, 4 of 5 folds up<\/p>/);
  assert.doesNotMatch(html, /Increase alpha/);
  assert.match(gainWaterfall([better], 0.6, [better]), /<p>0\.6180 after this change<\/p>/);
});

test("a zero change is explained differently from a tiny gain", () => {
  const noGain = receipt("run-001", "DISCARDED_NO_GAIN", 0.65);
  assert.equal(explainRun({ ...noGain, deltaFromBest: 0 }), "Scored exactly the same as the best run at the time, so the change probably had no effect.");
  assert.equal(explainRun({ ...noGain, deltaFromBest: 0.00001 }), "Gained only 0.0000.");
});

test("when nothing failed the report says how that was checked", async () => withTemp(async (directory) => {
  const { html, markdown } = await rendered(directory, [receipt("run-000", "BASELINE", 0.65), receipt("run-001", "READY_FOR_REVIEW", 0.7)]);
  for (const text of [html, markdown]) {
    assert.match(text, /0 failures recorded — verify logs for completeness\./);
    assert.match(text, /Checked 2 receipts for blocked and no-gain results/);
  }
}));
