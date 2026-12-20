import { mkdir, open, readFile, rename, unlink } from "node:fs/promises";
import { dirname, join } from "node:path";
import { randomUUID } from "node:crypto";
import type { ShiftCheckpoint } from "./types.ts";

export async function loadCheckpoint(shiftId: string, runsDir = "runs"): Promise<ShiftCheckpoint | null> {
  const path = join(runsDir, shiftId, "checkpoint.json");
  let content: string;
  try {
    content = await readFile(path, "utf8");
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return null;
    throw error;
  }
  const value: unknown = JSON.parse(content);
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error(`Checkpoint '${path}' must contain a JSON object`);
  const record = value as Record<string, unknown>;
  if (record.schemaVersion !== 1) throw new Error(`Checkpoint '${path}' has unsupported schemaVersion`);
  if (record.shiftId !== shiftId) throw new Error(`Checkpoint '${path}' shiftId does not match '${shiftId}'`);
  return record as unknown as ShiftCheckpoint;
}

export async function saveCheckpoint(shiftId: string, checkpoint: ShiftCheckpoint, runsDir = "runs"): Promise<void> {
  if (checkpoint.shiftId !== shiftId) throw new Error(`Checkpoint shiftId '${checkpoint.shiftId}' does not match '${shiftId}'`);
  const destination = join(runsDir, shiftId, "checkpoint.json");
  const directory = dirname(destination);
  await mkdir(directory, { recursive: true });
  const temporary = join(directory, `.checkpoint-${randomUUID()}.tmp`);
  const handle = await open(temporary, "wx", 0o600);
  try {
    await handle.writeFile(`${JSON.stringify(checkpoint, null, 2)}\n`, "utf8");
    await handle.sync();
  } catch (error) {
    await handle.close();
    await unlink(temporary);
    throw error;
  }
  await handle.close();
  await rename(temporary, destination);
}
