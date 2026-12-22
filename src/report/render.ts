import { readdir, readFile, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { RunReceipt } from "../types.ts";
import type { MorningBrief } from "../crew/morning-editor.ts";
import type { TimelineEntry } from "./charts.ts";
import { bestLineage, explainRun, foldsHigher, formatChange, formatScore, headline, morningActions, outcomeLabel, plural, resultKind, runTitle, tally } from "./describe.ts";
import { loadDiagnostics } from "./diagnostics.ts";
import { readTrackingLinks } from "../tracking/shift-tracking.ts";
import { buildHtml } from "./view.ts";

interface EventRecord {
  ts?: string;
  shiftId?: string;
  runId?: string;
  role?: string;
  event?: string;
  step?: string;
  detail?: Record<string, unknown>;
}

export interface ReceiptRow {
  receipt: RunReceipt | null;
  warning: string | null;
  file: string;
}

export interface ReportStats {
  shiftId: string;
  startedAt: string | null;
  finishedAt: string | null;
  totalHours: number;
  runner: string;
  baselineScore: number | null;
  bestScore: number | null;
  bestDelta: number | null;
  ready: number;
  discarded: number;
  blocked: number;
  gatePassed: number;
  gateBlocked: number;
  recoveries: number;
  events: number;
  splitHashes: string[];
  duplicateTirionRunIds: string[];
}

export interface RenderReportOptions {
  shiftId: string;
  runsDir?: string;
  brief?: MorningBrief;
  /** Mark the page as invented preview data. */
  demo?: boolean;
}

function isReceipt(value: unknown): value is RunReceipt {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  return record.schemaVersion === 1 && typeof record.runId === "string" && typeof record.outcome === "string" && typeof record.shiftId === "string";
}

async function readReceiptRows(directory: string): Promise<ReceiptRow[]> {
  let files: string[];
  try { files = (await readdir(directory)).filter((file) => file.endsWith(".json")).sort((a, b) => a.localeCompare(b)); }
  catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return [];
    throw error;
  }
  const rows: ReceiptRow[] = [];
  for (const file of files) {
    try {
      const parsed: unknown = JSON.parse(await readFile(join(directory, file), "utf8"));
      rows.push(isReceipt(parsed) ? { receipt: parsed, warning: null, file } : { receipt: null, warning: "MISSING/CORRUPT RECEIPT", file });
    } catch {
      rows.push({ receipt: null, warning: "MISSING/CORRUPT RECEIPT", file });
    }
  }
  return rows;
}

async function readEvents(path: string): Promise<{ events: EventRecord[]; corruptLines: number }> {
  let content: string;
  try { content = await readFile(path, "utf8"); }
  catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return { events: [], corruptLines: 0 };
    throw error;
  }
  const events: EventRecord[] = [];
  let corruptLines = 0;
  for (const line of content.split("\n").filter((entry) => entry.trim() !== "")) {
    try {
      const event: unknown = JSON.parse(line);
      if (typeof event === "object" && event !== null && !Array.isArray(event)) events.push(event as EventRecord);
      else corruptLines += 1;
    } catch { corruptLines += 1; }
  }
  return { events, corruptLines };
}

function toStats(shiftId: string, receipts: RunReceipt[], events: EventRecord[]): ReportStats {
  const sorted = [...receipts].sort((a, b) => a.startedAt.localeCompare(b.startedAt));
  const start = sorted[0]?.startedAt ?? events.find((event) => event.ts)?.ts ?? null;
  const finish = sorted[sorted.length - 1]?.finishedAt ?? events[events.length - 1]?.ts ?? null;
  const startMs = start ? Date.parse(start) : Number.NaN;
  const finishMs = finish ? Date.parse(finish) : Number.NaN;
  const baseline = receipts.find((receipt) => receipt.outcome === "BASELINE");
  // Each accepted run beat the previous best, so the latest accepted run is the best one.
  const best = sorted.filter((receipt) => receipt.outcome === "READY_FOR_REVIEW").at(-1) ?? baseline;
  const baselineScore = baseline?.metrics?.cvScore ?? receipts[0]?.baselineScore ?? null;
  const bestScore = best?.metrics?.cvScore ?? null;
  const ready = receipts.filter((receipt) => receipt.outcome === "READY_FOR_REVIEW").length;
  const discarded = receipts.filter((receipt) => receipt.outcome === "DISCARDED_NO_GAIN").length;
  const blocked = receipts.filter((receipt) => receipt.outcome.startsWith("BLOCKED_")).length;
  const gatePassed = receipts.filter((receipt) => receipt.sonarGate?.status === "OK").length;
  const gateBlocked = receipts.filter((receipt) => receipt.sonarGate && !["OK", "SKIPPED"].includes(receipt.sonarGate.status)).length;
  const starts = new Map<string, number>();
  const duplicateRunIds = new Set<string>();
  for (const event of events) {
    if (event.event !== "tirion_started" || !event.runId) continue;
    // A bounded revision has its own attempt number; only a repeat of the same attempt is a duplicate.
    const key = `${event.runId}#${String(event.detail?.attempt ?? 0)}`;
    const count = (starts.get(key) ?? 0) + 1;
    starts.set(key, count);
    if (count > 1) duplicateRunIds.add(event.runId);
  }
  return {
    shiftId, startedAt: start, finishedAt: finish,
    totalHours: Number.isFinite(startMs) && Number.isFinite(finishMs) ? Math.max(0, (finishMs - startMs) / 3_600_000) : 0,
    runner: receipts.find((receipt) => receipt.runnerHandle)?.runnerHandle?.runner === "kaggle" ? "KaggleRunner" : "LocalRunner",
    baselineScore,
    bestScore,
    bestDelta: bestScore === null || baselineScore === null ? null : bestScore - baselineScore,
    ready, discarded, blocked, gatePassed, gateBlocked,
    recoveries: events.filter((event) => event.event === "lock_recovered").length,
    events: events.length,
    splitHashes: [...new Set(receipts.map((receipt) => receipt.metrics?.splitHash).filter((hash): hash is string => typeof hash === "string"))],
    duplicateTirionRunIds: [...duplicateRunIds],
  };
}

