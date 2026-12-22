import type { MorningBrief } from "../crew/morning-editor.ts";
import type { RunReceipt } from "../types.ts";
import { cvProgressionChart, foldScoreChart, gainWaterfall, legend, runReason, shiftTimelineChart, statusMark, trainValidationGapChart, type TimelineEntry } from "./charts.ts";
import { bestLineage, foldsHigher, formatChange, formatScore, headline, morningActions, outcomeLabel, plural, resultKind, runTitle, tally } from "./describe.ts";
import type { Diagnostics } from "./diagnostics.ts";
import { diagnosticPanels } from "./panels.ts";
import { escapeHtml } from "./plot.ts";
import type { ReceiptRow, ReportStats } from "./render.ts";
import { SCRIPT, STYLE } from "./style.ts";

export interface ReportView {
  rows: ReceiptRow[];
  receipts: RunReceipt[];
  timeline: TimelineEntry[];
  stats: ReportStats;
  brief: MorningBrief;
  caveat: string;
  demo: boolean;
  /** W&B links by "<shift>-<run>"; empty when tracking is off. */
  trackingLinks: Record<string, string>;
  diagnostics: { best: Diagnostics | null; baseline: Diagnostics | null };
}

function link(url: string | null, label: string): string {
  return url && /^https?:\/\//.test(url) ? `<a href="${escapeHtml(url)}">${escapeHtml(label)}</a>` : "";
}

function card(title: string, body: string, note = ""): string {
  return `<article class="card"><h3>${escapeHtml(title)}</h3><div>${body}</div>${note ? `<p class="note">${escapeHtml(note)}</p>` : ""}</article>`;
}

