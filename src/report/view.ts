import type { MorningBrief } from "../crew/morning-editor.ts";
import type { RunReceipt } from "../types.ts";
import { cvProgressionChart, escapeHtml, legend, runReason, shiftTimelineChart, trainValidationGapChart, type TimelineEntry } from "./charts.ts";
import { bestLineage, foldsHigher, formatChange, formatScore, headline, morningActions, outcomeLabel, plural, resultKind, runTitle, tally } from "./describe.ts";
import type { ReceiptRow, ReportStats } from "./render.ts";

export interface ReportView {
  rows: ReceiptRow[];
  receipts: RunReceipt[];
  timeline: TimelineEntry[];
  stats: ReportStats;
  brief: MorningBrief;
  caveat: string;
  demo: boolean;
}

const STYLE = `
:root{color-scheme:light dark;--bg:light-dark(#fff,#16110f);--ink:light-dark(#241510,#f8ece3);--soft:light-dark(#6b5a52,#b9a89d);--line:light-dark(#e6ddd7,#3b302b);--dawn:light-dark(#ffd0a3,#3a2118);--good:light-dark(#0b7a53,#4fd09b);--bad:light-dark(#c22f2a,#ff8a80);--mute:light-dark(#75685f,#a3958b);--link:light-dark(#0b57b8,#8fc1ff)}
:root[data-theme=light]{color-scheme:light}:root[data-theme=dark]{color-scheme:dark}
*{box-sizing:border-box;min-width:0}html{scroll-padding-top:16px}
body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.55 "Avenir Next","Segoe UI Variable Text","Segoe UI",Ubuntu,system-ui,sans-serif;overflow-x:clip}
header,section,footer{padding-inline:max(16px,calc((100vw - 1160px)/2))}
header{background:var(--dawn);padding-block:32px 28px}section{padding-block:36px 0}footer{padding-block:36px 48px;color:var(--soft);font-size:14px}
h1{font-size:clamp(30px,4.6vw,50px);line-height:1.06;letter-spacing:-.02em;margin:0;max-width:20ch;text-wrap:balance}h2{font-size:24px;line-height:1.2;margin:0 0 14px}h3{font-size:17px;margin:0}p{margin:0;max-width:70ch}
a{color:var(--link)}a:focus-visible,tr:focus-visible{outline:3px solid var(--link);outline-offset:3px}
.when{margin-bottom:14px;max-width:none}.sum{margin-top:12px;font-size:18px}.demo{background:var(--ink);color:var(--bg);padding:8px max(16px,calc((100vw - 1160px)/2));font-weight:600}
.facts{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:16px;margin:22px 0 0}.facts dt{font-size:14px}.facts dd{margin:0;font-size:26px;font-weight:700;line-height:1.2;font-variant-numeric:tabular-nums}
.progress{margin:18px 0 0}.plot{position:relative;height:clamp(250px,34vw,340px);margin-bottom:30px}.plot svg{position:absolute;inset:0;width:100%;height:100%;overflow:visible}.best{fill:none;stroke:var(--ink);stroke-width:3;stroke-linejoin:round}.base{stroke:var(--ink);stroke-width:1.5;opacity:.45}
.point{position:absolute;width:28px;height:28px;margin:-14px;display:grid;place-items:center;color:var(--ink);text-decoration:none}.point b{position:absolute;bottom:25px;font-size:15px;font-variant-numeric:tabular-nums}.point:hover .mark{scale:1.3}
.mark{display:inline-block;width:14px;height:14px;border-radius:50%;flex:none}.mark.accepted{background:var(--good);box-shadow:0 0 0 2px var(--bg)}.mark.baseline{background:var(--ink)}.mark.no-gain{border:3px solid var(--mute);background:var(--bg)}.mark.blocked{border-radius:0;background:linear-gradient(45deg,transparent 40%,var(--bad) 40% 60%,transparent 60%),linear-gradient(-45deg,transparent 40%,var(--bad) 40% 60%,transparent 60%)}
.tick{position:absolute;top:calc(100% + 6px);translate:-50% 0;font-size:13px}figcaption{font-size:14px;max-width:80ch}.legend{display:flex;flex-wrap:wrap;gap:6px 20px;font-size:14px;margin:18px 0 0}.legend span{display:inline-flex;align-items:center;gap:7px}
.todo{list-style:none;margin:0;padding:0;display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,290px),1fr));gap:24px}.todo li{border-top:3px solid var(--ink);padding-top:12px}.todo p{margin:6px 0 8px;overflow-wrap:anywhere}
.chain{list-style:none;margin:0;padding:0}.chain li{display:grid;grid-template-columns:110px minmax(0,1fr);gap:4px 20px;padding:14px 0;border-top:1px solid var(--line)}.chain b{font-size:22px;color:var(--good);font-variant-numeric:tabular-nums;line-height:1.3}.chain p{color:var(--soft)}
table{width:100%;border-collapse:collapse}th{text-align:left;font-size:14px;font-weight:600;color:var(--soft);padding:0 14px 8px 0;vertical-align:bottom}td{border-top:1px solid var(--line);padding:12px 14px 12px 0;vertical-align:top}.n{font-variant-numeric:tabular-nums;white-space:nowrap}td p{font-size:15px;color:var(--soft);overflow-wrap:anywhere}td.result{white-space:nowrap;font-weight:600}td.result .mark{margin-right:8px;vertical-align:-2px}tr:target{background:var(--dawn)}
.pair{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:36px 48px}.gaps{list-style:none;margin:12px 0 0;padding:0}.gaps li{display:grid;grid-template-columns:62px minmax(0,1fr) 48px;gap:12px;align-items:center;font-size:14px;padding:4px 0;font-variant-numeric:tabular-nums}.gaps b{text-align:right}.track{position:relative;height:14px}.span{position:absolute;top:5px;height:4px;background:var(--line)}.end{width:12px;height:12px;border-radius:50%;display:inline-block}.track .end{position:absolute;top:1px;margin-left:-6px}.end.cv{background:var(--link)}.end.train{border:3px solid var(--mute);background:var(--bg)}
.lane{position:relative;height:44px;background:light-dark(#f5efeb,#241c19)}.lane i{position:absolute;top:8px;bottom:8px;border-radius:3px;background:var(--mute)}.lane .accepted{background:var(--good)}.lane .blocked{background:var(--bad)}.lane .baseline,.lane .running{background:var(--ink)}.lane .crash{top:0;bottom:0;border-radius:0;background:repeating-linear-gradient(45deg,var(--ink) 0 2px,transparent 2px 7px)}.hours{position:relative;height:26px;font-size:13px;color:var(--soft)}.hours span{position:absolute;top:4px;translate:-50% 0}
.checks{margin:14px 0 0;padding-left:20px}.checks li{padding:3px 0;overflow-wrap:anywhere}.empty{padding:24px 0;color:var(--soft)}.queue{margin:0;padding-left:22px}.queue li{padding:4px 0}.note{margin-top:14px;color:var(--soft);font-size:15px}.narrative{white-space:pre-wrap}
@media(max-width:760px){.facts,.pair{grid-template-columns:repeat(2,minmax(0,1fr))}.pair{grid-template-columns:minmax(0,1fr)}.point b{font-size:13px}thead{display:none}tr{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));border-top:1px solid var(--line);padding:12px 0}td{border:0;padding:2px 8px 2px 0}td.what,td.result{grid-column:1/-1}td.n::before{content:attr(data-l);display:block;font-size:13px;color:var(--soft)}td.warn{grid-column:1/-1}}
@media(max-width:420px){.tick:nth-of-type(even){display:none}.chain li{grid-template-columns:minmax(0,1fr)}}
@media print{.plot,tr,li{break-inside:avoid}}`;