function selectionCaveat(receipts: RunReceipt[]): string {
  const scored = receipts.filter((receipt) => receipt.outcome !== "BASELINE" && receipt.metrics).length;
  return scored === 0 ? "" : `${scored === 1 ? "One scored experiment was" : `${scored} scored experiments were`} compared on the same folds, so the best CV score is likely optimistic. Confirm it with another seed before merging.`;
}

/** One bar per run, from its first to its last event, plus a bar for each crash takeover. */
function runTimeline(events: EventRecord[], receipts: RunReceipt[]): TimelineEntry[] {
  const spans = new Map<string, { first: string; last: string }>();
  const takeovers: TimelineEntry[] = [];
  let previous: string | null = null;
  for (const event of events) {
    if (typeof event.ts !== "string" || !Number.isFinite(Date.parse(event.ts))) continue;
    if (event.event === "lock_recovered") takeovers.push({ label: "crash gap", startedAt: previous ?? event.ts, finishedAt: event.ts, outcome: "CRASH_RECOVERED" });
    else if (event.runId && event.runId !== "system") spans.set(event.runId, { first: spans.get(event.runId)?.first ?? event.ts, last: event.ts });
    previous = event.ts;
  }
  const outcomes = new Map<string, string>(receipts.map((receipt) => [receipt.runId, receipt.outcome]));
  const runs = [...spans].map(([runId, span]) => ({ label: runId, startedAt: span.first, finishedAt: span.last, outcome: outcomes.get(runId) ?? "IN_PROGRESS" }));
  if (runs.length === 0) runs.push(...receipts.map((receipt) => ({ label: receipt.runId, startedAt: receipt.startedAt, finishedAt: receipt.finishedAt, outcome: receipt.outcome })));
  return [...runs, ...takeovers].sort((a, b) => a.startedAt.localeCompare(b.startedAt));
}

/** Accepted runs first, then by score; unreadable receipts stay visible at the end. */
function rankRows(rows: ReceiptRow[]): ReceiptRow[] {
  return [...rows].sort((a, b) => {
    if (!a.receipt) return 1;
    if (!b.receipt) return -1;
    const readyDiff = Number(b.receipt.outcome === "READY_FOR_REVIEW") - Number(a.receipt.outcome === "READY_FOR_REVIEW");
    return readyDiff || (b.receipt.metrics?.cvScore ?? -Infinity) - (a.receipt.metrics?.cvScore ?? -Infinity);
  });
}

function markdownCell(text: string): string {
  return text.replaceAll("|", "\\|").replace(/\s+/g, " ");
}

