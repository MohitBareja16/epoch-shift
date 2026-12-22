import type { RunReceipt } from "../types.ts";
import { explainRun, formatChange, formatScore, outcomeLabel, resultKind, runTitle, type ResultKind } from "./describe.ts";
import { autoAxis, empty, escapeHtml, frame, hoverStrips, key, line, stepLine, svg, type Axis } from "./plot.ts";

export { escapeHtml } from "./plot.ts";

function shortId(runId: string): string {
  return runId.replace(/^run-0*(?=\d)/, "");
}

function percent(value: number): string {
  return `${value.toFixed(2)}%`;
}

function scoreOf(receipt: RunReceipt): number | null {
  return receipt.metrics && Number.isFinite(receipt.metrics.cvScore) ? receipt.metrics.cvScore : null;
}

function runAxis(ids: string[], width: number): Axis {
  const every = Math.ceil(ids.length / (width / 34));
  return { low: -0.5, high: ids.length - 0.5, ticks: ids.map((_, index) => index).filter((index) => index % every === 0), format: (index) => shortId(ids[index] ?? ""), title: "Run" };
}

/** Status is always shape plus colour: filled dot, hollow dot, or cross. */
export function statusMark(kind: ResultKind, x: number, y: number): string {
  if (kind === "blocked") return `<path class="cross" d="M${x - 5} ${y - 5}l10 10m0-10l-10 10"/>`;
  return `<circle class="status ${kind}" cx="${x}" cy="${y}" r="${kind === "no-gain" ? 4.5 : 6}"/>`;
}

export function legend(): string {
  const mark = (kind: ResultKind, label: string): string => `<span><svg class="mark" viewBox="0 0 16 16" aria-hidden="true">${statusMark(kind, 8, 8)}</svg>${label}</span>`;
  return `<p class="legend"><span><i class="key line best"></i>Best so far</span>${mark("accepted", "Accepted")}${mark("no-gain", "No gain")}${mark("blocked", "Blocked")}</p>`;
}

/** Score of every run with the best-so-far line, as in an experiment tracker. */
export function cvProgressionChart(receipts: RunReceipt[], baselineScore: number | null, width = 760): string {
  if (receipts.length === 0) return empty("No experiment runs recorded");
  const values = [...receipts.flatMap((receipt) => scoreOf(receipt) ?? []), ...(baselineScore === null ? [] : [baselineScore])];
  const area = frame(width, width < 500 ? 270 : 320, runAxis(receipts.map((receipt) => receipt.runId), width), autoAxis(values.length > 0 ? values : [0, 1], "CV C-index"));
  const bestX: number[] = [];
  const bestY: number[] = [];
  const marks = receipts.map((receipt, index) => {
    const score = scoreOf(receipt);
    const kind = resultKind(receipt.outcome);
    if (score !== null && (kind === "baseline" || kind === "accepted")) { bestX.push(index); bestY.push(score); }
    const x = Math.round(area.x(index) * 10) / 10;
    const y = Math.round((score === null ? area.bottom - 9 : area.y(score)) * 10) / 10;
    const facts = [`${receipt.runId}: ${runTitle(receipt)}`, score === null ? "no valid CV score" : `${formatScore(score)}  CV score`, ...(kind === "baseline" || receipt.deltaFromBest === null ? [] : [`${formatChange(receipt.deltaFromBest)}  against best`]), outcomeLabel(receipt.outcome)].join("\n");
    return `<a class="point ${kind}" href="#${escapeHtml(receipt.runId)}" data-tip="${escapeHtml(facts)}" aria-label="${escapeHtml(facts.replaceAll("\n", ". "))}"><circle class="target" cx="${x}" cy="${y}" r="14"/>${statusMark(kind, x, y)}</a>`;
  }).join("");
  if (bestX.length > 0) { bestX.push(receipts.length - 0.5); bestY.push(bestY.at(-1) ?? 0); }
  const last = bestY.at(-1);
  const lastX = bestX.at(-2) ?? 0;
  const reference = baselineScore === null ? "" : `<line class="reference" stroke-dasharray="6 4" x1="${area.left}" x2="${area.right}" y1="${area.y(baselineScore)}" y2="${area.y(baselineScore)}"/><text x="${area.right}" y="${area.y(baselineScore) - 7}" text-anchor="end">Baseline ${formatScore(baselineScore)}</text>`;
  const label = last === undefined || last === baselineScore ? "" : `<text class="value" x="${area.x(lastX)}" y="${area.y(last) - 13}" text-anchor="middle">${formatScore(last)}</text>`;
  return svg(area, "CV score by run", `${reference}${stepLine(area, bestX, bestY, "best")}${marks}${label}`);
}

