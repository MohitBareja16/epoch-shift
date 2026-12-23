import type { MorningBrief } from "../crew/morning-editor.ts";
import type { RunReceipt } from "../types.ts";
import { auditSection } from "./audit.ts";
import { foldScoreChart, gainWaterfall, shiftTimelineChart, trainValidationGapChart, type TimelineEntry } from "./charts.ts";
import { bestLineage, morningActions, type MorningAction } from "./describe.ts";
import type { Diagnostics } from "./diagnostics.ts";
import { failureSection } from "./failures.ts";
import { skyHero } from "./hero.ts";
import { leaderboardSection } from "./leaderboard.ts";
import { hasLearning, learningSection } from "./learning.ts";
import { diagnosticPanels } from "./panels.ts";
import { escapeHtml, link } from "./plot.ts";
import type { ReceiptRow, ReportStats } from "./render.ts";
import { SCRIPT, STYLE } from "./style.ts";

export interface ReportView {
  rows: ReceiptRow[];
  receipts: RunReceipt[];
  timeline: TimelineEntry[];
  stats: ReportStats;
  brief: MorningBrief;
  caveat: string;
  corruptLines: number;
  demo: boolean;
  /** W&B links by "<shift>-<run>"; empty when tracking is off. */
  trackingLinks: Record<string, string>;
  diagnostics: { best: Diagnostics | null; baseline: Diagnostics | null };
}

function panel(title: string, body: string, note = "", className = ""): string {
  const caption = note ? `<p class="note">${escapeHtml(note)}</p>` : "";
  return `<article class="panel ${className}"><h3>${escapeHtml(title)}</h3><div>${body}</div>${caption}</article>`;
}

/** Two renderings of one chart; CSS shows the one whose text stays readable at the panel's width. */
function responsive(wide: string, narrow: string, size: string): string {
  return `<div class="${size}"><div class="wide">${wide}</div><div class="narrow">${narrow}</div></div>`;
}

function todoItem(action: MorningAction, index: number): string {
  const pull = link(action.url, "Open draft PR", index === 0 ? "button" : "");
  const run = action.runId ? `<a href="#${escapeHtml(action.runId)}">See the run</a>` : "";
  const links = [pull, run].filter(Boolean).join("");
  return `<li><label><input type="checkbox" name="${escapeHtml(action.title)}" autocomplete="off"><span>${escapeHtml(action.title)}</span></label><p>${escapeHtml(action.detail)}</p><div class="actions">${links}</div></li>`;
}

function todaySection(view: ReportView): string {
  const actions = morningActions(view.receipts, view.brief);
  const todo = actions.length > 0 ? `<ol class="todo" data-shift="${escapeHtml(view.stats.shiftId)}">${actions.map((action, index) => todoItem(action, index)).join("")}</ol>` : "<p>Nothing is waiting for you.</p>";
  const next = view.brief.nextNightQueue.slice(0, 3).map((item) => `<li>${escapeHtml(item)}</li>`).join("");
  const queue = next ? `<ol class="queue">${next}</ol>` : "<p>No recommendations recorded.</p>";
  return `<section id="today"><div class="split"><div><h2>Needs you today</h2>${todo}</div><aside><h3>Morning brief</h3><p class="narrative">${escapeHtml(view.brief.narrative)}</p><h3>Next night&#39;s queue</h3>${queue}</aside></div></section>`;
}

function gapOf(receipt: RunReceipt | undefined): string | null {
  return receipt?.metrics ? (receipt.metrics.trainScore - receipt.metrics.cvScore).toFixed(3) : null;
}

function gapText(view: ReportView, best: RunReceipt | undefined): string {
  const meaning = "A widening space between the lines means overfitting.";
  const now = gapOf(best);
  if (now === null) return meaning;
  const baseline = view.receipts.find((receipt) => receipt.outcome === "BASELINE");
  const before = best === baseline ? null : gapOf(baseline);
  const compared = before === null ? "" : `; the baseline was ${before}`;
  return `${meaning} Overfit gap of the best run: ${now}${compared}.`;
}