function buildMarkdown(rows: ReceiptRow[], receipts: RunReceipt[], stats: ReportStats, brief: MorningBrief, demo: boolean): string {
  const failures = receipts.filter((receipt) => ["blocked", "no-gain"].includes(resultKind(receipt.outcome)));
  const table = rows.map(({ receipt, file }) => {
    if (!receipt) return `| ${file} | MISSING/CORRUPT RECEIPT | — | — | — | — | — |`;
    const folds = foldsHigher(receipt, receipts);
    const links = `[receipt](receipts/${file})${receipt.draftPrUrl ? ` · [PR](${receipt.draftPrUrl})` : ""}`;
    return `| ${receipt.runId} | ${markdownCell(runTitle(receipt))} | ${outcomeLabel(receipt.outcome)} | ${formatScore(receipt.metrics?.cvScore)} | ${formatChange(receipt.deltaFromBest)} | ${folds ? `${folds.higher}/${folds.total}` : "—"} | ${links} |`;
  });
  return `${[
    ...(demo ? ["> Demo data. These numbers are invented and are not from a real shift.", ""] : []),
    `# ${headline(receipts, stats.baselineScore, stats.bestScore)}`, "",
    `${tally(receipts)} Shift ${stats.shiftId} ran for ${stats.totalHours.toFixed(2)} hours on ${stats.runner}. Crashes recovered: ${stats.recoveries}.`, "",
    "## Needs you today", ...morningActions(receipts, brief).map((action, index) => `${index + 1}. **${action.title}.** ${action.detail}${action.url ? ` [Open draft PR](${action.url})` : ""}`), "",
    "## Morning brief", brief.narrative, "",
    "## Experiment leaderboard", "| Run | What was tried | Result | Score | Change | Folds up | Links |", "|---|---|---|---:|---:|---:|---|", ...table, "", selectionCaveat(receipts), "",
    "## What went wrong", ...(failures.length > 0 ? failures.map((receipt) => `- **${receipt.runId}, ${outcomeLabel(receipt.outcome).toLowerCase()}:** ${explainRun(receipt)}`) : ["0 failures recorded — verify logs for completeness."]), "",
    "## Crash recovery and audit integrity", `Events: ${stats.events}; lock takeovers: ${stats.recoveries}; SonarQube: ${stats.gatePassed} passed, ${stats.gateBlocked} stopped; split hashes: ${stats.splitHashes.join(", ") || "none"}; duplicate Tirion runs: ${stats.duplicateTirionRunIds.join(", ") || "none"}.`, "",
    "## Next night's queue", ...brief.nextNightQueue.slice(0, 3).map((item) => `- ${item}`),
  ].join("\n")}\n`;
}

export async function summarizeReport(shiftId: string, runsDir = "runs"): Promise<ReportStats> {
  const shiftDir = join(runsDir, shiftId);
  const rows = await readReceiptRows(join(shiftDir, "receipts"));
  const receipts = rows.flatMap((row) => row.receipt ? [row.receipt] : []);
  const { events } = await readEvents(join(shiftDir, "events.jsonl"));
  return toStats(shiftId, receipts, events);
}

/** Recorded facts about each run for the Morning Editor, so its brief can name what actually happened. */
export async function summarizeExperiments(shiftId: string, runsDir = "runs"): Promise<Array<Record<string, string>>> {
  const rows = await readReceiptRows(join(runsDir, shiftId, "receipts"));
  return rows.flatMap(({ receipt }) => receipt ? [{ runId: receipt.runId, idea: runTitle(receipt), change: receipt.hypothesis?.plannedChange ?? "none", reasonForTrying: receipt.hypothesis?.rationale ?? "none", result: outcomeLabel(receipt.outcome), why: explainRun(receipt) }] : []);
}

export async function renderReport(options: RenderReportOptions): Promise<{ htmlPath: string; markdownPath: string; stats: ReportStats; warnings: string[] }> {
  const runsDir = options.runsDir ?? "runs";
  const shiftDir = join(runsDir, options.shiftId);
  const rows = await readReceiptRows(join(shiftDir, "receipts"));
  const receipts = rows.flatMap((row) => row.receipt ? [row.receipt] : []);
  const eventResult = await readEvents(join(shiftDir, "events.jsonl"));
  const stats = toStats(options.shiftId, receipts, eventResult.events);
  const brief = options.brief ?? { narrative: "Review verified outcomes and investigate every blocked run before starting another shift.", nextNightQueue: ["Inspect any blocked evidence", "Select one bounded, untested hypothesis"] };
  const ranked = rankRows(rows);
  const baseline = receipts.find((receipt) => receipt.outcome === "BASELINE");
  const diagnostics = { best: await loadDiagnostics(shiftDir, bestLineage(receipts).at(-1) ?? baseline), baseline: await loadDiagnostics(shiftDir, baseline) };
  const htmlPath = join(shiftDir, "report.html");
  const markdownPath = join(shiftDir, "report.md");
  await mkdir(shiftDir, { recursive: true });
  await writeFile(htmlPath, buildHtml({ rows: ranked, receipts, timeline: runTimeline(eventResult.events, receipts), stats, brief, caveat: selectionCaveat(receipts), demo: options.demo ?? false, diagnostics, trackingLinks: await readTrackingLinks(shiftDir) }), { encoding: "utf8" });
  await writeFile(markdownPath, buildMarkdown(ranked, receipts, stats, brief, options.demo ?? false), { encoding: "utf8" });
  const warnings = rows.filter((row) => row.warning).map((row) => `${row.file}: ${row.warning}`);
  if (eventResult.corruptLines > 0) warnings.push(`${eventResult.corruptLines} corrupt event lines`);
  return { htmlPath, markdownPath, stats, warnings };
}
