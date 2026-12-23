/** How the night learned: which run's result led to which next idea, from recorded `basedOnRuns` links only. */
import type { RunReceipt } from "../types.ts";
import { statusMark } from "./charts.ts";
import { explainRun, outcomeLabel, resultKind, runTitle } from "./describe.ts";
import { escapeHtml } from "./plot.ts";

export interface IdeaNode {
  receipt: RunReceipt;
  /** Other recorded sources, besides the one this node is drawn under. */
  also: string[];
  children: IdeaNode[];
}

function sourcesOf(receipt: RunReceipt): string[] {
  return receipt.hypothesis?.basedOnRuns ?? [];
}

/** A run hangs under its first recorded source that started before it, which also rules out cycles. */
export function ideaTree(receipts: RunReceipt[]): IdeaNode[] {
  const ordered = [...receipts].sort((a, b) => a.startedAt.localeCompare(b.startedAt));
  const nodes = new Map<string, IdeaNode>();
  const roots: IdeaNode[] = [];
  for (const receipt of ordered) {
    const sources = sourcesOf(receipt);
    const parentId = sources.find((runId) => nodes.has(runId));
    const node: IdeaNode = { receipt, also: sources.filter((runId) => runId !== parentId), children: [] };
    const parent = parentId === undefined ? undefined : nodes.get(parentId);
    if (parent) parent.children.push(node);
    else roots.push(node);
    nodes.set(receipt.runId, node);
  }
  return roots;
}

/** Nothing to tell when every idea came from the baseline or from nowhere. */
export function hasLearning(receipts: RunReceipt[]): boolean {
  const baselines = new Set(["run-000", ...receipts.filter((receipt) => receipt.outcome === "BASELINE").map((receipt) => receipt.runId)]);
  return receipts.some((receipt) => sourcesOf(receipt).some((runId) => !baselines.has(runId)));
}

export function alsoText(node: IdeaNode, isChild: boolean): string {
  if (node.also.length === 0) return "";
  return `${isChild ? "Also drew on" : "Drew on"} ${node.also.join(", ")}.`;
}

function mark(receipt: RunReceipt): string {
  return `<svg class="mark" viewBox="0 0 16 16" aria-hidden="true">${statusMark(resultKind(receipt.outcome), 8, 8)}</svg>`;
}

/** Escape text and keep any run id in it from wrapping at its hyphen. */
function keepRunIds(text: string): string {
  return escapeHtml(text).replace(/\brun-\d+/g, '<span class="run-id">$&</span>');
}

function idea(node: IdeaNode, isChild: boolean): string {
  const { receipt } = node;
  const also = alsoText(node, isChild);
  const sources = also ? ` ${keepRunIds(also)}` : "";
  const next = node.children.length > 0 ? `<ul>${node.children.map((child) => idea(child, true)).join("")}</ul>` : "";
  return `<li><div class="idea">${mark(receipt)}<h3><a class="run-id" href="#${escapeHtml(receipt.runId)}">${escapeHtml(receipt.runId)}</a> ${keepRunIds(runTitle(receipt))}</h3><p><b>${escapeHtml(outcomeLabel(receipt.outcome))}.</b> ${keepRunIds(explainRun(receipt))}${sources}</p></div>${next}</li>`;
}

export function learningSection(receipts: RunReceipt[]): string {
  if (!hasLearning(receipts)) return "";
  const roots = ideaTree(receipts);
  const chains = roots.filter((node) => node.children.length > 0);
  const single = roots.filter((node) => node.children.length === 0 && node.receipt.outcome !== "BASELINE");
  const alone = single.length > 0 ? `<h3 class="alone">Ideas with no recorded link to another run</h3><ul class="loose">${single.map((node) => idea(node, false)).join("")}</ul>` : "";
  return `<section id="learned"><div class="lead"><h2>How the night learned</h2><p>Each indented idea records that it came from the result above it. Only links written in the receipts are drawn.</p></div><ul class="tree">${chains.map((node) => idea(node, false)).join("")}</ul>${alone}</section>`;
}
