import { mkdir, appendFile } from "node:fs/promises";
import { join } from "node:path";
import type { AuditEvent } from "./types.ts";

const SECRET_KEY = /(token|secret|password|credential|api[_-]?key|private[_-]?key)/i;
const SECRET_VALUE = /\b(?:sk-[A-Za-z0-9_-]{12,}|gh[pousr]_[A-Za-z0-9_]{12,}|AKIA[A-Z0-9]{12,}|KGAT_[A-Za-z0-9_-]{12,}|sq[pua]_[A-Za-z0-9]{12,})\b/g;

export function redactText(text: string): string {
  return text.replace(SECRET_VALUE, "[REDACTED]");
}

function redact(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redact);
  if (typeof value === "string") return redactText(value);
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, SECRET_KEY.test(key) ? "[REDACTED]" : redact(item)]));
}

export async function appendEvent(shiftId: string, event: Omit<AuditEvent, "ts" | "shiftId">, runsDir = "runs"): Promise<void> {
  const directory = join(runsDir, shiftId);
  await mkdir(directory, { recursive: true });
  const record: AuditEvent = { ...event, ts: new Date().toISOString(), shiftId };
  await appendFile(join(directory, "events.jsonl"), `${JSON.stringify(redact(record))}\n`, { encoding: "utf8", mode: 0o600 });
}
