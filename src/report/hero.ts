/**
 * The night sky hero: headline, four figures, and the best-so-far staircase drawn over real clock time.
 *
 * The sky runs from deep blue (shift start) to a warm dawn (shift end). The brightest colour is the dawn end,
 * #9a5434 (relative luminance 0.135), so every text colour is checked against it (WCAG AA needs 4.5:1):
 *   #ffffff headline and figures: 5.7:1
 *   #eef0f8 secondary text, hour labels and chart notes: 5.0:1
 *   #d6f7da the score gain: 4.9:1
 * Against the deep blue start, #0a1230, all three are above 14:1. Run marks sit on a #0a1230 disc and the
 * staircase has a #0a1230 casing, so their series colours never have to be read against the dawn itself.
 */
import type { RunReceipt } from "../types.ts";
import { legend, statusMark } from "./charts.ts";
import { duration, formatChange, formatScore, headline, outcomeLabel, plural, resultKind, runTitle, tally } from "./describe.ts";
import { empty, escapeHtml, link } from "./plot.ts";

export interface HeroInput {
  receipts: RunReceipt[];
  baselineScore: number | null;
  bestScore: number | null;
  bestDelta: number | null;
  startedAt: string | null;
  finishedAt: string | null;
  totalHours: number;
  accepted: number;
  gatePassed: number;
  gateBlocked: number;
  recoveries: number;
  interval: [number, number] | null;
  crashes: Array<{ startedAt: string; finishedAt: string }>;
  caveat: string;
  wandbUrl: string | null;
}

interface Size {
  name: "wide" | "narrow";
  height: number;
  maxTicks: number;
}

interface Scale {
  x: (time: number) => number;
  y: (score: number) => number;
  start: number;
  end: number;
  height: number;
}

const SIZES: Size[] = [{ name: "wide", height: 320, maxTicks: 9 }, { name: "narrow", height: 300, maxTicks: 4 }];
const TICK_MINUTES = [1, 5, 10, 15, 30, 60, 120, 180, 360, 720, 1440];
const MINUTE = 60_000;
/** Stars stay in the dark first part of the sky: x in percent, y in pixels, radius. */
const STARS: Array<[number, number, number]> = [[3, 22, 1], [8, 64, 0.8], [13, 34, 1.3], [19, 96, 0.8], [24, 18, 0.9], [31, 58, 1.1], [37, 28, 0.7], [11, 130, 0.7]];

const clockFormat = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit" });
const at = (value: number): string => `${Math.round(value * 100) / 100}`;
const across = (value: number): string => `${at(value)}%`;

export function crashLabel(crash: { startedAt: string; finishedAt: string }): [string, string] {
  return [`Controller stopped ${clockFormat.format(Date.parse(crash.startedAt))},`, `resumed ${clockFormat.format(Date.parse(crash.finishedAt))}`];
}

function scoreOf(receipt: RunReceipt): number | null {
  const score = receipt.metrics?.cvScore;
  return typeof score === "number" && Number.isFinite(score) ? score : null;
}

function scaleFor(input: HeroInput, height: number): Scale {
  const times = [...input.receipts.flatMap((receipt) => [receipt.startedAt, receipt.finishedAt]), ...input.crashes.flatMap((crash) => [crash.startedAt, crash.finishedAt])].map((value) => Date.parse(value)).filter(Number.isFinite);
  const start = times.length > 0 ? Math.min(...times) : 0;
  const end = times.length > 0 ? Math.max(...times) : 1;
  const scores = [...input.receipts.flatMap((receipt) => scoreOf(receipt) ?? []), ...(input.baselineScore === null ? [] : [input.baselineScore])];
  const least = scores.length > 0 ? Math.min(...scores) : 0;
  const most = scores.length > 0 ? Math.max(...scores) : 1;
  const pad = (most - least) * 0.06 || 0.01;
  const top = 76;
  const bottom = height - 58;
  return {
    start, end, height,
    x: (time) => 2 + (95 * (time - start)) / Math.max(1, end - start),
    y: (score) => bottom - ((score - least + pad) / (most - least + 2 * pad)) * (bottom - top),
  };
}