/** Train and validation score per run on one scale; the space between them is the overfit gap. */
export function trainValidationGapChart(receipts: RunReceipt[]): string {
  const rows = receipts.flatMap((receipt) => receipt.metrics && Number.isFinite(receipt.metrics.trainScore) && Number.isFinite(receipt.metrics.cvScore) ? [{ id: receipt.runId, train: receipt.metrics.trainScore, cv: receipt.metrics.cvScore }] : []);
  if (rows.length === 0) return empty(receipts.length === 0 ? "No experiment runs recorded" : "No valid train/validation pairs recorded");
  const xs = rows.map((_, index) => index);
  const train = rows.map((row) => row.train);
  const cv = rows.map((row) => row.cv);
  const area = frame(400, 260, runAxis(rows.map((row) => row.id), 400), autoAxis([...train, ...cv], "C-index"));
  const dots = rows.map((row, index) => `<circle class="dot train" cx="${area.x(index)}" cy="${area.y(row.train)}" r="3.5"/><circle class="dot valid" cx="${area.x(index)}" cy="${area.y(row.cv)}" r="3.5"/>`).join("");
  const hover = hoverStrips(area, xs, [{ label: "train", name: "train", ys: train }, { label: "validation", name: "valid", ys: cv }], (index) => `${rows[index]?.id ?? ""}, gap ${((train[index] ?? 0) - (cv[index] ?? 0)).toFixed(3)}`, formatScore);
  return `${key([{ name: "train", label: "Train" }, { name: "valid", label: "Validation" }])}${svg(area, "Train vs. validation gap", `${line(area, xs, train, "train")}${line(area, xs, cv, "valid")}${dots}${hover}`)}`;
}

function quantile(sorted: number[], share: number): number {
  const position = (sorted.length - 1) * share;
  const low = sorted[Math.floor(position)] ?? 0;
  return low + ((sorted[Math.ceil(position)] ?? low) - low) * (position % 1);
}

/** Box plot of fold scores per run, with every fold drawn. */
export function foldScoreChart(receipts: RunReceipt[], width = 600): string {
  const rows = receipts.flatMap((receipt) => receipt.metrics && receipt.metrics.foldScores.length > 1 && receipt.metrics.foldScores.every(Number.isFinite) ? [{ receipt, folds: [...receipt.metrics.foldScores].sort((a, b) => a - b) }] : []);
  if (rows.length === 0) return empty("No fold scores recorded");
  const area = frame(width, 290, runAxis(rows.map((row) => row.receipt.runId), width), autoAxis(rows.flatMap((row) => row.folds), "Fold C-index"));
  const half = Math.min(12, ((area.right - area.left) / rows.length) * 0.32);
  const boxes = rows.map(({ receipt, folds }, index) => {
    const x = area.x(index);
    const [low, q1, middle, q3, high] = [0, 0.25, 0.5, 0.75, 1].map((share) => area.y(quantile(folds, share))) as [number, number, number, number, number];
    const mean = folds.reduce((total, value) => total + value, 0) / folds.length;
    const facts = `${receipt.runId}: ${outcomeLabel(receipt.outcome)}\n${formatScore(quantile(folds, 0.5))}  median\n${formatScore(mean)}  mean\n${formatScore(folds[0])} to ${formatScore(folds.at(-1))}  range`;
    return `<g class="whisker ${resultKind(receipt.outcome)}" data-tip="${escapeHtml(facts)}"><rect class="target" x="${x - half - 3}" y="${area.top}" width="${half * 2 + 6}" height="${area.bottom - area.top}"/><path d="M${x} ${low}V${high}"/><rect class="body" x="${x - half}" y="${q3}" width="${half * 2}" height="${Math.max(1, q1 - q3)}" rx="2"/><path class="median" d="M${x - half} ${middle}h${half * 2}"/>${folds.map((fold) => `<circle cx="${x}" cy="${area.y(fold)}" r="2"/>`).join("")}</g>`;
  }).join("");
  return `${key([{ name: "accepted", label: "Accepted", shape: "box" }, { name: "other", label: "Other runs", shape: "box" }])}${svg(area, "Fold scores by run", boxes)}`;
}

