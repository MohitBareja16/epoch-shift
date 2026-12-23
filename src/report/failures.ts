/** What went wrong: one entry per kind of failure, with what the system did and what it cost. */
import type { RunOutcome, RunReceipt } from "../types.ts";
import { duration, explainRun, outcomeLabel, plural, resultKind } from "./describe.ts";
import { escapeHtml } from "./plot.ts";

export interface FailureInput {
  receipts: RunReceipt[];
  crashes: Array<{ startedAt: string; finishedAt: string }>;
  unreadable: string[];
  corruptLines: number;
  events: number;
}

export interface FailureGroup {
  title: string;
  happened: Array<{ runId: string | null; text: string }>;
  response: string;
  cost: string;
}

export const NO_FAILURES = "0 failures recorded — verify logs for completeness.";

function minutesBetween(startedAt: string, finishedAt: string): number | null {
  const span = (Date.parse(finishedAt) - Date.parse(startedAt)) / 60_000;
  return Number.isFinite(span) && span >= 0 ? span : null;
}

export function costText(spans: Array<{ startedAt: string; finishedAt: string }>, what: string): string {
  const minutes = spans.map((span) => minutesBetween(span.startedAt, span.finishedAt));
  if (minutes.includes(null)) return "Time cost not recorded";
  const total = minutes.reduce<number>((sum, value) => sum + (value ?? 0), 0);
  return `${total < 1 ? "Under 1 min" : duration(total / 60)} ${what}`;
}

function response(outcome: RunOutcome, runs: RunReceipt[]): string {
  if (outcome === "DISCARDED_NO_GAIN") return "Discarded the change. The best score stayed where it was.";
  const retried = runs.filter((receipt) => receipt.attempt > 0).map((receipt) => receipt.runId);
  const retry = retried.length > 0 ? ` ${retried.join(", ")} went through another attempt first.` : "";
  return `Kept the change out of the best branch and recorded why.${retry}`;
}

function outcomeGroups(receipts: RunReceipt[]): FailureGroup[] {
  const failed = receipts.filter((receipt) => ["blocked", "no-gain"].includes(resultKind(receipt.outcome)));
  const outcomes = [...new Set(failed.map((receipt) => receipt.outcome))].sort((a, b) => Number(a === "DISCARDED_NO_GAIN") - Number(b === "DISCARDED_NO_GAIN"));
  return outcomes.map((outcome) => {
    const runs = failed.filter((receipt) => receipt.outcome === outcome);
    return {
      title: `${outcomeLabel(outcome)}: ${plural(runs.length, "run")}`,
      happened: runs.map((receipt) => ({ runId: receipt.runId, text: explainRun(receipt) })),
      response: response(outcome, runs),
      cost: costText(runs, "of run time"),
    };
  });
}

function crashGroup(crashes: FailureInput["crashes"]): FailureGroup[] {
  if (crashes.length === 0) return [];
  const clock = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit" });
  return [{
    title: `Controller stopped: ${plural(crashes.length, "time")}`,
    happened: crashes.map((crash) => ({ runId: null, text: `Last event logged at ${clock.format(Date.parse(crash.startedAt))}; the next controller took over at ${clock.format(Date.parse(crash.finishedAt))}.` })),
    response: "The restarted controller took over the stale lock and carried on from its checkpoint.",
    cost: costText(crashes, "with the controller down"),
  }];
}

function recordGroups(input: FailureInput): FailureGroup[] {
  const groups: FailureGroup[] = [];
  if (input.unreadable.length > 0) {
    groups.push({
      title: `Receipt could not be read: ${plural(input.unreadable.length, "file")}`,
      happened: input.unreadable.map((file) => ({ runId: null, text: `${file} is missing or corrupt.` })),
      response: "Listed it in the leaderboard and left it out of every score and total.",
      cost: "Time cost unknown",
    });
  }
  if (input.corruptLines > 0) {
    groups.push({
      title: `Event log damaged: ${plural(input.corruptLines, "line")}`,
      happened: [{ runId: null, text: "Some lines of events.jsonl could not be read." }],
      response: "Skipped those lines. Counts taken from the log may be low.",
      cost: "Time cost unknown",
    });
  }
  return groups;
}

export function failureGroups(input: FailureInput): FailureGroup[] {
  return [...outcomeGroups(input.receipts), ...crashGroup(input.crashes), ...recordGroups(input)];
}

export function checkedText(input: FailureInput): string {
  return `Checked ${plural(input.receipts.length, "receipt")} for blocked and no-gain results and unreadable files, and ${plural(input.events, "logged event")} for controller restarts.`;
}

function entry(group: FailureGroup): string {
  const happened = group.happened.map((item) => {
    const who = item.runId === null ? "" : `<a href="#${escapeHtml(item.runId)}">${escapeHtml(item.runId)}</a> `;
    return `<li>${who}${escapeHtml(item.text)}</li>`;
  }).join("");
  return `<li class="failure"><div><h3>${escapeHtml(group.title)}</h3><p class="cost">${escapeHtml(group.cost)}</p></div><div><ul>${happened}</ul><p class="did">${escapeHtml(group.response)}</p></div></li>`;
}

export function failureSection(input: FailureInput): string {
  const groups = failureGroups(input);
  const body = groups.length > 0 ? `<ol class="failures">${groups.map(entry).join("")}</ol>` : `<p>${NO_FAILURES}</p><p class="note">${escapeHtml(checkedText(input))}</p>`;
  return `<section id="wrong"><h2>What went wrong</h2>${body}</section>`;
}
