/** Render the Morning Report from invented data. Output is labelled as a demo and never written to runs/. */
import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { renderReport } from "../src/report/render.ts";
import type { MorningBrief } from "../src/crew/morning-editor.ts";
import type { ExperimentHypothesis, GateResult, RunOutcome, RunReceipt } from "../src/types.ts";

const SHIFT = "demo-night";
/** Fixed, beside the repository, so demo data can never land in runs/. */
const OUTPUT = resolve("..", "demo-report-preview");
const START = new Date(2026, 11, 21, 23, 40).getTime();
const MIN_DELTA = 0.002;
const BASE_FOLDS = [0.6013, 0.5653, 0.6686, 0.5866, 0.6323];
const BASELINE = 0.6054;

interface DemoRun {
  title: string;
  change: string;
  category: ExperimentHypothesis["category"];
  outcome: RunOutcome;
  minutes: number;
  score?: number;
  train?: number;
  folds?: number[];
  attempt?: number;
  note?: string;
  issues?: string[];
  learned?: string[];
  why?: string;
}

const RUNS: DemoRun[] = [
  { title: "Slow the learning rate", why: "Smaller steps often overfit less on a few hundred patients.", change: "Lower learning_rate from 0.08 to 0.05 and leave everything else unchanged.", category: "hyperparameter", outcome: "READY_FOR_REVIEW", minutes: 9, score: 0.6103, train: 0.7392, folds: [0.6033, 0.5671, 0.6592, 0.5997, 0.6404] },
  { title: "Allow larger trees", why: "Larger trees could capture interactions between lab values.", change: "Raise max_leaf_nodes from 7 to 31.", category: "hyperparameter", outcome: "DISCARDED_NO_GAIN", minutes: 5, score: 0.5988, train: 0.8920, folds: [0.5921, 0.5549, 0.6601, 0.5790, 0.6231] },
  { title: "Add the trend in each patient's vital signs", why: "A single visit misses whether a patient is getting better or worse.", change: "Add the minimum, maximum and slope of every VS measurement per patient.", category: "feature_engineering", outcome: "READY_FOR_REVIEW", minutes: 11, score: 0.6287, train: 0.7415, folds: [0.6241, 0.5822, 0.6731, 0.6204, 0.6502] },
  { title: "Rebalance the folds by event time", why: "Folds with different follow-up times may add noise to the score.", change: "Stratify folds on event time as well as progression.", category: "preprocessing", outcome: "BLOCKED_SCOPE", minutes: 6, attempt: 1, note: "Scope check failed: outside=target/prepare_split.py; frozen=target/prepare_split.py" },
  { title: "Switch to a LightGBM ranker", why: "The metric rewards ranking, so train on a ranking objective.", change: "Replace the classifier with a LightGBM ranking objective.", category: "model_family", outcome: "BLOCKED_GATE", minutes: 16, score: 0.6341, train: 0.7702, folds: [0.6302, 0.5868, 0.6790, 0.6231, 0.6577], attempt: 1, issues: ["Failed condition new_reliability_rating: actual 3", "target/train.py:114: exception is caught and ignored, which can hide a failed fold"] },
  { learned: ["run-003"], title: "Count earlier treatments", why: "Vital-sign history helped, so treatment history may help too.", change: "Add the number of prior medications, radiotherapy courses and surgeries.", category: "feature_engineering", outcome: "DISCARDED_NO_GAIN", minutes: 5, score: 0.6295, train: 0.7440, folds: [0.6249, 0.5810, 0.6752, 0.6198, 0.6519] },
  { learned: ["run-002"], title: "Penalise large leaf values", why: "Larger trees memorised the training data, so push the other way.", change: "Set l2_regularization to 1.0 and min_samples_leaf to 40.", category: "regularization", outcome: "READY_FOR_REVIEW", minutes: 10, score: 0.6371, train: 0.7088, folds: [0.6330, 0.5941, 0.6720, 0.6312, 0.6604] },
  { title: "Average five random seeds", why: "Averaging should reduce the variation between folds.", change: "Average the predictions of five seeded copies of the model.", category: "ensembling", outcome: "BLOCKED_RUNNER", minutes: 31, note: "Kaggle polling timeout exceeded" },
  { learned: ["run-003"], title: "Add the change in ECOG score", why: "Trends helped, and ECOG tracks how well a patient is doing.", change: "Add the last ECOG score minus the first for each patient.", category: "feature_engineering", outcome: "READY_FOR_REVIEW", minutes: 10, score: 0.6394, train: 0.7101, folds: [0.6371, 0.5949, 0.6709, 0.6358, 0.6631] },
  { learned: ["run-007"], title: "Drop features that are mostly missing", why: "With stronger regularization, sparse columns may only add noise.", change: "Remove columns with more than 80% missing values.", category: "preprocessing", outcome: "DISCARDED_NO_GAIN", minutes: 5, score: 0.6382, train: 0.7040, folds: [0.6360, 0.5952, 0.6690, 0.6331, 0.6618] },
  { learned: ["run-001"], title: "Slow the learning rate again", why: "The first slowdown helped, so try one more step.", change: "Lower learning_rate from 0.05 to 0.03 and double max_iter.", category: "hyperparameter", outcome: "DISCARDED_NO_GAIN", minutes: 6, score: 0.6406, train: 0.7133, folds: [0.6380, 0.5958, 0.6715, 0.6349, 0.6640] },
];

