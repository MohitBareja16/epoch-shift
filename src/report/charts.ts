import type { RunReceipt } from "../types.ts";
import { explainRun, formatScore, outcomeLabel, resultKind, runTitle } from "./describe.ts";

export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" })[character] ?? character);
}

function empty(message: string): string {
  return `<p class="empty">${escapeHtml(message)}</p>`;
}

function shortId(runId: string): string {
  return runId.replace(/^run-0*(?=\d)/, "");
}

function percent(value: number): string {
  return `${value.toFixed(2)}%`;
}

export function legend(): string {
  return `<p class="legend"><span><i class="mark accepted"></i>Accepted</span><span><i class="mark no-gain"></i>No gain</span><span><i class="mark blocked"></i>Blocked</span></p>`;
}

/** Best-so-far step line with one mark per run. Text is HTML so it stays readable on a phone. */
export function cvProgressionChart(receipts: RunReceipt[], baselineScore: number | null): string {
  if (receipts.length === 0) return empty("No experiment runs recorded");
  const scoreOf = (receipt: RunReceipt): number | null => receipt.metrics && Number.isFinite(receipt.metrics.cvScore) ? receipt.metrics.cvScore : null;
  const values = [...receipts.flatMap((receipt) => scoreOf(receipt) ?? []), ...(baselineScore === null ? [] : [baselineScore])];
  const low = values.length > 0 ? Math.min(...values) : 0;
  const high = values.length > 0 ? Math.max(...values) : 1;
  const x = (index: number): number => receipts.length === 1 ? 50 : 4 + (index / (receipts.length - 1)) * 90;
  const y = (value: number): number => high === low ? 45 : 82 - ((value - low) / (high - low)) * 66;
  let best: number | null = null;
  const path: string[] = [];
  const marks = receipts.map((receipt, index) => {
    const score = scoreOf(receipt);
    const kind = resultKind(receipt.outcome);
    if (score !== null && (kind === "baseline" || kind === "accepted")) {
      if (best !== null) path.push(`${x(index)},${y(best)}`);
      best = score;
      path.push(`${x(index)},${y(score)}`);
    }
    const description = `${receipt.runId}: ${runTitle(receipt)}. ${score === null ? "no valid CV score" : formatScore(score)}. ${outcomeLabel(receipt.outcome)}`;
    const value = score !== null && (kind === "baseline" || kind === "accepted") ? `<b>${formatScore(score)}</b>` : "";
    return `<a class="point ${kind}" href="#${escapeHtml(receipt.runId)}" style="left:${percent(x(index))};top:${percent(score === null ? 94 : y(score))}" title="${escapeHtml(description)}" aria-label="${escapeHtml(description)}"><i class="mark ${kind}"></i>${value}</a><span class="tick" style="left:${percent(x(index))}">${escapeHtml(shortId(receipt.runId))}</span>`;
  }).join("");
  if (best !== null) path.push(`100,${y(best)}`);
  const baseline = baselineScore === null ? "" : `<line class="base" x1="0" x2="100" y1="${y(baselineScore)}" y2="${y(baselineScore)}" vector-effect="non-scaling-stroke" stroke-dasharray="5 5"/>`;
  return `<figure class="progress"><div class="plot"><svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">${baseline}<polyline class="best" points="${path.join(" ")}" vector-effect="non-scaling-stroke"/></svg>${marks}</div><figcaption>Cross-validated score by run number. The line is the best accepted score so far; marks on the bottom edge have no score.</figcaption></figure>`;
}

/** Train and validation score on one shared track per run; the distance between them is the overfit gap. */
export function trainValidationGapChart(receipts: RunReceipt[]): string {
  const rows = receipts.flatMap((receipt) => receipt.metrics && Number.isFinite(receipt.metrics.trainScore) && Number.isFinite(receipt.metrics.cvScore) ? [{ receipt, train: receipt.metrics.trainScore, cv: receipt.metrics.cvScore }] : []);
  if (rows.length === 0) return empty(receipts.length === 0 ? "No experiment runs recorded" : "No valid train/validation pairs recorded");
  const all = rows.flatMap((row) => [row.train, row.cv]);
  const low = Math.min(...all);
  const span = Math.max(...all) - low || 1;
  const x = (value: number): number => 3 + ((value - low) / span) * 94;
  const bars = rows.map(({ receipt, train, cv }) => {
    const left = Math.min(x(train), x(cv));
    return `<li title="${escapeHtml(`${receipt.runId}: validation ${formatScore(cv)}, train ${formatScore(train)}`)}"><span>${escapeHtml(receipt.runId)}</span><span class="track"><i class="span" style="left:${percent(left)};width:${percent(Math.abs(x(train) - x(cv)))}"></i><i class="end cv" style="left:${percent(x(cv))}"></i><i class="end train" style="left:${percent(x(train))}"></i></span><b>${(train - cv).toFixed(3)}</b></li>`;
  }).join("");
  return `<p class="legend"><span><i class="end cv"></i>Validation</span><span><i class="end train"></i>Train</span><span>Number: gap</span></p><ol class="gaps" aria-label="Train vs. validation gap">${bars}</ol>`;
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

export function shiftTimelineChart(entries: TimelineEntry[]): string {
  if (entries.length === 0) return empty("No timeline events recorded");
  const valid = entries.map((entry) => ({ ...entry, start: Date.parse(entry.startedAt), finish: Date.parse(entry.finishedAt) })).filter((entry) => Number.isFinite(entry.start) && Number.isFinite(entry.finish));
  if (valid.length === 0) return empty("No valid timeline timestamps recorded");
  const start = Math.min(...valid.map((entry) => entry.start));
  const finish = Math.max(...valid.map((entry) => entry.finish));
  const x = (time: number): number => ((time - start) / Math.max(1, finish - start)) * 100;
  const clock = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit" });
  const bars = valid.map((entry) => {
    const crash = entry.outcome === "CRASH_RECOVERED";
    const kind = crash ? "crash" : entry.outcome === "IN_PROGRESS" ? "running" : resultKind(entry.outcome);
    const label = crash ? "Controller down, then recovered" : entry.outcome === "IN_PROGRESS" ? "In progress" : outcomeLabel(entry.outcome);
    return `<i class="${kind}" style="left:${percent(x(entry.start))};width:max(5px,${percent(x(entry.finish) - x(entry.start))})" title="${escapeHtml(`${entry.label}: ${label}, ${clock.format(entry.start)} to ${clock.format(entry.finish)}`)}"></i>`;
  }).join("");
  const ticks = hourTicks(start, finish).map((tick) => `<span style="left:${percent(x(tick))}">${clock.format(tick)}</span>`).join("");
  return `<div class="night" role="img" aria-label="When each run was active"><div class="lane">${bars}</div><div class="hours">${ticks}</div></div>`;
}

export function runReason(receipt: RunReceipt): string {
  return escapeHtml(explainRun(receipt));
}
