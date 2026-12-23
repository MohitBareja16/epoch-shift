import type { MorningBrief } from "../crew/morning-editor.ts";
import type { RunOutcome, RunReceipt } from "../types.ts";

export type ResultKind = "accepted" | "no-gain" | "blocked" | "baseline";

const LABELS: Record<RunOutcome, string> = {
  BASELINE: "Baseline",
  READY_FOR_REVIEW: "Accepted",
  DISCARDED_NO_GAIN: "No gain",
  BLOCKED_SCOPE: "Edit out of bounds",
  BLOCKED_INVALID_METRICS: "Invalid score",
  BLOCKED_RUNNER: "Training failed",
  BLOCKED_GATE: "Stopped at quality gate",
  BLOCKED_TIRION: "No usable edit",
};

export function outcomeLabel(outcome: string): string {
  return LABELS[outcome as RunOutcome] ?? outcome;
}

export function resultKind(outcome: string): ResultKind {
  if (outcome === "BASELINE") return "baseline";
  if (outcome === "READY_FOR_REVIEW") return "accepted";
  return outcome === "DISCARDED_NO_GAIN" ? "no-gain" : "blocked";
}

export function formatScore(value: number | null | undefined): string {
  return typeof value === "number" && Number.isFinite(value) ? value.toFixed(4) : "—";
}

export function formatChange(value: number | null | undefined): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "—";
  return `${value < 0 ? "−" : "+"}${Math.abs(value).toFixed(4)}`;
}

export function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

export function duration(hours: number): string {
  const minutes = Math.round(hours * 60);
  return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

export function runTitle(receipt: RunReceipt): string {
  return receipt.hypothesis?.title ?? (receipt.outcome === "BASELINE" ? "Starting model" : "No idea was recorded");
}

/** Folds that scored higher than the run this candidate was built on. */
export function foldsHigher(receipt: RunReceipt, receipts: RunReceipt[]): { higher: number; total: number } | null {
  if (receipt.outcome === "BASELINE") return null;
  const base = receipts.find((entry) => entry.runId === (receipt.baseRunId ?? "run-000"))?.metrics?.foldScores;
  const folds = receipt.metrics?.foldScores;
  if (!base || !folds || base.length !== folds.length) return null;
  return { higher: folds.filter((score, index) => score > (base[index] ?? score)).length, total: folds.length };
}

function sentence(text: string): string {
  const trimmed = text.trim();
  return /[.!?…]$/.test(trimmed) ? trimmed : `${trimmed}.`;
}

function explainNoGain(receipt: RunReceipt): string {
  const delta = receipt.deltaFromBest;
  if (delta === null) return receipt.honestNote;
  if (delta === 0) return "Scored exactly the same as the best run at the time, so the change probably had no effect.";
  if (delta < 0) return `Scored ${Math.abs(delta).toFixed(4)} worse than the best run at the time.`;
  const needed = /below minDelta ([\d.e-]+)/.exec(receipt.verifierErrors.join(" ") || receipt.honestNote)?.[1];
  return `Gained only ${delta.toFixed(4)}${needed ? `; it needed at least ${needed}` : ""}.`;
}

/** Say in plain words why a run ended the way it did, using only recorded fields. */
export function explainRun(receipt: RunReceipt): string {
  const kind = resultKind(receipt.outcome);
  if (kind === "baseline") return "The score every experiment has to beat.";
  if (kind === "accepted") return "Beat the best score and passed the SonarQube gate.";
  if (kind === "no-gain") return explainNoGain(receipt);
  const details = receipt.sonarGate?.status === "ERROR" ? (receipt.sonarGate.failedConditions ?? []).filter((item) => item !== "SonarQube quality gate is ERROR") : [];
  if (details.length > 0) return sentence(`SonarQube rejected the code: ${details.join("; ")}`);
  const outside = /outside=([^;]+)/.exec(receipt.honestNote)?.[1];
  if (receipt.outcome === "BLOCKED_SCOPE" && outside) return `The edit touched ${outside.split(",").join(", ")}, which is off limits.`;
  return sentence(receipt.honestNote.replace(/^Unexpected failure after step \w+: /, "").replace(/^V\d /, ""));
}

export function acceptedRuns(receipts: RunReceipt[]): RunReceipt[] {
  return receipts.filter((receipt) => receipt.outcome === "READY_FOR_REVIEW").sort((a, b) => a.startedAt.localeCompare(b.startedAt));
}

/** Accepted runs whose changes are contained in the final best commit, oldest first. */
export function bestLineage(receipts: RunReceipt[]): RunReceipt[] {
  const lineage: RunReceipt[] = [];
  let current = acceptedRuns(receipts).at(-1);
  while (current && !lineage.includes(current)) {
    lineage.unshift(current);
    const baseRunId = current.baseRunId;
    current = receipts.find((receipt) => receipt.runId === baseRunId && receipt.outcome === "READY_FOR_REVIEW");
  }
  return lineage;
}

export interface MorningAction {
  title: string;
  detail: string;
  url: string | null;
  runId: string | null;
}

export function morningActions(receipts: RunReceipt[], brief: MorningBrief): MorningAction[] {
  const actions: MorningAction[] = [];
  const lineage = bestLineage(receipts);
  const best = lineage.at(-1);
  if (best) {
    const folds = foldsHigher(best, receipts);
    actions.push({
      title: `Review the draft PR for ${best.runId}`,
      detail: `It scores ${formatScore(best.metrics?.cvScore)} and contains ${lineage.length === 1 ? "one accepted change" : `all ${lineage.length} accepted changes on its branch`}.${folds ? ` Its last change improved ${folds.higher} of ${folds.total} folds.` : ""} Check another seed before merging.`,
      url: best.draftPrUrl, runId: best.runId,
    });
  }
  const blocked = receipts.filter((receipt) => resultKind(receipt.outcome) === "blocked");
  const rescue = blocked.filter((receipt) => (receipt.deltaFromBest ?? 0) > 0).sort((a, b) => (b.deltaFromBest ?? 0) - (a.deltaFromBest ?? 0))[0] ?? blocked[0];
  if (rescue) {
    actions.push({
      title: `Inspect ${rescue.runId}: ${outcomeLabel(rescue.outcome).toLowerCase()}`,
      detail: `${(rescue.deltaFromBest ?? 0) > 0 ? `It would have gained ${formatChange(rescue.deltaFromBest)}. ` : ""}${explainRun(rescue)}`,
      url: rescue.draftPrUrl, runId: rescue.runId,
    });
  }
  const next = brief.nextNightQueue[0];
  if (next) actions.push({ title: "Choose tonight's first experiment", detail: next, url: null, runId: null });
  return actions.slice(0, 3);
}

export function headline(receipts: RunReceipt[], baselineScore: number | null, bestScore: number | null): string {
  const candidates = receipts.filter((receipt) => receipt.outcome !== "BASELINE").length;
  if (acceptedRuns(receipts).length > 0) return `The model improved from ${formatScore(baselineScore)} to ${formatScore(bestScore)}`;
  if (candidates === 0) return "No experiment finished";
  return `Nothing beat the baseline of ${formatScore(baselineScore)}`;
}

export function tally(receipts: RunReceipt[]): string {
  const count = (kind: ResultKind): number => receipts.filter((receipt) => resultKind(receipt.outcome) === kind).length;
  const total = receipts.length - count("baseline");
  if (total === 0) return "No candidate receipts were recorded.";
  return `${plural(total, "experiment")}: ${count("accepted")} accepted, ${count("no-gain")} without a gain, ${count("blocked")} blocked.`;
}