function trainingSection(view: ReportView, ordered: RunReceipt[], best: RunReceipt | undefined): string {
  const gains = panel("What improved the model", gainWaterfall(bestLineage(view.receipts), view.stats.baselineScore, view.receipts), "", "major");
  const gap = panel("Train and validation score", responsive(trainValidationGapChart(ordered, 460), trainValidationGapChart(ordered, 340), "swap-small"), gapText(view, best));
  const folds = panel("Fold scores", responsive(foldScoreChart(ordered, 640), foldScoreChart(ordered, 340), "swap-large"), "Each dot is one of the cross-validation folds.", "major");
  const schedule = panel("Run schedule", shiftTimelineChart(view.timeline));
  return `<section id="training"><h2>Training results</h2><div class="split">${gains}${gap}</div><div class="split">${folds}${schedule}</div></section>`;
}

function modelSection(view: ReportView, best: RunReceipt | undefined): string {
  const { best: curves, baseline } = view.diagnostics;
  if (!curves) {
    const why = best ? `No evaluation curves were saved for ${escapeHtml(best.runId)}. They are recorded for runs trained with target/diagnostics.py.` : "No model has been scored yet.";
    return `<section id="model"><h2>Model evaluation</h2><p>${why}</p></section>`;
  }
  const against = baseline && baseline.runId !== curves.runId ? " against the baseline" : "";
  const source = `${curves.runId}${against}, measured on ${curves.patients.toLocaleString("en-US")} held-out predictions (${curves.events.toLocaleString("en-US")} progressed).`;
  const panels = diagnosticPanels(curves, baseline).map((entry) => panel(entry.title, entry.body, entry.note)).join("");
  return `<section id="model"><div class="lead"><h2>Model evaluation</h2><p>${escapeHtml(source)}</p></div><div class="trio">${panels}</div></section>`;
}

export function crashesOf(timeline: TimelineEntry[]): TimelineEntry[] {
  return timeline.filter((entry) => entry.outcome === "CRASH_RECOVERED");
}

function heroOf(view: ReportView, ordered: RunReceipt[]): string {
  const { stats } = view;
  return skyHero({
    ...stats,
    receipts: ordered,
    accepted: stats.ready,
    interval: view.diagnostics.best?.cvInterval ?? null,
    crashes: crashesOf(view.timeline),
    caveat: view.caveat,
    wandbUrl: view.trackingLinks[`${stats.shiftId}-overview`] ?? null,
  });
}

function navigation(learned: boolean): string {
  const middle: Array<[string, string]> = learned ? [["learned", "Learned"]] : [];
  const entries: Array<[string, string]> = [["overview", "Overview"], ["today", "Today"], ["wrong", "Went wrong"], ...middle, ["training", "Training"], ["model", "Model"], ["experiments", "Experiments"], ["night", "Audit"]];
  return entries.map(([id, label]) => `<a href="#${id}">${label}</a>`).join("");
}

export function buildHtml(view: ReportView): string {
  const { receipts, stats } = view;
  const ordered = [...receipts].sort((a, b) => a.startedAt.localeCompare(b.startedAt));
  const best = bestLineage(receipts).at(-1) ?? receipts.find((receipt) => receipt.outcome === "BASELINE");
  const unreadable = view.rows.filter((row) => !row.receipt).map((row) => row.file);
  const demo = view.demo ? `<div class="demo wrap">Demo data. These numbers and curves are simulated to preview the report and are not from a real shift.</div>` : "";
  const wrong = failureSection({ receipts: ordered, crashes: crashesOf(view.timeline), unreadable, corruptLines: view.corruptLines, events: stats.events });
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Morning report ${escapeHtml(stats.shiftId)}</title><style>${STYLE}</style></head><body>
${demo}
<header class="bar"><span class="brand"><svg viewBox="0 0 22 22" aria-hidden="true"><path d="M2 17h5v-5h5V7h8" fill="none" stroke="var(--blue)" stroke-width="3" stroke-linejoin="round" stroke-linecap="round"/></svg>EpochShift</span><nav aria-label="Sections">${navigation(hasLearning(receipts))}</nav><button id="theme" type="button">Switch theme</button></header>
<main>
${heroOf(view, ordered)}
<div class="body wrap">
${todaySection(view)}
${wrong}
${learningSection(ordered)}
${trainingSection(view, ordered, best)}
${modelSection(view, best)}
${leaderboardSection(view.rows, receipts, view.trackingLinks)}
${auditSection({ stats, receipts, unreadable, corruptLines: view.corruptLines })}
</div></main><footer class="wrap">${escapeHtml(stats.shiftId)} · ${escapeHtml(stats.runner)} · Every number comes from receipts, the event log and saved evaluation curves. Only the brief and the queue are written by the Morning Editor.</footer>
<div id="tip" role="tooltip" hidden></div><script>${SCRIPT}</script></body></html>
`;
}