function timeAxis(scale: Scale, maxTicks: number): string {
  const span = (scale.end - scale.start) / MINUTE;
  const step = (TICK_MINUTES.find((minutes) => span / minutes <= maxTicks) ?? 1440) * MINUTE;
  const midnight = new Date(scale.start);
  midnight.setHours(0, 0, 0, 0);
  const ticks: string[] = [];
  for (let tick = midnight.getTime() + Math.ceil((scale.start - midnight.getTime()) / step) * step; tick <= scale.end; tick += step) {
    const x = across(scale.x(tick));
    ticks.push(`<line class="tick" x1="${x}" x2="${x}" y1="${scale.height - 30}" y2="${scale.height - 24}"/><text class="hour" x="${x}" y="${scale.height - 6}" text-anchor="middle">${clockFormat.format(tick)}</text>`);
  }
  return `<line class="horizon" x1="0" x2="100%" y1="${scale.height - 30}" y2="${scale.height - 30}"/>${ticks.join("")}`;
}

/** Best score so far: it starts at the baseline and only rises when a run is accepted. */
function staircase(input: HeroInput, scale: Scale): string {
  const rises = input.receipts
    .filter((receipt) => ["baseline", "accepted"].includes(resultKind(receipt.outcome)))
    .flatMap((receipt) => {
      const score = scoreOf(receipt);
      return score === null ? [] : [{ time: Date.parse(receipt.finishedAt), score }];
    })
    .sort((a, b) => a.time - b.time);
  const segments = rises.flatMap((step, index) => {
    const next = rises[index + 1];
    const level = at(scale.y(step.score));
    const from = across(scale.x(step.time));
    const to = across(next ? scale.x(next.time) : 98);
    const flat = `x1="${from}" x2="${next ? to : "99%"}" y1="${level}" y2="${level}"`;
    return next ? [flat, `x1="${to}" x2="${to}" y1="${level}" y2="${at(scale.y(next.score))}"`] : [flat];
  });
  return ["casing", "stair"].map((name) => segments.map((segment) => `<line class="${name}" ${segment}/>`).join("")).join("");
}

function baselineLine(input: HeroInput, scale: Scale): string {
  if (input.baselineScore === null) return "";
  const y = scale.y(input.baselineScore);
  return `<line class="baseline-line" stroke-dasharray="6 5" x1="0" x2="100%" y1="${at(y)}" y2="${at(y)}"/>`;
}

function bestLabel(input: HeroInput, scale: Scale): string {
  if (input.bestScore === null || input.bestScore === input.baselineScore) return "";
  return `<text class="best-label" x="99%" y="${at(scale.y(input.bestScore) - 18)}" text-anchor="end">Best ${formatScore(input.bestScore)}</text>`;
}

function crashBreak(crash: { startedAt: string; finishedAt: string }, index: number, scale: Scale, size: Size): string {
  const from = scale.x(Date.parse(crash.startedAt));
  const to = scale.x(Date.parse(crash.finishedAt));
  const width = Math.max(1.6, to - from);
  const left = (from + to) / 2 - width / 2;
  const [first, second] = crashLabel(crash);
  const onRight = left > 50;
  const x = across(onRight ? left + width : left);
  const anchor = onRight ? "end" : "start";
  const narrow = size.name === "narrow";
  const y = 16 + index * (narrow ? 34 : 18);
  const stacked = `<tspan x="${x}">${first}</tspan><tspan x="${x}" dy="17">${second}</tspan>`;
  const words = narrow ? stacked : `${first} ${second}`;
  const edges = [left, left + width].map((edge) => `<line class="break-edge" stroke-dasharray="3 3" x1="${across(edge)}" x2="${across(edge)}" y1="${narrow ? y + 24 : y + 8}" y2="${scale.height - 30}"/>`).join("");
  const whole = `${first} ${second}`;
  return `<g class="break" data-tip="${escapeHtml(whole)}"><rect x="${across(left)}" width="${across(width)}" y="${narrow ? y + 24 : y + 8}" height="${scale.height - y - (narrow ? 54 : 38)}"/>${edges}<text x="${x}" y="${y}" text-anchor="${anchor}">${words}</text></g>`;
}

function runMark(receipt: RunReceipt, input: HeroInput, scale: Scale): string {
  const kind = resultKind(receipt.outcome);
  const score = scoreOf(receipt);
  const finished = Date.parse(receipt.finishedAt);
  if (!Number.isFinite(finished)) return "";
  const level = score ?? input.baselineScore;
  const y = level === null ? scale.height - 42 : scale.y(level);
  const change = kind === "baseline" || receipt.deltaFromBest === null ? [] : [`${formatChange(receipt.deltaFromBest)}  against best`];
  const facts = [`${receipt.runId}: ${runTitle(receipt)}`, score === null ? "no valid CV score" : `${formatScore(score)}  CV score`, ...change, `${outcomeLabel(receipt.outcome)}, finished ${clockFormat.format(finished)}`].join("\n");
  return `<a class="point ${kind}" href="#${escapeHtml(receipt.runId)}" data-tip="${escapeHtml(facts)}" aria-label="${escapeHtml(facts.replaceAll("\n", ". "))}"><svg x="${across(scale.x(finished))}" y="${at(y)}" overflow="visible"><circle class="target" r="14"/><circle class="plate" r="10"/>${statusMark(kind, 0, 0)}</svg></a>`;
}