/** Floating bars from the baseline to the best score, one per accepted change. */
export function gainWaterfall(lineage: RunReceipt[], baselineScore: number | null): string {
  const steps = lineage.flatMap((receipt) => receipt.metrics && receipt.deltaFromBest !== null ? [{ receipt, end: receipt.metrics.cvScore, delta: receipt.deltaFromBest }] : []);
  if (steps.length === 0 || baselineScore === null) return empty("No change was accepted");
  const low = Math.min(baselineScore, ...steps.map((step) => step.end - step.delta));
  const span = Math.max(...steps.map((step) => step.end)) - low || 1;
  const rows = steps.map(({ receipt, end, delta }) => `<li><div><h3>${escapeHtml(runTitle(receipt))}</h3><p>${escapeHtml(receipt.hypothesis?.plannedChange ?? "")}</p></div><span class="track"><i style="left:${percent(((end - delta - low) / span) * 100)};width:${percent((delta / span) * 100)}"></i></span><b>${formatChange(delta)}</b></li>`).join("");
  return `<ol class="waterfall">${rows}</ol><p class="ends"><span>Baseline ${formatScore(baselineScore)}</span><span>Best ${formatScore(steps.at(-1)?.end)}</span></p>`;
}

export interface TimelineEntry {
  label: string;
  startedAt: string;
  finishedAt: string;
  outcome: string;
}

function hourTicks(start: number, finish: number): number[] {
  const hour = 3_600_000;
  const hours = (finish - start) / hour;
  const step = hours > 12 ? 3 : hours > 5 ? 2 : 1;
  const first = new Date(start);
  first.setMinutes(0, 0, 0);
  const ticks: number[] = [];
  for (let tick = first.getTime() + hour; tick < finish; tick += step * hour) ticks.push(tick);
  return ticks;
}

/** Gantt chart: one lane per run, with controller downtime drawn across every lane. */
export function shiftTimelineChart(entries: TimelineEntry[]): string {
  if (entries.length === 0) return empty("No timeline events recorded");
  const valid = entries.map((entry) => ({ ...entry, start: Date.parse(entry.startedAt), finish: Date.parse(entry.finishedAt) })).filter((entry) => Number.isFinite(entry.start) && Number.isFinite(entry.finish));
  if (valid.length === 0) return empty("No valid timeline timestamps recorded");
  const start = Math.min(...valid.map((entry) => entry.start));
  const finish = Math.max(...valid.map((entry) => entry.finish));
  const x = (time: number): number => ((time - start) / Math.max(1, finish - start)) * 100;
  const clock = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit" });
  const place = (entry: { start: number; finish: number }, minimum: string): string => `left:min(${percent(x(entry.start))},100% - ${minimum});width:max(${minimum},${percent(x(entry.finish) - x(entry.start))})`;
  const facts = (entry: { label: string; start: number; finish: number }, label: string): string => escapeHtml(`${entry.label}: ${label}\n${clock.format(entry.start)} to ${clock.format(entry.finish)}`);
  const lanes = valid.filter((entry) => entry.outcome !== "CRASH_RECOVERED").map((entry) => {
    const running = entry.outcome === "IN_PROGRESS";
    return `<li><span>${escapeHtml(entry.label)}</span><span class="lane"><i class="${running ? "running" : resultKind(entry.outcome)}" style="${place(entry, "6px")}" data-tip="${facts(entry, running ? "In progress" : outcomeLabel(entry.outcome))}"></i></span></li>`;
  }).join("");
  const crashes = valid.filter((entry) => entry.outcome === "CRASH_RECOVERED").map((entry) => `<i class="crash" style="${place(entry, "4px")}" data-tip="${facts(entry, "Controller down, then recovered")}"></i>`).join("");
  const ticks = hourTicks(start, finish).map((tick) => `<span style="left:${percent(x(tick))}">${x(tick) > 91 ? "" : clock.format(tick)}</span>`).join("");
  return `<div class="gantt" role="group" aria-label="When each run was active"><div class="hours">${ticks}</div><div class="down">${crashes}</div><ol>${lanes}</ol></div>${crashes ? `<p class="legend"><span><i class="key box crash"></i>Controller down</span></p>` : ""}`;
}

export function runReason(receipt: RunReceipt): string {
  return escapeHtml(explainRun(receipt));
}
