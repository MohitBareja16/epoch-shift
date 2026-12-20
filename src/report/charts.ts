import type { RunReceipt } from "../types.ts";

const WIDTH = 820;
const HEIGHT = 300;
const COLORS: Record<string, string> = { READY_FOR_REVIEW: "#35d07f", DISCARDED_NO_GAIN: "#8b93a7" };

function escapeXml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&apos;" })[character] ?? character);
}

function statusColor(outcome: string): string {
  return COLORS[outcome] ?? "#f06b6b";
}

function shell(title: string, body: string): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${WIDTH} ${HEIGHT}" role="img" aria-label="${escapeXml(title)}"><title>${escapeXml(title)}</title><rect width="100%" height="100%" rx="12" fill="#151b27"/><text x="24" y="32" fill="#f2f5fb" font-size="16" font-family="system-ui">${escapeXml(title)}</text>${body}</svg>`;
}

function emptyMessage(message: string): string {
  return `<text x="410" y="158" text-anchor="middle" fill="#a8b1c2" font-size="14" font-family="system-ui">${escapeXml(message)}</text>`;
}

export function cvProgressionChart(receipts: RunReceipt[], baselineScore: number | null): string {
  if (receipts.length === 0) return shell("CV Score Progression", emptyMessage("No experiment runs recorded"));
  const validScores = receipts.flatMap((receipt, index) => receipt.metrics && Number.isFinite(receipt.metrics.cvScore) ? [{ receipt, index, score: receipt.metrics.cvScore }] : []);
  const values = [...validScores.map((entry) => entry.score), ...(baselineScore === null ? [] : [baselineScore])];
  const low = values.length ? Math.min(...values) : 0;
  const high = values.length ? Math.max(...values) : 1;
  const range = high - low || 1;
  const x = (index: number): number => 64 + (receipts.length === 1 ? 0 : (index / (receipts.length - 1)) * 690);
  const y = (value: number): number => 245 - ((value - low) / range) * 175;
  const points = validScores.map((entry) => `${x(entry.index)},${y(entry.score)}`).join(" ");
  const baseline = baselineScore === null ? "" : `<line x1="50" x2="770" y1="${y(baselineScore)}" y2="${y(baselineScore)}" stroke="#aab3c4" stroke-width="2" stroke-dasharray="8 6"><title>Baseline CV score: ${baselineScore}</title></line>`;
  const line = validScores.length > 1 ? `<polyline points="${points}" fill="none" stroke="#66b4ff" stroke-width="2"/>` : "";
  const markers = receipts.map((receipt, index) => {
    const score = receipt.metrics && Number.isFinite(receipt.metrics.cvScore) ? receipt.metrics.cvScore : null;
    const color = statusColor(receipt.outcome);
    const pointY = score === null ? 260 : y(score);
    const label = score === null ? "no valid CV score" : score.toFixed(5);
    return `<circle cx="${x(index)}" cy="${pointY}" r="6" fill="${color}" stroke="#151b27" stroke-width="2"><title>${escapeXml(receipt.runId)}: ${label} (${escapeXml(receipt.outcome)})</title></circle>`;
  }).join("");
  return shell("CV Score Progression", `${baseline}${line}${markers}<text x="50" y="275" fill="#a8b1c2" font-size="11">${escapeXml(receipts[0]?.runId ?? "")}</text><text x="770" y="275" text-anchor="end" fill="#a8b1c2" font-size="11">${escapeXml(receipts[receipts.length - 1]?.runId ?? "")}</text>`);
}

