import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { appendEvent, redactText } from "../logger.ts";
import { loadDiagnostics } from "../report/diagnostics.ts";
import type { EpochShiftConfig, RunReceipt } from "../types.ts";
import { trackedExperiment, trackedShift, WandbTracker, type TrackedRun } from "./wandb.ts";

const LINKS_FILE = "wandb.json";

/** W&B links by tracked run id; empty when tracking has not run. */
export async function readTrackingLinks(shiftDir: string): Promise<Record<string, string>> {
  try {
    const parsed: unknown = JSON.parse(await readFile(join(shiftDir, LINKS_FILE), "utf8"));
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return {};
    return Object.fromEntries(Object.entries(parsed).filter((entry): entry is [string, string] => typeof entry[1] === "string"));
  } catch { return {}; }
}

export interface TrackShiftInput {
  config: EpochShiftConfig;
  receipts: RunReceipt[];
  runsDir: string;
  /** Also update the run that summarises the whole shift. */
  overview: boolean;
  tracker?: WandbTracker;
}

/** Upload every receipt not uploaded yet. Tracking problems are logged and never stop a shift. */
export async function trackShift({ config, receipts, runsDir, overview, tracker }: TrackShiftInput): Promise<boolean> {
  if (!config.wandb?.enabled || receipts.length === 0) return false;
  const shiftDir = join(runsDir, config.shiftId);
  try {
    const links = await readTrackingLinks(shiftDir);
    const pending: TrackedRun[] = [];
    for (const receipt of receipts) {
      if (links[`${receipt.shiftId}-${receipt.runId}`]) continue;
      pending.push(trackedExperiment(receipt, receipts, await loadDiagnostics(shiftDir, receipt)));
    }
    if (overview) pending.push(trackedShift(config.shiftId, receipts));
    if (pending.length === 0) return true;
    const added = await (tracker ?? new WandbTracker(config.wandb, config.local?.pythonBin)).log(pending);
    await writeFile(join(shiftDir, LINKS_FILE), `${JSON.stringify({ ...links, ...added }, null, 2)}\n`, "utf8");
    await appendEvent(config.shiftId, { runId: "system", role: "system", event: "wandb_logged", step: "RECEIPT_WRITTEN", detail: { runs: pending.map((run) => run.id) } }, runsDir);
    return true;
  } catch (error) {
    const message = redactText(error instanceof Error ? error.message : String(error)).slice(0, 400);
    console.error(`W&B logging failed; the shift continues and will retry after the next run: ${message}`);
    await appendEvent(config.shiftId, { runId: "system", role: "system", event: "wandb_failed", step: "RECEIPT_WRITTEN", detail: { error: message } }, runsDir);
    return false;
  }
}
