/** The Markdown report: same order and the same facts as the page. */
import type { MorningBrief } from "../crew/morning-editor.ts";
import type { RunReceipt } from "../types.ts";
import { auditRows } from "./audit.ts";
import type { TimelineEntry } from "./charts.ts";
import { bestLineage, duration, explainRun, foldsHigher, formatChange, formatScore, headline, morningActions, outcomeLabel, resultKind, runTitle, tally } from "./describe.ts";
import type { Diagnostics } from "./diagnostics.ts";
import { checkedText, failureGroups, NO_FAILURES, type FailureInput } from "./failures.ts";
import { crashLabel } from "./hero.ts";
import { alsoText, hasLearning, ideaTree, type IdeaNode } from "./learning.ts";
import type { ReceiptRow, ReportStats } from "./render.ts";

export interface MarkdownInput {
  rows: ReceiptRow[];
  receipts: RunReceipt[];
  timeline: TimelineEntry[];
  stats: ReportStats;
  brief: MorningBrief;
  caveat: string;
  corruptLines: number;
  demo: boolean;
  diagnostics: { best: Diagnostics | null };
}

/** Keep recorded text on one line and stop it from becoming markup. */
function plain(text: string): string {
  return text.replaceAll("<", "&lt;").replace(/\s+/g, " ");
}

function markdownCell(text: string): string {
  return plain(text).replaceAll("|", "\\|");
}

function overview({ receipts, stats, diagnostics, timeline }: MarkdownInput): string[] {
  const interval = diagnostics.best?.cvInterval;
  const range = interval ? `, 95% interval ${interval[0].toFixed(3)} to ${interval[1].toFixed(3)}` : "";
  const total = receipts.filter((receipt) => receipt.outcome !== "BASELINE").length;
  const crashes = timeline.filter((entry) => entry.outcome === "CRASH_RECOVERED").map((entry) => `- ${crashLabel(entry).join(" ")}`);
  return [
    `# ${headline(receipts, stats.baselineScore, stats.bestScore)}`, "",
    `${tally(receipts)} Shift ${stats.shiftId} ran for ${stats.totalHours.toFixed(2)} hours on ${stats.runner}. Crashes recovered: ${stats.recoveries}.`, "",
    `- Best CV score: ${formatScore(stats.bestScore)} (${formatChange(stats.bestDelta)} over baseline${range})`,
    `- Accepted: ${stats.ready} of ${total}`,
    `- SonarQube: ${stats.gatePassed} passed, ${stats.gateBlocked} stopped`,
    `- Hours unattended: ${duration(stats.totalHours)}`,
    ...crashes,
  ];
}

function today({ receipts, brief }: MarkdownInput): string[] {
  const actions = morningActions(receipts, brief).map((action, index) => {
    const pull = action.url && /^https?:\/\//.test(action.url) ? ` [Open draft PR](${action.url})` : "";
    return `${index + 1}. **${plain(action.title)}.** ${plain(action.detail)}${pull}`;
  });
  return ["## Needs you today", ...actions, "", "## Morning brief", brief.narrative.replaceAll("<", "&lt;"), "", "## Next night's queue", ...brief.nextNightQueue.slice(0, 3).map((item) => `- ${plain(item)}`)];
}

function wrong(input: MarkdownInput): string[] {
  const facts: FailureInput = {
    receipts: input.receipts,
    crashes: input.timeline.filter((entry) => entry.outcome === "CRASH_RECOVERED"),
    unreadable: input.rows.filter((row) => !row.receipt).map((row) => row.file),
    corruptLines: input.corruptLines,
    events: input.stats.events,
  };
  const groups = failureGroups(facts);
  if (groups.length === 0) return ["## What went wrong", NO_FAILURES, checkedText(facts)];
  const who = (runId: string | null): string => runId === null ? "" : `${runId}: `;
  const entries = groups.flatMap((group) => [
    `- **${group.title}.** Cost: ${group.cost}. ${plain(group.response)}`,
    ...group.happened.map((item) => `  - ${who(item.runId)}${plain(item.text)}`),
  ]);
  return ["## What went wrong", ...entries];
}

