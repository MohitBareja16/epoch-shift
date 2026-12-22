import { explainRun, foldsHigher, formatChange, formatScore, outcomeLabel, resultKind, runTitle } from "../report/describe.ts";
import { NEAR_END, type Diagnostics } from "../report/diagnostics.ts";
import type { RunReceipt } from "../types.ts";

export interface RunLesson {
  runId: string;
  builtOn: string | null;
  idea: string;
  change: string;
  result: string;
  measured: string;
  lesson: string;
}

export interface ShiftLessons {
  runs: RunLesson[];
  categories: Record<string, string>;
  currentModel: Record<string, unknown> | null;
}

const MAX_FAILURES = 5;
const MAX_TEXT = 320;
/** Failures an edit can cause. BLOCKED_TIRION is usually an outage, which no edit can prevent. */
const CODE_FAILURES = new Set<string>(["BLOCKED_SCOPE", "BLOCKED_INVALID_METRICS", "BLOCKED_RUNNER", "BLOCKED_GATE"]);

function clip(text: string): string {
  return text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT)}…` : text;
}

function measured(receipt: RunReceipt, receipts: RunReceipt[]): string {
  if (!receipt.metrics) return "No score.";
  const folds = foldsHigher(receipt, receipts);
  const change = resultKind(receipt.outcome) === "baseline" ? "" : `, ${formatChange(receipt.deltaFromBest)} against the best at that time`;
  return `CV ${formatScore(receipt.metrics.cvScore)}${change}${folds ? `, ${folds.higher} of ${folds.total} folds higher` : ""}, overfit gap ${(receipt.metrics.trainScore - receipt.metrics.cvScore).toFixed(3)}.`;
}

/** Turn a finished run into one instruction for the next idea, using recorded facts only. */
export function lessonFrom(receipt: RunReceipt): string {
  const kind = resultKind(receipt.outcome);
  const delta = receipt.deltaFromBest ?? 0;
  if (kind === "baseline") return "Starting point.";
  if (kind === "accepted") return "It worked and is already in currentSource. Build on it.";
  if (kind === "no-gain") return delta < 0 ? "It lowered the score. Do not go further in this direction." : "The gain was too small to keep. Do not repeat it alone.";
  if (delta > 0) return clip(`The idea scored well but was rejected for another reason, so it is worth retrying without that problem: ${explainRun(receipt)}`);
  return clip(`The idea was never fairly tested, so it is still open: ${explainRun(receipt)}`);
}

function readLearningCurve(curves: Diagnostics): Record<string, unknown> | null {
  const curve = curves.learningCurve;
  if (!curve) return null;
  const lowest = curve.validation.indexOf(Math.min(...curve.validation));
  const last = curve.iterations.at(-1) ?? 0;
  const at = curve.iterations[lowest] ?? 0;
  return {
    iterationsTrained: last, validationLossLowestAt: at,
    reading: at >= last * NEAR_END ? "Validation loss was lowest near the last iteration, so the model is not clearly overtrained." : "Validation loss rose after its lowest point, so later iterations overfit.",
  };
}

/** Everything the shift has learned so far, computed from receipts and saved evaluation curves. */
export function buildLessons(receipts: RunReceipt[], bestRunId: string | null, curves: Diagnostics | null): ShiftLessons {
  const ordered = [...receipts].sort((a, b) => a.startedAt.localeCompare(b.startedAt));
  const categories: Record<string, string> = {};
  for (const category of new Set(ordered.flatMap((receipt) => receipt.hypothesis?.category ?? []))) {
    const tried = ordered.filter((receipt) => receipt.hypothesis?.category === category);
    const deltas = tried.flatMap((receipt) => receipt.metrics && receipt.deltaFromBest !== null ? [receipt.deltaFromBest] : []);
    const accepted = tried.filter((receipt) => resultKind(receipt.outcome) === "accepted").length;
    categories[category] = `${tried.length} tried, ${accepted} accepted${deltas.length > 0 ? `, best change ${formatChange(Math.max(...deltas))}` : ", none scored"}`;
  }
  return {
    runs: ordered.map((receipt) => ({
      runId: receipt.runId, builtOn: receipt.baseRunId ?? null, idea: runTitle(receipt),
      change: receipt.hypothesis ? `${receipt.hypothesis.category}: ${receipt.hypothesis.plannedChange}` : "none",
      result: outcomeLabel(receipt.outcome), measured: measured(receipt, receipts), lesson: lessonFrom(receipt),
    })),
    categories,
    currentModel: curves ? {
      runId: bestRunId, rocAuc: curves.roc.auc, cvInterval95: curves.cvInterval, learningCurve: readLearningCurve(curves),
      topFeatures: curves.importance?.slice(0, 8).map((feature) => `${feature.name} (${feature.drop.toFixed(4)} AUC lost when shuffled)`) ?? null,
    } : null,
  };
}

/** Recent code-level failures, so the Engineer does not repeat a mistake made in an earlier run. */
export function pastFailures(receipts: RunReceipt[]): string[] {
  return [...receipts]
    .filter((receipt) => CODE_FAILURES.has(receipt.outcome))
    .sort((a, b) => a.startedAt.localeCompare(b.startedAt))
    .slice(-MAX_FAILURES)
    .map((receipt) => clip(`${receipt.runId}, ${outcomeLabel(receipt.outcome).toLowerCase()}: ${explainRun(receipt)}`));
}

/** One line for Omega memory once the outcome is known. */
export function memoryLine(receipt: RunReceipt, receipts: RunReceipt[]): string {
  return `${receipt.runId} outcome: ${runTitle(receipt)} -> ${outcomeLabel(receipt.outcome)}. ${measured(receipt, receipts)} ${lessonFrom(receipt)}`;
}