const BRIEF: MorningBrief = {
  narrative: "Features that describe how a patient changes over time worked best: vital-sign trends and the change in ECOG score were both accepted. Stronger regularization also helped and narrowed the overfitting gap, while larger trees mostly memorised the training data.\n\nThe LightGBM ranker is the one to rescue. It scored well, but its code hid errors and SonarQube stopped it twice. Averaging seeds never finished, so that idea is still untested.",
  nextNightQueue: ["Retry the LightGBM ranker with the hidden exception removed.", "Add trends for the QS1 and QS2 questionnaires, since vital-sign trends helped.", "Average three seeds in place of five so the run finishes in time."],
};

function iso(time: number): string {
  return new Date(time).toISOString();
}

async function main(): Promise<void> {
  const output = OUTPUT;
  const shiftDir = join(output, SHIFT);
  await mkdir(join(shiftDir, "receipts"), { recursive: true });
  const events: Array<Record<string, unknown>> = [];
  const event = (time: number, runId: string, name: string, detail: Record<string, unknown> = {}): void => { events.push({ ts: iso(time), shiftId: SHIFT, runId, role: "system", event: name, step: "RUNNING", detail }); };
  const save = (receipt: RunReceipt): Promise<void> => writeFile(join(shiftDir, "receipts", `${receipt.runId}.json`), `${JSON.stringify(receipt, null, 2)}\n`, "utf8");
  let best = { score: BASELINE, runId: "run-000" };
  let clock = START;
  let pullRequest = 0;
  const all: DemoRun[] = [{ title: "Baseline", change: "", category: "hyperparameter", outcome: "BASELINE", minutes: 3, score: BASELINE, train: 0.7570, folds: BASE_FOLDS }, ...RUNS];
  for (const [index, run] of all.entries()) {
    const runId = `run-${String(index).padStart(3, "0")}`;
    const finish = clock + run.minutes * 60_000;
    const delta = run.score === undefined ? null : run.score - best.score;
    const gated = run.outcome === "READY_FOR_REVIEW" || run.outcome === "BLOCKED_GATE";
    if (gated) pullRequest += 1;
    const gate: GateResult | null = gated ? { status: run.outcome === "BLOCKED_GATE" ? "ERROR" : "OK", commitSha: "demo", failedConditions: run.issues ?? [], checkedAt: iso(finish) } : null;
    const note = run.note ?? (run.outcome === "DISCARDED_NO_GAIN" ? `V6 improvement ${delta} is below minDelta ${MIN_DELTA}` : "Demo receipt.");
    await save({
      schemaVersion: 1, shiftId: SHIFT, runId, attempt: run.attempt ?? 0, outcome: run.outcome,
      hypothesis: index === 0 ? null : { id: `demo-${index}`, title: run.title, category: run.category, rationale: run.why ?? "Demo data: a plausible next step for this invented shift.", expectedDirection: "increase", plannedChange: run.change, targetFiles: ["target/train.py"], fingerprint: `demo-${index}`, basedOnRuns: run.learned },
      branch: `exp/${SHIFT}/${runId}`, commitSha: null, changedFiles: [], runnerHandle: { runner: "kaggle", runId, submittedAt: iso(clock), artifactDir: "" },
      metrics: run.score === undefined || !run.train || !run.folds ? null : { schemaVersion: 1, runId, splitHash: "demo-split-hash", seed: 42, metricName: "harrell_c_index", cvScore: run.score, trainScore: run.train, foldScores: run.folds, durationSeconds: 4, modelFamily: "Demo", featureCount: 327 },
      baselineScore: BASELINE, previousBestScore: best.score, deltaFromBest: delta, overfitGap: run.score === undefined || !run.train ? null : run.train - run.score,
      verifierErrors: run.outcome === "DISCARDED_NO_GAIN" ? [note] : [], sonarGate: gate, draftPrUrl: gated ? `https://example.com/demo-pull-request/${pullRequest}` : null,
      startedAt: iso(clock), finishedAt: iso(finish), durationSeconds: 4, honestNote: note, baseRunId: index === 0 ? undefined : best.runId,
    });
    event(clock, runId, "workflow_step");
    if (index === 7) {
      event(clock + 2 * 60_000, runId, "runner_submitted", { attempt: 0 });
      event(clock + 8 * 60_000, "system", "lock_recovered");
    }
    event(finish, runId, "receipt_written", { outcome: run.outcome });
    if (run.score !== undefined && run.outcome === "READY_FOR_REVIEW") best = { score: run.score, runId };
    clock = finish + 25 * 60_000;
  }
  await writeFile(join(shiftDir, "events.jsonl"), `${events.map((entry) => JSON.stringify(entry)).join("\n")}\n`, "utf8");
  const result = await renderReport({ shiftId: SHIFT, runsDir: output, brief: BRIEF, demo: true });
  console.log(`Wrote demo report: ${result.htmlPath}`);
}

await main();
