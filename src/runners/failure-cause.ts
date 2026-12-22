import { redactText } from "../logger.ts";

const ERROR_LINE = /^[A-Za-z_][\w.]*(?:Error|Exception|Interrupt|Exit)\b/;
/** These only repeat that a child process failed; the useful error is printed before them. */
const WRAPPER = /CalledProcessError|train\.py failed with exit code/;
const MAX_LENGTH = 300;

/** Kaggle stores logs as a JSON list of stream chunks; local logs are plain text. */
function plainText(log: string): string {
  try {
    const chunks: unknown = JSON.parse(log);
    if (Array.isArray(chunks)) return chunks.map((chunk) => typeof chunk?.data === "string" ? chunk.data : "").join("");
  } catch { /* Plain text. */ }
  return log;
}

/** The last Python error in a training log, so later runs can learn from the real cause. */
export function failureCause(log: string): string | null {
  const errors = plainText(log).split("\n").map((line) => line.trim()).filter((line) => ERROR_LINE.test(line));
  const cause = errors.filter((line) => !WRAPPER.test(line)).at(-1) ?? errors.at(-1);
  return cause ? redactText(cause).slice(0, MAX_LENGTH) : null;
}
