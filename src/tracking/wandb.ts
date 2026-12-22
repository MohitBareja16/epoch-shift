import { execFile } from "node:child_process";
import { resolve } from "node:path";
import { bestLineage, foldsHigher, outcomeLabel, resultKind, runTitle } from "../report/describe.ts";
import type { Diagnostics } from "../report/diagnostics.ts";
import type { EpochShiftConfig, RunReceipt } from "../types.ts";

export type WandbConfig = NonNullable<EpochShiftConfig["wandb"]>;

export interface TrackedChart {
  key: string;
  title: string;
  kind: "line" | "lines" | "bar";
  x: { name: string; values: Array<number | string> };
  series: Array<{ name: string; values: number[] }>;
}

export interface TrackedRun {
  id: string;
  name: string;
  group: string;
  jobType: string;
  tags: string[];
  notes: string;
  config: Record<string, unknown>;
  summary: Record<string, number | string | boolean>;
  axis: string;
  history: Array<Record<string, number>>;
  charts: TrackedChart[];
}

export interface TrackingPayload { project: string; entity: string | null; runs: TrackedRun[] }
export type TrackingExecutor = (payload: TrackingPayload) => Promise<string>;

const TIMEOUT_MS = 180_000;

function charts(curves: Diagnostics): TrackedChart[] {
  const line = (key: string, title: string, x: string, xs: number[], y: string, ys: number[]): TrackedChart => ({ key, title, kind: "line", x: { name: x, values: xs }, series: [{ name: y, values: ys }] });
  return [
    line("roc_curve", "ROC curve", "False positive rate", curves.roc.x, "True positive rate", curves.roc.y),
    line("precision_recall_curve", "Precision-recall curve", "Recall", curves.pr.x, "Precision", curves.pr.y),
    ...(curves.calibration ? [line("calibration_curve", "Calibration", "Predicted risk", curves.calibration.predicted, "Observed rate", curves.calibration.observed)] : []),
    { key: "survival_by_risk", title: "Survival by predicted risk", kind: "lines", x: { name: "Days", values: curves.survival.days }, series: curves.survival.groups.map((group) => ({ name: group.label, values: group.survival })) },
    ...(curves.importance?.length ? [{ key: "feature_importance", title: "Feature importance", kind: "bar" as const, x: { name: "Feature", values: curves.importance.map((feature) => feature.name) }, series: [{ name: "ROC AUC lost when shuffled", values: curves.importance.map((feature) => feature.drop) }] }] : []),
  ];
}

/** One W&B run per experiment. Only aggregates leave the machine: no patient rows, source code, or predictions. */
export function trackedExperiment(receipt: RunReceipt, receipts: RunReceipt[], curves: Diagnostics | null): TrackedRun {
  const folds = foldsHigher(receipt, receipts);
  const metrics = receipt.metrics;
  const curve = curves?.learningCurve;
  const summary: TrackedRun["summary"] = { outcome: outcomeLabel(receipt.outcome), accepted: resultKind(receipt.outcome) === "accepted" };
  if (metrics) {
    Object.assign(summary, { cv_score: metrics.cvScore, train_score: metrics.trainScore, overfit_gap: metrics.trainScore - metrics.cvScore });
    metrics.foldScores.forEach((score, index) => { summary[`fold_${index + 1}`] = score; });
  }
  if (receipt.deltaFromBest !== null) summary.change_from_best = receipt.deltaFromBest;
  if (folds) summary.folds_higher = folds.higher;
  if (receipt.sonarGate) summary.sonarqube = receipt.sonarGate.status;
  if (receipt.draftPrUrl) summary.draft_pr = receipt.draftPrUrl;
  if (curves) {
    Object.assign(summary, { roc_auc: curves.roc.auc, average_precision: curves.pr.ap });
    if (curves.calibration) summary.brier = curves.calibration.brier;
    if (curves.cvInterval) Object.assign(summary, { cv_low_95: curves.cvInterval[0], cv_high_95: curves.cvInterval[1] });
  }
  return {
    id: `${receipt.shiftId}-${receipt.runId}`, name: `${receipt.runId}: ${runTitle(receipt)}`.slice(0, 120), group: receipt.shiftId,
    jobType: receipt.outcome === "BASELINE" ? "baseline" : "experiment", tags: [resultKind(receipt.outcome), ...(receipt.hypothesis ? [receipt.hypothesis.category] : [])],
    notes: receipt.hypothesis?.rationale ?? "Frozen starting model.",
    config: {
      shift: receipt.shiftId, run: receipt.runId, built_on: receipt.baseRunId ?? null, learned_from: receipt.hypothesis?.basedOnRuns ?? [], category: receipt.hypothesis?.category ?? "baseline",
      planned_change: receipt.hypothesis?.plannedChange ?? "none", attempt: receipt.attempt + 1, commit: receipt.commitSha, runner: receipt.runnerHandle?.runner ?? null,
      seed: metrics?.seed ?? null, split: metrics?.splitHash ?? null, model: metrics?.modelFamily ?? null, features: metrics?.featureCount ?? null,
    },
    summary, axis: "iteration",
    history: curve ? curve.iterations.map((iteration, index) => ({ iteration, "loss/train": curve.train[index] ?? 0, "loss/validation": curve.validation[index] ?? 0 })) : [],
    charts: curves ? charts(curves) : [],
  };
}