function windowText(stats: ReportStats): string {
  if (!stats.startedAt || !stats.finishedAt) return "No run times recorded";
  const start = new Date(stats.startedAt);
  const finish = new Date(stats.finishedAt);
  if (!Number.isFinite(start.getTime()) || !Number.isFinite(finish.getTime())) return "Run times are not readable";
  const day = new Intl.DateTimeFormat("en-GB", { weekday: "long", day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" });
  const zone = new Intl.DateTimeFormat("en-GB", { timeZoneName: "short" }).formatToParts(finish).find((part) => part.type === "timeZoneName")?.value ?? "";
  return `${day.format(start)} to ${day.format(finish)} ${zone}`;
}

function duration(hours: number): string {
  const minutes = Math.round(hours * 60);
  return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

function gapOf(receipt: RunReceipt | undefined): number | null {
  return receipt?.metrics ? receipt.metrics.trainScore - receipt.metrics.cvScore : null;
}

function kpis(view: ReportView, best: RunReceipt | undefined): string {
  const { stats, receipts, diagnostics } = view;
  const baseline = receipts.find((receipt) => receipt.outcome === "BASELINE");
  const total = receipts.filter((receipt) => receipt.outcome !== "BASELINE").length;
  const gap = gapOf(best);
  const before = gapOf(baseline);
  const interval = diagnostics.best?.cvInterval;
  const improved = stats.bestDelta !== null && stats.bestDelta > 0;
  const tile = (label: string, value: string, detail: string): string => `<div><dt>${label}</dt><dd>${value}</dd><dd>${detail}</dd></div>`;
  return `<dl class="kpis">${[
    tile("Best CV score", formatScore(stats.bestScore), `${improved ? `<span class="up">${formatChange(stats.bestDelta)}</span> over baseline` : "Same as the baseline"}${interval ? `<br>95% interval ${interval[0].toFixed(3)} to ${interval[1].toFixed(3)}` : ""}`),
    tile("Accepted", `${stats.ready} of ${total}`, `${stats.discarded} without a gain, ${stats.blocked} blocked`),
    tile("Overfit gap", gap === null ? "—" : gap.toFixed(3), before === null || best === baseline ? "Train minus validation" : `Baseline was ${before.toFixed(3)}`),
    tile("SonarQube", `${stats.gatePassed} passed`, `${stats.gateBlocked} stopped at the gate`),
    tile("Time covered", duration(stats.totalHours), stats.recoveries > 0 ? `${plural(stats.recoveries, "crash").replace("crashs", "crashes")} recovered` : "No crashes"),
  ].join("")}</dl>`;
}

function tableRow(row: ReceiptRow, receipts: RunReceipt[], trackingLinks: Record<string, string>): string {
  if (!row.receipt) return `<tr><td class="warn" colspan="7">${escapeHtml(row.file)}: MISSING/CORRUPT RECEIPT</td></tr>`;
  const receipt = row.receipt;
  const kind = resultKind(receipt.outcome);
  const folds = foldsHigher(receipt, receipts);
  const gap = gapOf(receipt);
  const links = [link(receipt.draftPrUrl, "Draft PR"), link(receipt.sonarGate?.status === "SKIPPED" ? null : receipt.sonarGate?.dashboardUrl ?? null, "SonarQube"), link(trackingLinks[`${receipt.shiftId}-${receipt.runId}`] ?? null, "W&B"), `<a href="receipts/${encodeURIComponent(row.file)}">Receipt</a>`].filter(Boolean).join(" · ");
  const retry = receipt.attempt > 0 ? ` Finished on attempt ${receipt.attempt + 1}.` : "";
  const learned = receipt.hypothesis?.basedOnRuns ?? [];
  const source = learned.length > 0 ? ` Idea came from ${escapeHtml(learned.join(", "))}.` : "";
  const change = kind === "baseline" ? "—" : formatChange(receipt.deltaFromBest);
  return `<tr id="${escapeHtml(receipt.runId)}" data-kind="${kind}"><td class="n" data-l="Run">${escapeHtml(receipt.runId)}</td><td class="what"><h3>${escapeHtml(runTitle(receipt))}</h3><p>${runReason(receipt)}${retry}${source}</p><p>${links}</p></td><td class="result"><span class="chip"><svg class="mark" viewBox="0 0 16 16" aria-hidden="true">${statusMark(kind, 8, 8)}</svg>${escapeHtml(outcomeLabel(receipt.outcome))}</span></td><td class="n" data-l="Score">${formatScore(receipt.metrics?.cvScore)}</td><td class="n${kind === "accepted" ? " up" : ""}" data-l="Change">${change}</td><td class="n" data-l="Gap">${gap === null ? "—" : gap.toFixed(3)}</td><td class="n" data-l="Folds up">${folds ? `${folds.higher} of ${folds.total}` : "—"}</td></tr>`;
}

function auditItems(stats: ReportStats): string[] {
  return [
    stats.recoveries > 0 ? `The controller stopped and recovered ${plural(stats.recoveries, "time")}.` : "The controller never needed to recover from a crash.",
    stats.duplicateTirionRunIds.length > 0 ? `Tirion was started more than once for the same attempt of ${stats.duplicateTirionRunIds.join(", ")}.` : "No Tirion edit was repeated for the same attempt.",
    stats.splitHashes.length > 1 ? `WARNING: ${stats.splitHashes.length} different data splits were used, so scores are not comparable.` : stats.splitHashes.length === 1 ? `Every score used the same data split (${stats.splitHashes[0]?.slice(0, 12)}).` : "No data split was recorded.",
    `SonarQube passed ${stats.gatePassed} and stopped ${stats.gateBlocked}.`,
    `${plural(stats.events, "event")} in the audit log.`,
  ];
}

function modelSection(view: ReportView, best: RunReceipt | undefined): string {
  const { best: curves, baseline } = view.diagnostics;
  if (!curves) return `<section id="model"><h2>Model evaluation</h2><p class="card">${best ? `No evaluation curves were saved for ${escapeHtml(best.runId)}. They are recorded for runs trained with target/diagnostics.py.` : "No model has been scored yet."}</p></section>`;
  const source = `${curves.runId}${baseline && baseline.runId !== curves.runId ? " against the baseline" : ""}, measured on ${curves.patients.toLocaleString("en-US")} held-out predictions (${curves.events.toLocaleString("en-US")} progressed).`;
  return `<section id="model"><div class="lead"><h2>Model evaluation</h2><p>${escapeHtml(source)}</p></div><div class="trio">${diagnosticPanels(curves, baseline).map((panel) => card(panel.title, panel.body, panel.note)).join("")}</div></section>`;
}

export function buildHtml(view: ReportView): string {
  const { receipts, stats, brief } = view;
  const ordered = [...receipts].sort((a, b) => a.startedAt.localeCompare(b.startedAt));
  const actions = morningActions(receipts, brief);
  const lineage = bestLineage(receipts);
  const best = lineage.at(-1) ?? receipts.find((receipt) => receipt.outcome === "BASELINE");
  const failures = receipts.filter((receipt) => ["blocked", "no-gain"].includes(resultKind(receipt.outcome)));
  const count = (kind: string): number => receipts.filter((receipt) => resultKind(receipt.outcome) === kind).length;
  const filters = [["all", "All", receipts.length], ["accepted", "Accepted", count("accepted")], ["no-gain", "No gain", count("no-gain")], ["blocked", "Blocked", count("blocked")]].map(([value, label, size]) => `<label><input type="radio" name="kind" value="${value}"${value === "all" ? " checked" : ""}>${label} ${size}</label>`).join("");
  const todo = actions.length > 0 ? `<ol class="todo">${actions.map((action) => `<li><h3>${escapeHtml(action.title)}</h3><p>${escapeHtml(action.detail)}</p>${[link(action.url, "Open draft PR"), action.runId ? `<a href="#${escapeHtml(action.runId)}">See the run</a>` : ""].filter(Boolean).join(" · ")}</li>`).join("")}</ol>` : "<p>Nothing is waiting for you.</p>";
  const queue = brief.nextNightQueue.length > 0 ? `<ol class="queue">${brief.nextNightQueue.slice(0, 3).map((item) => `<li>${escapeHtml(item)}</li>`).join("")}</ol>` : "<p>No recommendations recorded.</p>";
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Morning report ${escapeHtml(stats.shiftId)}</title><style>${STYLE}</style></head><body>
${view.demo ? `<div class="demo wrap">Demo data. These numbers and curves are simulated to preview the report and are not from a real shift.</div>` : ""}
<header class="bar"><span class="brand"><svg viewBox="0 0 22 22" aria-hidden="true"><path d="M2 17h5v-5h5V7h8" fill="none" stroke="var(--blue)" stroke-width="3" stroke-linejoin="round" stroke-linecap="round"/></svg>EpochShift</span><nav aria-label="Sections"><a href="#overview">Overview</a><a href="#training">Training</a><a href="#model">Model</a><a href="#experiments">Experiments</a><a href="#night">Night</a></nav><button id="theme" type="button">Switch theme</button></header>
<main class="wrap">
<section id="overview"><div class="lead"><p>${escapeHtml(windowText(stats))}</p><h1>${escapeHtml(headline(receipts, stats.baselineScore, stats.bestScore))}</h1><p class="sum">${escapeHtml(tally(receipts))} ${link(view.trackingLinks[`${stats.shiftId}-overview`] ?? null, "Open in W&B")}</p></div>
${kpis(view, best)}
<div class="split">${card("CV score by run", `${legend()}<div class="wide">${cvProgressionChart(ordered, stats.baselineScore)}</div><div class="narrow">${cvProgressionChart(ordered, stats.baselineScore, 360)}</div>`, view.caveat)}${card("Needs you today", todo)}</div>
<div class="split">${card("Morning brief", `<p class="narrative">${escapeHtml(brief.narrative)}</p>`)}${card("Next night's queue", queue)}</div></section>
<section id="training"><h2>Training results</h2><div class="split">${card("What improved the model", gainWaterfall(lineage, stats.baselineScore))}${card("Train and validation score", trainValidationGapChart(ordered), "A widening space between the lines means overfitting.")}</div><div class="half">${card("Fold scores", `<div class="wide">${foldScoreChart(ordered)}</div><div class="narrow">${foldScoreChart(ordered, 360)}</div>`, "Each dot is one of the cross-validation folds.")}${card("Run schedule", shiftTimelineChart(view.timeline))}</div></section>
${modelSection(view, best)}
<section id="experiments"><h2>Experiment leaderboard</h2>${view.rows.length > 0 ? `<fieldset class="filters" aria-label="Filter runs">${filters}</fieldset><div class="card table"><table class="runs"><thead><tr><th>Run</th><th>What was tried, and what went wrong</th><th>Result</th><th>Score</th><th>Change</th><th>Gap</th><th>Folds up</th></tr></thead><tbody>${view.rows.map((row) => tableRow(row, receipts, view.trackingLinks)).join("")}</tbody></table></div>` : `<p class="card">No receipts found.</p>`}<p class="note">Change is measured against the best run at that time. Gap is train minus validation score.${failures.length === 0 ? " 0 failures recorded — verify logs for completeness." : ""}</p></section>
<section id="night"><h2>Crash recovery and audit integrity</h2><div class="card"><ul class="checks">${auditItems(stats).map((item) => `<li>${escapeHtml(item)}</li>`).join("")}</ul></div></section>
</main><footer class="wrap">${escapeHtml(stats.shiftId)} · ${escapeHtml(stats.runner)} · Every number comes from receipts, the event log and saved evaluation curves. Only the brief and the queue are written by the Morning Editor.</footer>
<div id="tip" role="tooltip" hidden></div><script>${SCRIPT}</script></body></html>
`;
}
