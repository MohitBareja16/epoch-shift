import { readdir, readFile, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { RunReceipt } from "../types.ts";
import type { MorningBrief } from "../crew/morning-editor.ts";
import { cvProgressionChart, shiftTimelineChart, trainValidationGapChart, type TimelineEntry } from "./charts.ts";

interface EventRecord {
  ts?: string;
  shiftId?: string;
  runId?: string;
  role?: string;
  event?: string;
  step?: string;
  detail?: Record<string, unknown>;
}

interface ReceiptRow {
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
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" })[character] ?? character);
}

function formatNumber(value: number | null, digits = 4): string {
  return value === null || !Number.isFinite(value) ? "—" : value.toFixed(digits);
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
  const best = receipts.filter((receipt) => receipt.metrics && Number.isFinite(receipt.metrics.cvScore)).sort((a, b) => (b.metrics?.cvScore ?? 0) - (a.metrics?.cvScore ?? 0))[0];
  const baseline = receipts.find((receipt) => receipt.outcome === "BASELINE");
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
    baselineScore: baseline?.metrics?.cvScore ?? (receipts[0]?.baselineScore ?? null),
    bestScore: best?.metrics?.cvScore ?? null,
    bestDelta: best?.deltaFromBest ?? null,
    ready, discarded, blocked, gatePassed, gateBlocked,
    recoveries: events.filter((event) => event.event === "lock_recovered").length,
    events: events.length,
    splitHashes: [...new Set(receipts.map((receipt) => receipt.metrics?.splitHash).filter((hash): hash is string => typeof hash === "string"))],
    duplicateTirionRunIds: [...duplicateRunIds],
  };
}

function rowHtml(row: ReceiptRow): string {
  if (!row.receipt) return `<tr class="warning"><td colspan="10">${escapeHtml(row.file)} — MISSING/CORRUPT RECEIPT</td></tr>`;
  const receipt = row.receipt;
  const hypothesis = receipt.hypothesis?.title ?? (receipt.outcome === "BASELINE" ? "Baseline" : "—");
  const score = receipt.metrics?.cvScore ?? null;
  const pr = receipt.draftPrUrl ? `<a href="${escapeHtml(receipt.draftPrUrl)}">PR</a>` : "—";
  const receiptLink = `receipts/${encodeURIComponent(row.file)}`;
  return `<tr><td>${escapeHtml(receipt.runId)}</td><td>${escapeHtml(hypothesis)}</td><td>${escapeHtml(receipt.runnerHandle?.runner ?? "—")}</td><td>${formatNumber(score)}</td><td>${formatNumber(receipt.deltaFromBest)}</td><td>${formatNumber(receipt.overfitGap)}</td><td>${receipt.durationSeconds.toFixed(1)}s</td><td>${escapeHtml(receipt.sonarGate?.status ?? "—")}</td><td class="${receipt.outcome === "READY_FOR_REVIEW" ? "ready" : receipt.outcome.startsWith("BLOCKED_") ? "blocked" : "other"}">${escapeHtml(receipt.outcome)}</td><td><a href="${receiptLink}">Receipt</a> · ${pr}</td></tr>`;
}

function failureLines(receipts: RunReceipt[]): string[] {
  return receipts.filter((receipt) => receipt.outcome !== "READY_FOR_REVIEW" && receipt.outcome !== "BASELINE").map((receipt) => `${receipt.runId} — ${receipt.outcome}: ${receipt.honestNote}`);
}