function link(url: string | null, label: string): string {
  return url && /^https?:\/\//.test(url) ? `<a href="${escapeHtml(url)}">${escapeHtml(label)}</a>` : "";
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

function tableRow(row: ReceiptRow, receipts: RunReceipt[]): string {
  if (!row.receipt) return `<tr><td class="warn" colspan="7">${escapeHtml(row.file)}: MISSING/CORRUPT RECEIPT</td></tr>`;
  const receipt = row.receipt;
  const kind = resultKind(receipt.outcome);
  const folds = foldsHigher(receipt, receipts);
  const links = [link(receipt.draftPrUrl, "Draft PR"), link(receipt.sonarGate?.status === "SKIPPED" ? null : receipt.sonarGate?.dashboardUrl ?? null, "SonarQube"), `<a href="receipts/${encodeURIComponent(row.file)}">Receipt</a>`].filter(Boolean).join(" · ");
  const retry = receipt.attempt > 0 ? ` Finished on attempt ${receipt.attempt + 1}.` : "";
  return `<tr id="${escapeHtml(receipt.runId)}"><td class="n" data-l="Run">${escapeHtml(receipt.runId)}</td><td class="what"><h3>${escapeHtml(runTitle(receipt))}</h3><p>${runReason(receipt)}${retry}</p><p>${links}</p></td><td class="result"><i class="mark ${kind}"></i>${escapeHtml(outcomeLabel(receipt.outcome))}</td><td class="n" data-l="Score">${formatScore(receipt.metrics?.cvScore)}</td><td class="n" data-l="Change">${kind === "baseline" ? "—" : formatChange(receipt.deltaFromBest)}</td><td class="n" data-l="Folds up">${folds ? `${folds.higher} of ${folds.total}` : "—"}</td></tr>`;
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

export function buildHtml(view: ReportView): string {
  const { receipts, stats, brief } = view;
  const ordered = [...receipts].sort((a, b) => a.startedAt.localeCompare(b.startedAt));
  const actions = morningActions(receipts, brief);
  const lineage = bestLineage(receipts);
  const failures = receipts.filter((receipt) => ["blocked", "no-gain"].includes(resultKind(receipt.outcome)));
  const caveat = view.caveat ? `<p class="note">${escapeHtml(view.caveat)}</p>` : "";
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Morning report ${escapeHtml(stats.shiftId)}</title><style>${STYLE}</style></head><body>
${view.demo ? `<div class="demo">Demo data. These numbers are invented to preview the report and are not from a real shift.</div>` : ""}
<header><p class="when">Good morning. ${escapeHtml(windowText(stats))}</p><h1>${escapeHtml(headline(receipts, stats.baselineScore, stats.bestScore))}</h1><p class="sum">${escapeHtml(tally(receipts))}</p>
<dl class="facts"><div><dt>Best CV score</dt><dd>${formatScore(stats.bestScore)}</dd></div><div><dt>Gain over baseline</dt><dd>${formatChange(stats.bestDelta)}</dd></div><div><dt>Time covered</dt><dd>${duration(stats.totalHours)}</dd></div><div><dt>Crashes recovered</dt><dd>${stats.recoveries}</dd></div></dl>
${legend()}${cvProgressionChart(ordered, stats.baselineScore)}</header>
<section><h2>Needs you today</h2>${actions.length > 0 ? `<ol class="todo">${actions.map((action) => `<li><h3>${escapeHtml(action.title)}</h3><p>${escapeHtml(action.detail)}</p>${[link(action.url, "Open draft PR"), action.runId ? `<a href="#${escapeHtml(action.runId)}">See the run</a>` : ""].filter(Boolean).join(" · ")}</li>`).join("")}</ol>` : "<p>Nothing is waiting for you.</p>"}</section>
<section class="pair"><div><h2>Morning brief</h2><p class="narrative">${escapeHtml(brief.narrative)}</p></div>
<div><h2>Next night's queue</h2>${brief.nextNightQueue.length > 0 ? `<ol class="queue">${brief.nextNightQueue.slice(0, 3).map((item) => `<li>${escapeHtml(item)}</li>`).join("")}</ol>` : "<p>No recommendations recorded.</p>"}</div></section>
${lineage.length > 0 ? `<section><h2>What is in the best model</h2><ol class="chain">${lineage.map((receipt) => `<li><b>${formatChange(receipt.deltaFromBest)}</b><div><h3>${escapeHtml(runTitle(receipt))}</h3><p>${escapeHtml(receipt.hypothesis?.plannedChange ?? "")}</p></div></li>`).join("")}</ol>${caveat}</section>` : ""}
<section><h2>Experiment leaderboard</h2>${view.rows.length > 0 ? `<table><thead><tr><th>Run</th><th>What was tried, and what went wrong</th><th>Result</th><th>Score</th><th>Change</th><th>Folds up</th></tr></thead><tbody>${view.rows.map((row) => tableRow(row, receipts)).join("")}</tbody></table>` : `<p class="empty">No receipts found.</p>`}<p class="note">Change is measured against the best run at that time.${failures.length === 0 ? " 0 failures recorded — verify logs for completeness." : ""}</p>${lineage.length === 0 ? caveat : ""}</section>
<section class="pair"><div><h2>Overfitting</h2><p>A shorter line means the model does nearly as well on data it has not seen.</p>${trainValidationGapChart(ordered)}</div><div><h2>How the night ran</h2>${shiftTimelineChart(view.timeline)}<ul class="checks" aria-label="Crash recovery and audit integrity">${auditItems(stats).map((item) => `<li>${escapeHtml(item)}</li>`).join("")}</ul></div></section>
<footer>${escapeHtml(stats.shiftId)} · ${escapeHtml(stats.runner)} · Every number here is computed from receipts and the event log. Only the brief and the queue are written by the Morning Editor.</footer></body></html>
`;
}