function nightChart(input: HeroInput, size: Size): string {
  const scale = scaleFor(input, size.height);
  const stars = STARS.map(([x, y, r]) => `<circle class="star" cx="${x}%" cy="${y}" r="${r}"/>`).join("");
  const crashes = input.crashes.map((crash, index) => crashBreak(crash, index, scale, size)).join("");
  const marks = input.receipts.map((receipt) => runMark(receipt, input, scale)).join("");
  return `<svg class="night ${size.name}" width="100%" height="${size.height}" role="group" aria-label="Best CV score over the shift">${stars}${timeAxis(scale, size.maxTicks)}${baselineLine(input, scale)}${staircase(input, scale)}${crashes}${marks}${bestLabel(input, scale)}</svg>`;
}

export function shiftWindow(startedAt: string | null, finishedAt: string | null): string {
  if (!startedAt || !finishedAt) return "No run times recorded";
  const start = new Date(startedAt);
  const finish = new Date(finishedAt);
  if (!Number.isFinite(start.getTime()) || !Number.isFinite(finish.getTime())) return "Run times are not readable";
  const day = new Intl.DateTimeFormat("en-GB", { weekday: "long", day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" });
  const zone = new Intl.DateTimeFormat("en-GB", { timeZoneName: "short" }).formatToParts(finish).find((part) => part.type === "timeZoneName")?.value ?? "";
  return `${day.format(start)} to ${day.format(finish)} ${zone}`;
}

function scoreNote(input: HeroInput): string {
  const improved = input.bestDelta !== null && input.bestDelta > 0;
  const change = improved ? `<span class="gain">${formatChange(input.bestDelta)}</span> over baseline` : "Same as the baseline";
  const range = input.interval ? `<br>95% interval ${input.interval[0].toFixed(3)} to ${input.interval[1].toFixed(3)}` : "";
  return `${input.bestScore === null ? "No score recorded" : change}${range}`;
}

function figure(label: string, value: string, note: string): string {
  return `<div><dt>${label}</dt><dd>${value}</dd><dd>${note}</dd></div>`;
}

function figures(input: HeroInput): string {
  const total = input.receipts.filter((receipt) => resultKind(receipt.outcome) !== "baseline").length;
  const many = input.recoveries === 1 ? "crash" : "crashes";
  const crashes = input.recoveries > 0 ? `${input.recoveries} ${many} recovered` : "No crashes";
  const accepted = `${input.accepted} of ${total}`;
  const passed = `${input.gatePassed} passed`;
  const stopped = `${input.gateBlocked} stopped at the gate`;
  const cells = [
    figure("Best CV score", formatScore(input.bestScore), scoreNote(input)),
    figure("Accepted", accepted, total === 1 ? "experiment" : "experiments"),
    figure("SonarQube", passed, stopped),
    figure("Hours unattended", duration(input.totalHours), crashes),
  ].join("");
  return `<dl class="figures">${cells}</dl>`;
}

export function skyHero(input: HeroInput): string {
  const chart = input.receipts.length === 0 ? empty("No experiment runs recorded") : SIZES.map((size) => nightChart(input, size)).join("");
  const baseline = input.baselineScore === null ? "Baseline" : `Baseline ${formatScore(input.baselineScore)}`;
  const runs = input.receipts.length === 0 ? "" : legend(baseline);
  const caveat = input.caveat ? `<p class="caveat">${escapeHtml(input.caveat)}</p>` : "";
  const counted = plural(input.receipts.length, "run");
  return `<section class="sky wrap" id="overview"><p class="when">${escapeHtml(shiftWindow(input.startedAt, input.finishedAt))}</p><h1>${escapeHtml(headline(input.receipts, input.baselineScore, input.bestScore))}</h1><p class="sum">${escapeHtml(tally(input.receipts))} ${link(input.wandbUrl, "Open in W&B")}</p>${figures(input)}<div aria-label="${counted} across the shift" role="group">${chart}</div>${runs}${caveat}</section>`;
}