export function trainValidationGapChart(receipts: RunReceipt[]): string {
  const rows = receipts.filter((receipt) => receipt.metrics && Number.isFinite(receipt.metrics.trainScore) && Number.isFinite(receipt.metrics.cvScore));
  if (rows.length === 0) return shell("Train vs. Validation Gap", emptyMessage(receipts.length === 0 ? "No experiment runs recorded" : "No valid train/validation pairs recorded"));
  const count = Math.min(rows.length, 6);
  const shown = rows.slice(-count);
  const width = 700 / count;
  const maxValue = Math.max(1, ...shown.flatMap((row) => [row.metrics?.trainScore ?? 0, row.metrics?.cvScore ?? 0]));
  const bars = shown.map((receipt, index) => {
    const metrics = receipt.metrics;
    if (!metrics) return "";
    const baseX = 60 + index * width;
    const trainHeight = (metrics.trainScore / maxValue) * 175;
    const cvHeight = (metrics.cvScore / maxValue) * 175;
    const gap = metrics.trainScore - metrics.cvScore;
    return `<rect x="${baseX}" y="${245 - trainHeight}" width="20" height="${trainHeight}" fill="#b57aff"><title>${escapeXml(receipt.runId)} train score ${metrics.trainScore.toFixed(5)}</title></rect><rect x="${baseX + 25}" y="${245 - cvHeight}" width="20" height="${cvHeight}" fill="#66b4ff"><title>${escapeXml(receipt.runId)} validation score ${metrics.cvScore.toFixed(5)}; gap ${gap.toFixed(5)}</title></rect><text x="${baseX + 22}" y="265" text-anchor="middle" fill="#a8b1c2" font-size="10">${escapeXml(receipt.runId)}</text>`;
  }).join("");
  return shell("Train vs. Validation Gap", `<rect x="560" y="54" width="10" height="10" fill="#b57aff"/><text x="576" y="63" fill="#dbe2ef" font-size="11">Train</text><rect x="630" y="54" width="10" height="10" fill="#66b4ff"/><text x="646" y="63" fill="#dbe2ef" font-size="11">Validation</text>${bars}`);
}

export interface TimelineEntry {
  label: string;
  startedAt: string;
  finishedAt: string;
  outcome: string;
}

export function shiftTimelineChart(entries: TimelineEntry[]): string {
  if (entries.length === 0) return shell("Shift Timeline & Status Breakdown", emptyMessage("No timeline events recorded"));
  const valid = entries.map((entry) => ({ ...entry, start: Date.parse(entry.startedAt), finish: Date.parse(entry.finishedAt) })).filter((entry) => Number.isFinite(entry.start) && Number.isFinite(entry.finish));
  if (valid.length === 0) return shell("Shift Timeline & Status Breakdown", emptyMessage("No valid timeline timestamps recorded"));
  const start = Math.min(...valid.map((entry) => entry.start));
  const finish = Math.max(...valid.map((entry) => entry.finish));
  const span = Math.max(1, finish - start);
  const bars = valid.map((entry, index) => {
    const left = 52 + ((entry.start - start) / span) * 716;
    const width = Math.max(4, ((entry.finish - entry.start) / span) * 716);
    const y = 60 + index * Math.min(30, 170 / Math.max(1, valid.length));
    return `<rect x="${left}" y="${y}" width="${width}" height="18" rx="4" fill="${statusColor(entry.outcome)}"><title>${escapeXml(entry.label)} — ${escapeXml(entry.outcome)} — ${escapeXml(entry.startedAt)} to ${escapeXml(entry.finishedAt)}</title></rect><text x="50" y="${y + 14}" text-anchor="end" fill="#a8b1c2" font-size="10">${escapeXml(entry.label)}</text>`;
  }).join("");
  const breakdown = new Map<string, number>();
  for (const entry of valid) breakdown.set(entry.outcome, (breakdown.get(entry.outcome) ?? 0) + 1);
  const legend = [...breakdown].map(([outcome, count], index) => `<text x="${52 + index * 165}" y="270" fill="${statusColor(outcome)}" font-size="11">${escapeXml(outcome)}: ${count}</text>`).join("");
  return shell("Shift Timeline & Status Breakdown", `${bars}${legend}`);
}
