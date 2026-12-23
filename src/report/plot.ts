/** Small server-side SVG plotting kit: scales, axes, lines, and hover strips. No runtime dependencies. */

export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" })[character] ?? character);
}

/** A link for http(s) addresses only; anything else renders nothing. */
export function link(url: string | null, label: string, className = ""): string {
  if (!url || !/^https?:\/\//.test(url)) return "";
  const style = className ? ` class="${className}"` : "";
  return `<a${style} href="${escapeHtml(url)}">${escapeHtml(label)}</a>`;
}

export function empty(message: string): string {
  return `<p class="empty">${escapeHtml(message)}</p>`;
}

/** Round, evenly spaced tick values covering the range. */
export function niceTicks(low: number, high: number, count = 4): number[] {
  const span = high - low || Math.abs(high) || 1;
  const rough = span / count;
  const power = 10 ** Math.floor(Math.log10(rough));
  const step = ([1, 2, 2.5, 5, 10].find((factor) => factor * power >= rough) ?? 10) * power;
  const ticks: number[] = [];
  for (let index = Math.ceil(low / step - 1e-9); index * step <= high + step * 1e-6; index += 1) ticks.push(Number((index * step).toPrecision(12)));
  return ticks;
}

export interface Axis {
  low: number;
  high: number;
  ticks: number[];
  format: (value: number) => string;
  title?: string;
}

export interface Frame {
  width: number;
  height: number;
  left: number;
  right: number;
  top: number;
  bottom: number;
  x: (value: number) => number;
  y: (value: number) => number;
  axes: string;
}

const n = (value: number): string => String(Math.round(value * 100) / 100);

export function decimals(ticks: number[]): number {
  return Math.max(0, ...ticks.map((tick) => (String(tick).split(".")[1] ?? "").length));
}

/** Pad a data range and give it tick labels with just enough decimals. */
export function autoAxis(values: number[], title?: string, count = 4): Axis {
  const low = Math.min(...values);
  const high = Math.max(...values);
  const pad = (high - low || Math.abs(high) * 0.1 || 1) * 0.08;
  const ticks = niceTicks(low - pad, high + pad, count);
  const places = decimals(ticks);
  return { low: low - pad, high: high + pad, ticks, format: (value) => value.toFixed(places), title };
}

export function unitAxis(title: string): Axis {
  return { low: 0, high: 1, ticks: [0, 0.25, 0.5, 0.75, 1], format: (value) => value === 0 || value === 1 ? String(value) : value.toFixed(2), title };
}

export function frame(width: number, height: number, xAxis: Axis, yAxis: Axis): Frame {
  const left = 14 + Math.max(...yAxis.ticks.map((tick) => yAxis.format(tick).length), 2) * 8 + (yAxis.title ? 18 : 0);
  const right = width - 14;
  const top = 14;
  const bottom = height - (xAxis.title ? 46 : 28);
  const x = (value: number): number => left + ((value - xAxis.low) / (xAxis.high - xAxis.low || 1)) * (right - left);
  const y = (value: number): number => bottom - ((value - yAxis.low) / (yAxis.high - yAxis.low || 1)) * (bottom - top);
  const horizontal = yAxis.ticks.map((tick) => `<line class="grid" x1="${n(left)}" x2="${n(right)}" y1="${n(y(tick))}" y2="${n(y(tick))}"/><text x="${n(left - 8)}" y="${n(y(tick) + 5)}" text-anchor="end">${escapeHtml(yAxis.format(tick))}</text>`).join("");
  const vertical = xAxis.ticks.map((tick) => `<text x="${n(x(tick))}" y="${n(bottom + 20)}" text-anchor="middle">${escapeHtml(xAxis.format(tick))}</text>`).join("");
  const titles = `${xAxis.title ? `<text class="axis" x="${n((left + right) / 2)}" y="${height - 6}" text-anchor="middle">${escapeHtml(xAxis.title)}</text>` : ""}${yAxis.title ? `<text class="axis" transform="translate(12 ${n((top + bottom) / 2)}) rotate(-90)" text-anchor="middle">${escapeHtml(yAxis.title)}</text>` : ""}`;
  return { width, height, left, right, top, bottom, x, y, axes: `${horizontal}<line class="zero" x1="${n(left)}" x2="${n(right)}" y1="${n(bottom)}" y2="${n(bottom)}"/>${vertical}${titles}` };
}

export function points(area: Frame, xs: number[], ys: number[]): string {
  return xs.map((value, index) => `${n(area.x(value))},${n(area.y(ys[index] ?? 0))}`).join(" ");
}

export function line(area: Frame, xs: number[], ys: number[], name: string): string {
  return `<polyline class="line ${name}" points="${points(area, xs, ys)}"/>`;
}

export function stepLine(area: Frame, xs: number[], ys: number[], name: string): string {
  const steps = xs.flatMap((value, index) => index === 0 ? [[value, ys[0] ?? 0]] : [[value, ys[index - 1] ?? 0], [value, ys[index] ?? 0]]);
  return line(area, steps.map((step) => step[0] ?? 0), steps.map((step) => step[1] ?? 0), name);
}

export interface HoverSeries {
  label: string;
  name: string;
  ys: number[];
}

/** Invisible full-height strips that reveal a crosshair, dots, and one readout listing every series. */
export function hoverStrips(area: Frame, xs: number[], series: HoverSeries[], heading: (x: number) => string, format: (y: number) => string): string {
  return xs.map((value, index) => {
    const here = area.x(value);
    const before = index === 0 ? area.left : (area.x(xs[index - 1] ?? value) + here) / 2;
    const after = index === xs.length - 1 ? area.right : (area.x(xs[index + 1] ?? value) + here) / 2;
    const text = [heading(value), ...series.map((entry) => `${format(entry.ys[index] ?? 0)}  ${entry.label}`)].join("\n");
    const dots = series.map((entry) => `<circle class="dot ${entry.name}" cx="${n(here)}" cy="${n(area.y(entry.ys[index] ?? 0))}" r="4"/>`).join("");
    return `<g class="hit" data-tip="${escapeHtml(text)}"><rect x="${n(before)}" y="${n(area.top)}" width="${n(Math.max(1, after - before))}" height="${n(area.bottom - area.top)}"/><line x1="${n(here)}" x2="${n(here)}" y1="${n(area.top)}" y2="${n(area.bottom)}"/>${dots}</g>`;
  }).join("");
}

export function svg(area: Frame, label: string, body: string, className = ""): string {
  return `<svg class="chart ${className}" viewBox="0 0 ${area.width} ${area.height}" style="max-width:${Math.round(area.width * 1.25)}px" role="group" aria-label="${escapeHtml(label)}">${area.axes}${body}</svg>`;
}

export function key(entries: Array<{ name: string; label: string; shape?: "line" | "box" }>): string {
  return `<p class="legend">${entries.map((entry) => `<span><i class="key ${entry.shape ?? "line"} ${entry.name}"></i>${escapeHtml(entry.label)}</span>`).join("")}</p>`;
}
