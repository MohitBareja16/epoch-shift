import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { RunReceipt } from "../types.ts";

export interface Curve { x: number[]; y: number[] }

export interface Diagnostics {
  runId: string;
  patients: number;
  events: number;
  cvInterval: [number, number] | null;
  roc: Curve & { auc: number };
  pr: Curve & { ap: number; prevalence: number };
  calibration: { predicted: number[]; observed: number[]; brier: number } | null;
  distribution: { edges: number[]; noEvent: number[]; event: number[] };
  survival: { days: number[]; groups: Array<{ label: string; patients: number; survival: number[] }> };
  confusion: { truePositive: number; falsePositive: number; falseNegative: number; trueNegative: number };
  learningCurve: { iterations: number[]; train: number[]; validation: number[] } | null;
  importance: Array<{ name: string; drop: number }> | null;
}

type Json = Record<string, unknown>;
const SCORE_TOLERANCE = 1e-9;
const MAX_POINTS = 200;
/** A lowest validation loss this close to the end is not clear evidence of overtraining. */
export const NEAR_END = 0.9;

function object(value: unknown): Json {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error("expected an object");
  return value as Json;
}

function number(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) throw new Error("expected a finite number");
  return value;
}

function numbers(value: unknown, length?: number): number[] {
  if (!Array.isArray(value) || value.length < 2 || value.length > MAX_POINTS || (length !== undefined && value.length !== length)) throw new Error("expected a list of numbers");
  return value.map(number);
}

function curve(value: Json): Curve {
  const x = numbers(value.x);
  return { x, y: numbers(value.y, x.length) };
}

/** The trainer writes these itself, so a bad section is dropped without losing the frozen curves. */
function optional<T>(read: () => T): T | null {
  try { return read(); } catch { return null; }
}

export function parseDiagnostics(value: unknown): Diagnostics {
  const data = object(value);
  if (data.schemaVersion !== 1 || typeof data.runId !== "string") throw new Error("unknown diagnostics version");
  const roc = object(data.roc);
  const pr = object(data.pr);
  const spread = object(data.distribution);
  const edges = numbers(spread.edges);
  const survival = object(data.survival);
  const days = numbers(survival.days);
  const counts = object(data.confusion);
  return {
    runId: data.runId, patients: number(data.patients), events: number(data.events),
    cvInterval: optional(() => numbers(data.cvInterval, 2) as [number, number]),
    roc: { ...curve(roc), auc: number(roc.auc) },
    pr: { ...curve(pr), ap: number(pr.ap), prevalence: number(pr.prevalence) },
    calibration: optional(() => { const entry = object(data.calibration); const predicted = numbers(entry.predicted); return { predicted, observed: numbers(entry.observed, predicted.length), brier: number(entry.brier) }; }),
    distribution: { edges, noEvent: numbers(spread.noEvent, edges.length - 1), event: numbers(spread.event, edges.length - 1) },
    survival: { days, groups: (Array.isArray(survival.groups) ? survival.groups : []).slice(0, 3).map((entry) => { const group = object(entry); return { label: String(group.label), patients: number(group.patients), survival: numbers(group.survival, days.length) }; }) },
    confusion: { truePositive: number(counts.truePositive), falsePositive: number(counts.falsePositive), falseNegative: number(counts.falseNegative), trueNegative: number(counts.trueNegative) },
    learningCurve: optional(() => { const entry = object(object(data.training).learningCurve); const iterations = numbers(entry.iterations); return { iterations, train: numbers(entry.train, iterations.length), validation: numbers(entry.validation, iterations.length) }; }),
    importance: optional(() => {
      const features = object(object(data.training).importance).features;
      if (!Array.isArray(features) || features.length === 0) throw new Error("no features");
      return features.slice(0, 12).map((entry) => { const feature = object(entry); return { name: String(feature.name).slice(0, 60), drop: number(feature.drop) }; }).filter((feature) => feature.drop > 0);
    }),
  };
}

/** Load curves for one run, or null when they are missing, malformed, or belong to a different score. */
export async function loadDiagnostics(shiftDir: string, receipt: RunReceipt | undefined): Promise<Diagnostics | null> {
  if (!receipt?.metrics || !/^[A-Za-z0-9._-]+$/.test(receipt.runId)) return null;
  try {
    const parsed: unknown = JSON.parse(await readFile(join(shiftDir, "artifacts", receipt.runId, "diagnostics.json"), "utf8"));
    const record = object(parsed);
    if (record.runId !== receipt.runId || record.splitHash !== receipt.metrics.splitHash || Math.abs(number(record.cvScore) - receipt.metrics.cvScore) > SCORE_TOLERANCE) return null;
    return parseDiagnostics(parsed);
  } catch { return null; }
}
