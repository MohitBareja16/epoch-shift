/** Audit checks as rows of check, result and evidence, shared by the HTML and Markdown reports. */
import type { RunReceipt } from "../types.ts";
import { acceptedRuns, plural } from "./describe.ts";
import { escapeHtml } from "./plot.ts";
import type { ReportStats } from "./render.ts";

export interface AuditRow {
  check: string;
  ok: boolean;
  result: string;
  evidence: string;
}

export interface AuditInput {
  stats: ReportStats;
  receipts: RunReceipt[];
  unreadable: string[];
  corruptLines: number;
}

function splitRow(hashes: string[]): AuditRow {
  const check = "Scores use one data split";
  if (hashes.length === 0) return { check, ok: false, result: "Not recorded", evidence: "No data split was recorded." };
  if (hashes.length > 1) return { check, ok: false, result: "Scores are not comparable", evidence: `${hashes.length} different data splits were used.` };
  return { check, ok: true, result: "Same split", evidence: `Every score used split ${hashes[0]?.slice(0, 12)}.` };
}

function gateRow(stats: ReportStats, receipts: RunReceipt[]): AuditRow {
  const accepted = acceptedRuns(receipts);
  const ungated = accepted.filter((receipt) => receipt.sonarGate?.status !== "OK").map((receipt) => receipt.runId);
  const passed = accepted.length === 0 ? "Nothing was accepted" : "All accepted runs passed";
  return {
    check: "Accepted code passed SonarQube",
    ok: ungated.length === 0,
    result: ungated.length === 0 ? passed : `No passing gate for ${ungated.join(", ")}`,
    evidence: `SonarQube passed ${stats.gatePassed} and stopped ${stats.gateBlocked}.`,
  };
}

export function auditRows({ stats, receipts, unreadable, corruptLines }: AuditInput): AuditRow[] {
  const duplicates = stats.duplicateTirionRunIds;
  return [
    { check: "Receipts are readable", ok: unreadable.length === 0, result: unreadable.length === 0 ? "All readable" : `${unreadable.length} missing or corrupt`, evidence: unreadable.join(", ") || `${plural(receipts.length, "receipt")} read.` },
    { check: "Event log is readable", ok: corruptLines === 0, result: corruptLines === 0 ? "No damaged lines" : `${plural(corruptLines, "damaged line")}`, evidence: `${plural(stats.events, "event")} in the audit log.` },
    { check: "Crash recovery", ok: true, result: stats.recoveries > 0 ? `Recovered ${plural(stats.recoveries, "time")}` : "Never needed", evidence: `${plural(stats.recoveries, "lock takeover")} in the audit log.` },
    { check: "No Tirion edit repeated within an attempt", ok: duplicates.length === 0, result: duplicates.length === 0 ? "None repeated" : "Repeated", evidence: duplicates.length === 0 ? "Start events are unique per run and attempt." : `Tirion was started more than once for the same attempt of ${duplicates.join(", ")}.` },
    splitRow(stats.splitHashes),
    gateRow(stats, receipts),
  ];
}

export function auditSection(input: AuditInput): string {
  const rows = auditRows(input).map((row) => {
    const kind = row.ok ? "pass" : "problem";
    const shape = row.ok ? "M3 8.5l3.5 3.5L13 4.5" : "M4 4l8 8m0-8l-8 8";
    const name = row.ok ? "Pass" : "Problem";
    return `<tr class="${kind}"><td class="verdict"><svg class="mark" viewBox="0 0 16 16" aria-hidden="true"><path d="${shape}"/></svg>${name}</td><th scope="row">${escapeHtml(row.check)}</th><td>${escapeHtml(row.result)}</td><td class="evidence">${escapeHtml(row.evidence)}</td></tr>`;
  }).join("");
  return `<section id="night"><h2>Crash recovery and audit integrity</h2><table class="audit"><thead><tr><th scope="col">Mark</th><th scope="col">Check</th><th scope="col">Result</th><th scope="col">Evidence</th></tr></thead><tbody>${rows}</tbody></table></section>`;
}