function buildHtml(shiftId: string, rows: ReceiptRow[], receipts: RunReceipt[], events: EventRecord[], stats: ReportStats, brief: MorningBrief): string {
  const leaderboard = [...rows].sort((a, b) => {
    if (!a.receipt) return 1;
    if (!b.receipt) return -1;
    const readyDiff = Number(b.receipt.outcome === "READY_FOR_REVIEW") - Number(a.receipt.outcome === "READY_FOR_REVIEW");
    return readyDiff || (b.receipt.metrics?.cvScore ?? -Infinity) - (a.receipt.metrics?.cvScore ?? -Infinity);
  });
  const eventTimeline = events.filter((event) => typeof event.ts === "string").map((event) => ({ event, time: Date.parse(event.ts ?? "") })).filter((entry) => Number.isFinite(entry.time)).sort((a, b) => a.time - b.time);
  const timeline: TimelineEntry[] = eventTimeline.slice(0, -1).map((entry, index) => {
    const next = eventTimeline[index + 1];
    const gap = next ? next.time - entry.time : 0;
    if (gap > 60_000) return { label: "sleep/resume gap", startedAt: new Date(entry.time).toISOString(), finishedAt: new Date(next.time).toISOString(), outcome: "BLOCKED_RUNNER" };
    return { label: `${entry.event.runId ?? "system"}:${entry.event.step ?? entry.event.event ?? "event"}`, startedAt: new Date(entry.time).toISOString(), finishedAt: new Date(next?.time ?? entry.time + 1).toISOString(), outcome: entry.event.event?.includes("blocked") ? "BLOCKED_RUNNER" : "READY_FOR_REVIEW" };
  });
  if (timeline.length === 0) timeline.push(...receipts.map((receipt) => ({ label: receipt.runId, startedAt: receipt.startedAt, finishedAt: receipt.finishedAt, outcome: receipt.outcome })));
  const failures = failureLines(receipts);
  const needsYou = [
    ...receipts.filter((receipt) => receipt.outcome === "READY_FOR_REVIEW" && receipt.draftPrUrl).slice(0, 1).map((receipt) => `Review draft PR ${receipt.draftPrUrl} (${receipt.runId}, CV ${formatNumber(receipt.metrics?.cvScore ?? null)}).`),
    ...receipts.filter((receipt) => receipt.outcome.startsWith("BLOCKED_")).slice(0, 1).map((receipt) => `Inspect ${receipt.runId}: ${receipt.honestNote}`),
    ...brief.nextNightQueue.slice(0, 1),
  ].slice(0, 3);
  const firstDate = stats.startedAt ? escapeHtml(stats.startedAt) : "—";
  const lastDate = stats.finishedAt ? escapeHtml(stats.finishedAt) : "—";
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>EpochShift ${escapeHtml(shiftId)} report</title><style>
:root{color-scheme:dark;background:#0b1018;color:#e9eef7;font:15px/1.5 system-ui,sans-serif}body{max-width:1200px;margin:auto;padding:28px}h1,h2{color:#f5f7fb}a{color:#8fc9ff}.kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(190px,1fr));gap:12px}.card,section{background:#151b27;border:1px solid #273143;border-radius:12px;padding:16px;margin:14px 0}.value{font-size:1.35rem;font-weight:700}.needs{border-left:4px solid #ffcc66}.charts{display:grid;grid-template-columns:1fr;gap:12px}svg{width:100%;height:auto}table{width:100%;border-collapse:collapse;font-size:.88rem}th,td{text-align:left;padding:9px;border-bottom:1px solid #303a4b}.ready{color:#35d07f}.blocked,.warning{color:#ff8585}.other{color:#a8b1c2}.narrative{white-space:pre-wrap}@media(min-width:900px){.charts{grid-template-columns:1fr 1fr}.charts svg:last-child{grid-column:1/-1}}</style></head><body>
<header><h1>Good morning — ${escapeHtml(shiftId)}</h1><p>${firstDate} → ${lastDate} · ${stats.totalHours.toFixed(2)} wall-clock hours · ${escapeHtml(stats.runner)}</p></header>
<div class="kpis"><div class="card"><strong>Best CV Score</strong><div class="value">${formatNumber(stats.baselineScore)} → ${formatNumber(stats.bestScore)} (${stats.bestDelta === null ? "—" : `${stats.bestDelta >= 0 ? "+" : ""}${formatNumber(stats.bestDelta)}`})</div></div><div class="card"><strong>Runs Completed</strong><div class="value">${stats.ready} ready / ${stats.discarded} discarded / ${stats.blocked} blocked</div></div><div class="card"><strong>SonarQube Gate</strong><div class="value">${stats.gatePassed} passed / ${stats.gateBlocked} blocked</div></div><div class="card"><strong>Crash Recoveries</strong><div class="value">${stats.recoveries} ${stats.recoveries === 1 ? "recovery" : "recoveries"} · duplicate Tirion runIds: ${stats.duplicateTirionRunIds.length}</div></div></div>
<section class="needs"><h2>Needs You Today</h2>${needsYou.length ? `<ol>${needsYou.map((item) => `<li>${escapeHtml(item)}</li>`).join("")}</ol>` : "<p>No actions queued. Check the receipts before the next run.</p>"}</section>
<section><h2>Morning Brief</h2><p class="narrative">${escapeHtml(brief.narrative)}</p></section>
<section><h2>Deterministic Charts</h2><div class="charts">${cvProgressionChart(receipts, stats.baselineScore)}${trainValidationGapChart(receipts)}${shiftTimelineChart(timeline)}</div></section>
<section><h2>Experiment Leaderboard</h2><div style="overflow-x:auto"><table><thead><tr><th>Run ID</th><th>Model / Hypothesis</th><th>Runner</th><th>CV Score</th><th>Δ vs Best</th><th>Overfit Gap</th><th>Duration</th><th>SonarQube</th><th>Status</th><th>PR / Receipt</th></tr></thead><tbody>${leaderboard.map(rowHtml).join("") || `<tr><td colspan="10">No receipts found.</td></tr>`}</tbody></table></div></section>
<section><h2>What Went Wrong</h2>${failures.length ? `<ul>${failures.map((failure) => `<li>${escapeHtml(failure)}</li>`).join("")}</ul>` : `<p>0 failures recorded — verify logs for completeness.</p>`}</section>
<section><h2>Crash Recovery &amp; Audit Integrity</h2><p>${stats.events} valid events${events.length ? "" : " (no events found)"}. Split hashes: ${stats.splitHashes.length ? stats.splitHashes.map(escapeHtml).join(", ") : "none recorded"}. ${stats.splitHashes.length <= 1 ? "All recorded valid runs share one split hash." : "WARNING: multiple split hashes were recorded."} Lock takeovers: ${stats.recoveries}. Duplicate Tirion calls for runIds: ${stats.duplicateTirionRunIds.length ? stats.duplicateTirionRunIds.map(escapeHtml).join(", ") : "none detected"}.</p></section>
<section><h2>Next Night's Queue</h2><ol>${brief.nextNightQueue.slice(0, 3).map((item) => `<li>${escapeHtml(item)}</li>`).join("") || "<li>No recommendations recorded.</li>"}</ol></section></body></html>`;
}

function buildMarkdown(shiftId: string, rows: ReceiptRow[], receipts: RunReceipt[], stats: ReportStats, brief: MorningBrief): string {
  const failures = failureLines(receipts);
  const orderedRows = [...rows].sort((a, b) => {
    if (!a.receipt) return 1;
    if (!b.receipt) return -1;
    const readyDiff = Number(b.receipt.outcome === "READY_FOR_REVIEW") - Number(a.receipt.outcome === "READY_FOR_REVIEW");
    return readyDiff || (b.receipt.metrics?.cvScore ?? -Infinity) - (a.receipt.metrics?.cvScore ?? -Infinity);
  });
  const lines = [
    `# Good morning — ${shiftId}`, "", `Window: ${stats.startedAt ?? "—"} → ${stats.finishedAt ?? "—"} (${stats.totalHours.toFixed(2)} hours; ${stats.runner})`, "",
    `- **Best CV:** ${formatNumber(stats.baselineScore)} → ${formatNumber(stats.bestScore)} (${stats.bestDelta === null ? "—" : formatNumber(stats.bestDelta)})`,
    `- **Runs:** ${stats.ready} ready / ${stats.discarded} discarded / ${stats.blocked} blocked`,
    `- **SonarQube:** ${stats.gatePassed} passed / ${stats.gateBlocked} blocked`, `- **Crash recoveries:** ${stats.recoveries}`, "",
    "## Needs You Today", ...(brief.nextNightQueue.slice(0, 3).map((item) => `- ${item}`)), "",
    "## Morning Brief", brief.narrative, "", "## Experiment Leaderboard", "| Run | Hypothesis | CV | Δ | Gap | Status | Receipt / PR |", "|---|---|---:|---:|---:|---|---|",
  ];
  for (const row of orderedRows) {
    if (!row.receipt) lines.push(`| ${row.file} | MISSING/CORRUPT RECEIPT | — | — | — | WARNING | — |`);
    else lines.push(`| ${row.receipt.runId} | ${row.receipt.hypothesis?.title ?? "Baseline"} | ${formatNumber(row.receipt.metrics?.cvScore ?? null)} | ${formatNumber(row.receipt.deltaFromBest)} | ${formatNumber(row.receipt.overfitGap)} | ${row.receipt.outcome} | [receipt](receipts/${row.file})${row.receipt.draftPrUrl ? ` · [PR](${row.receipt.draftPrUrl})` : ""} |`);
  }
  lines.push("", "## What Went Wrong", ...(failures.length ? failures.map((failure) => `- ${failure}`) : ["0 failures recorded — verify logs for completeness."]), "", "## Crash Recovery & Audit Integrity", `Events: ${stats.events}; lock takeovers: ${stats.recoveries}; split hashes: ${stats.splitHashes.join(", ") || "none"}; duplicate Tirion runIds: ${stats.duplicateTirionRunIds.join(", ") || "none"}.`, "", "## Next Night's Queue", ...brief.nextNightQueue.slice(0, 3).map((item) => `- ${item}`));
  return `${lines.join("\n")}\n`;
}

export async function summarizeReport(shiftId: string, runsDir = "runs"): Promise<ReportStats> {
  const shiftDir = join(runsDir, shiftId);
  const rows = await readReceiptRows(join(shiftDir, "receipts"));
  const receipts = rows.flatMap((row) => row.receipt ? [row.receipt] : []);
  const { events } = await readEvents(join(shiftDir, "events.jsonl"));
  return toStats(shiftId, receipts, events);
}

export async function renderReport(options: RenderReportOptions): Promise<{ htmlPath: string; markdownPath: string; stats: ReportStats; warnings: string[] }> {
  const runsDir = options.runsDir ?? "runs";
  const shiftDir = join(runsDir, options.shiftId);
  const rows = await readReceiptRows(join(shiftDir, "receipts"));
  const receipts = rows.flatMap((row) => row.receipt ? [row.receipt] : []);
  const eventResult = await readEvents(join(shiftDir, "events.jsonl"));
  const stats = toStats(options.shiftId, receipts, eventResult.events);
  const brief = options.brief ?? { narrative: "Review verified outcomes and investigate every blocked run before starting another shift.", nextNightQueue: ["Inspect any blocked evidence", "Select one bounded, untested hypothesis"] };
  const htmlPath = join(shiftDir, "report.html");
  const markdownPath = join(shiftDir, "report.md");
  await mkdir(shiftDir, { recursive: true });
  await writeFile(htmlPath, buildHtml(options.shiftId, rows, receipts, eventResult.events, stats, brief), { encoding: "utf8" });
  await writeFile(markdownPath, buildMarkdown(options.shiftId, rows, receipts, stats, brief), { encoding: "utf8" });
  const warnings = rows.filter((row) => row.warning).map((row) => `${row.file}: ${row.warning}`);
  if (eventResult.corruptLines > 0) warnings.push(`${eventResult.corruptLines} corrupt event lines`);
  return { htmlPath, markdownPath, stats, warnings };
}
