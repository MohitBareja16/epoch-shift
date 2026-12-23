/** Every run, one line each, opening to the planned change, rationale, per-fold change, findings and links. */
import type { RunReceipt } from "../types.ts";
import { statusMark } from "./charts.ts";
import { explainRun, foldsHigher, formatChange, formatScore, outcomeLabel, resultKind, runTitle } from "./describe.ts";
import { escapeHtml, link } from "./plot.ts";
import type { ReceiptRow } from "./render.ts";

interface Context {
  receipts: RunReceipt[];
  trackingLinks: Record<string, string>;
  /** Largest per-fold change of any run, so bars compare across rows. */
  scale: number;
}

/** Fold scores minus those of the best run this candidate was built on. */
export function foldChanges(receipt: RunReceipt, receipts: RunReceipt[]): number[] | null {
  if (receipt.outcome === "BASELINE") return null;
  const base = receipts.find((entry) => entry.runId === (receipt.baseRunId ?? "run-000"))?.metrics?.foldScores;
  const folds = receipt.metrics?.foldScores;
  if (!base || !folds || base.length !== folds.length) return null;
  return folds.map((score, index) => score - (base[index] ?? score));
}

function foldBars(changes: number[] | null, scale: number): string {
  if (!changes) return `<p class="note">No fold scores to compare.</p>`;
  const bars = changes.map((change, index) => {
    const width = ((Math.abs(change) / scale) * 50).toFixed(2);
    const side = change < 0 ? "down" : "up";
    return `<li><span>Fold ${index + 1}</span><span class="diverge"><i class="${side}" style="width:${width}%"></i></span><b>${formatChange(change)}</b></li>`;
  }).join("");
  return `<ol class="folds">${bars}</ol>`;
}

function findings(receipt: RunReceipt): string {
  const gate = receipt.sonarGate;
  if (!gate) return "<p>SonarQube did not check this run.</p>";
  const items = (gate.failedConditions ?? []).map((item) => `<li>${escapeHtml(item)}</li>`).join("");
  const list = items ? `<ul>${items}</ul>` : "<p>No findings recorded.</p>";
  return `<p>Gate status: ${escapeHtml(gate.status)}</p>${list}`;
}

function links(row: ReceiptRow, receipt: RunReceipt, trackingLinks: Record<string, string>): string {
  const dashboard = receipt.sonarGate?.status === "SKIPPED" ? null : receipt.sonarGate?.dashboardUrl ?? null;
  return [link(receipt.draftPrUrl, "Draft PR"), link(dashboard, "SonarQube"), link(trackingLinks[`${receipt.shiftId}-${receipt.runId}`] ?? null, "W&B"), `<a href="receipts/${encodeURIComponent(row.file)}">Receipt</a>`].filter(Boolean).join(" · ");
}

function details(row: ReceiptRow, receipt: RunReceipt, context: Context): string {
  const hypothesis = receipt.hypothesis;
  const learned = hypothesis?.basedOnRuns ?? [];
  const retry = receipt.attempt > 0 ? ` Finished on attempt ${receipt.attempt + 1}.` : "";
  const source = learned.length > 0 ? ` Idea came from ${learned.join(", ")}.` : "";
  const ending = `${explainRun(receipt)}${retry}${source}`;
  return `<div class="more"><div><h4>${escapeHtml(runTitle(receipt))}</h4><p>${escapeHtml(ending)}</p><h4>Planned change</h4><p>${escapeHtml(hypothesis?.plannedChange || "None recorded.")}</p><h4>Rationale</h4><p>${escapeHtml(hypothesis?.rationale || "None recorded.")}</p></div><div><h4>Change per fold, against the best run at the time</h4>${foldBars(foldChanges(receipt, context.receipts), context.scale)}<h4>SonarQube findings</h4>${findings(receipt)}<p class="links">${links(row, receipt, context.trackingLinks)}</p></div></div>`;
}

function cell(label: string, value: string, extra = ""): string {
  return `<span class="n ${extra}"><small>${label}</small>${value}</span>`;
}

function runRow(row: ReceiptRow, context: Context): string {
  const receipt = row.receipt;
  if (!receipt) return `<li class="warn">${escapeHtml(row.file)}: MISSING/CORRUPT RECEIPT</li>`;
  const kind = resultKind(receipt.outcome);
  const folds = foldsHigher(receipt, context.receipts);
  const gap = receipt.metrics ? receipt.metrics.trainScore - receipt.metrics.cvScore : null;
  const change = kind === "baseline" ? "—" : formatChange(receipt.deltaFromBest);
  const summary = [
    `<span class="id">${escapeHtml(receipt.runId)}</span>`,
    `<span class="what"><b>${escapeHtml(runTitle(receipt))}</b><span>${escapeHtml(explainRun(receipt))}</span></span>`,
    `<span class="chip"><svg class="mark" viewBox="0 0 16 16" aria-hidden="true">${statusMark(kind, 8, 8)}</svg>${escapeHtml(outcomeLabel(receipt.outcome))}</span>`,
    cell("Score", formatScore(receipt.metrics?.cvScore)),
    cell("Change", change, kind === "accepted" ? "up" : ""),
    cell("Gap", gap === null ? "—" : gap.toFixed(3)),
    cell("Folds up", folds ? `${folds.higher} of ${folds.total}` : "—"),
  ].join("");
  return `<li id="${escapeHtml(receipt.runId)}" data-kind="${kind}"><details><summary class="row">${summary}</summary>${details(row, receipt, context)}</details></li>`;
}

function filters(receipts: RunReceipt[]): string {
  const count = (kind: string): number => receipts.filter((receipt) => resultKind(receipt.outcome) === kind).length;
  const options: Array<[string, string, number]> = [["all", "All", receipts.length], ["accepted", "Accepted", count("accepted")], ["no-gain", "No gain", count("no-gain")], ["blocked", "Blocked", count("blocked")]];
  return options.map(([value, label, size]) => `<label><input type="radio" name="kind" value="${value}"${value === "all" ? " checked" : ""}>${label} ${size}</label>`).join("");
}

export function leaderboardSection(rows: ReceiptRow[], receipts: RunReceipt[], trackingLinks: Record<string, string>): string {
  if (rows.length === 0) return `<section id="experiments"><h2>Experiment leaderboard</h2><p>No receipts found.</p></section>`;
  const scale = Math.max(1e-9, ...receipts.flatMap((receipt) => foldChanges(receipt, receipts)?.map(Math.abs) ?? []));
  const context = { receipts, trackingLinks, scale };
  const head = ["Run", "What was tried, and why it ended so", "Result", "Score", "Change", "Gap", "Folds up"].map((name) => `<span>${name}</span>`).join("");
  return `<section id="experiments"><div class="lead"><h2>Experiment leaderboard</h2><p>Open a run for the planned change, rationale, folds and findings.</p></div><fieldset class="filters" aria-label="Filter runs">${filters(receipts)}</fieldset><div class="board"><div class="row head" aria-hidden="true">${head}</div><ol class="runs">${rows.map((row) => runRow(row, context)).join("")}</ol></div><p class="note">Change is measured against the best run at that time. Gap is train minus validation score.</p></section>`;
}