/** One extra W&B run for the whole night, so score progress is a single line chart. */
export function trackedShift(shiftId: string, receipts: RunReceipt[]): TrackedRun {
  const ordered = [...receipts].sort((a, b) => a.startedAt.localeCompare(b.startedAt));
  let best: number | null = null;
  const history = ordered.map((receipt, experiment) => {
    const score = receipt.metrics?.cvScore;
    if (score !== undefined && ["baseline", "accepted"].includes(resultKind(receipt.outcome))) best = score;
    return { experiment, ...(best === null ? {} : { best_cv_score: best }), ...(score === undefined || !receipt.metrics ? {} : { cv_score: score, train_score: receipt.metrics.trainScore }) };
  });
  const count = (kind: string): number => ordered.filter((receipt) => resultKind(receipt.outcome) === kind).length;
  const summary: TrackedRun["summary"] = { accepted: count("accepted"), no_gain: count("no-gain"), blocked: count("blocked") };
  if (best !== null) summary.best_cv_score = best;
  return {
    id: `${shiftId}-overview`, name: `Overview: ${shiftId}`, group: shiftId, jobType: "overview", tags: ["overview"], notes: "Progress of the whole shift.",
    config: { shift: shiftId, best_run: bestLineage(receipts).at(-1)?.runId ?? "run-000" },
    summary,
    axis: "experiment", history, charts: [],
  };
}

function runPython(pythonBin: string): TrackingExecutor {
  const script = resolve(import.meta.dirname, "wandb_log.py");
  return (payload) => new Promise((done, reject) => {
    const child = execFile(pythonBin, [script], { shell: false, encoding: "utf8", timeout: TIMEOUT_MS, maxBuffer: 8 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (error) reject(new Error(stderr.trim().split("\n").slice(-3).join(" ") || error.message));
      else done(stdout);
    });
    child.stdin?.on("error", () => { /* The exit code reports the real problem. */ });
    child.stdin?.end(JSON.stringify(payload));
  });
}

export class WandbTracker {
  private readonly config: WandbConfig;
  private readonly execute: TrackingExecutor;

  constructor(config: WandbConfig, pythonBin = "python3", execute: TrackingExecutor = runPython(pythonBin)) {
    this.config = config;
    this.execute = execute;
  }

  /** Upload runs and return their W&B links by tracked run id. */
  async log(runs: TrackedRun[]): Promise<Record<string, string>> {
    const output = await this.execute({ project: this.config.project, entity: this.config.entity ?? null, runs });
    const links: unknown = JSON.parse(output.trim().split("\n").at(-1) ?? "{}");
    if (typeof links !== "object" || links === null || Array.isArray(links)) throw new Error("W&B logger returned no links");
    return Object.fromEntries(Object.entries(links).filter((entry): entry is [string, string] => typeof entry[1] === "string" && entry[1].startsWith("https://")));
  }
}