function ideaLines(node: IdeaNode, depth: number): string[] {
  const { receipt } = node;
  const also = alsoText(node, depth > 0);
  const sources = also ? ` ${plain(also)}` : "";
  const line = `${"  ".repeat(depth)}- ${receipt.runId} ${plain(runTitle(receipt))}: ${outcomeLabel(receipt.outcome)}. ${plain(explainRun(receipt))}${sources}`;
  return [line, ...node.children.flatMap((child) => ideaLines(child, depth + 1))];
}

function learned(receipts: RunReceipt[]): string[] {
  if (!hasLearning(receipts)) return [];
  const roots = ideaTree(receipts).filter((node) => node.children.length > 0 || resultKind(node.receipt.outcome) !== "baseline");
  return ["## How the night learned", ...roots.flatMap((node) => ideaLines(node, 0)), ""];
}

function training({ receipts, stats, diagnostics }: MarkdownInput): string[] {
  const gains = bestLineage(receipts).map((receipt) => `- ${formatChange(receipt.deltaFromBest)} ${plain(runTitle(receipt))} (${receipt.runId})`);
  const curves = diagnostics.best;
  const model = curves ? `${curves.runId}: AUC ${curves.roc.auc.toFixed(3)}, average precision ${curves.pr.ap.toFixed(3)}, ${curves.patients} held-out predictions.` : "No evaluation curves were saved.";
  return ["## Training results", `Baseline ${formatScore(stats.baselineScore)}, best ${formatScore(stats.bestScore)}.`, ...(gains.length > 0 ? gains : ["No change was accepted."]), "", "## Model evaluation", model];
}

function leaderboard({ rows, receipts, caveat }: MarkdownInput): string[] {
  const table = rows.map(({ receipt, file }) => {
    if (!receipt) return `| ${file} | MISSING/CORRUPT RECEIPT | — | — | — | — | — |`;
    const folds = foldsHigher(receipt, receipts);
    const pull = receipt.draftPrUrl && /^https?:\/\//.test(receipt.draftPrUrl) ? ` · [PR](${receipt.draftPrUrl})` : "";
    const up = folds ? `${folds.higher}/${folds.total}` : "—";
    return `| ${receipt.runId} | ${markdownCell(runTitle(receipt))} | ${outcomeLabel(receipt.outcome)} | ${formatScore(receipt.metrics?.cvScore)} | ${formatChange(receipt.deltaFromBest)} | ${up} | [receipt](receipts/${file})${pull} |`;
  });
  return ["## Experiment leaderboard", "| Run | What was tried | Result | Score | Change | Folds up | Links |", "|---|---|---|---:|---:|---:|---|", ...table, "", caveat];
}

function audit(input: MarkdownInput): string[] {
  const { stats, receipts, corruptLines, rows } = input;
  const unreadable = rows.filter((row) => !row.receipt).map((row) => row.file);
  const checks = auditRows({ stats, receipts, unreadable, corruptLines }).map((row) => `| ${row.ok ? "Pass" : "Problem"} | ${row.check} | ${markdownCell(row.result)} | ${markdownCell(row.evidence)} |`);
  return ["## Crash recovery and audit integrity", "| Mark | Check | Result | Evidence |", "|---|---|---|---|", ...checks];
}

export function buildMarkdown(input: MarkdownInput): string {
  const demo = input.demo ? ["> Demo data. These numbers are invented and are not from a real shift.", ""] : [];
  const ordered = [...input.receipts].sort((a, b) => a.startedAt.localeCompare(b.startedAt));
  return `${[
    ...demo,
    ...overview(input), "",
    ...today(input), "",
    ...wrong(input), "",
    ...learned(ordered),
    ...training(input), "",
    ...leaderboard(input), "",
    ...audit(input),
  ].join("\n")}\n`;
}
