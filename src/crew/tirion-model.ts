import { execFile as nodeExecFile } from "node:child_process";
import type { runAgent } from "@future-agi/omega-sdk";
import type { CommandResult } from "../runners/adapter.ts";

export type TirionModelExecutor = (
  command: string,
  args: string[],
  options: { cwd: string; timeout: number; shell: false },
) => Promise<CommandResult>;

function defaultExecute(
  command: string,
  args: string[],
  options: { cwd: string; timeout: number; shell: false },
): Promise<CommandResult> {
  return new Promise((resolve, reject) => {
    nodeExecFile(command, args, { ...options, encoding: "utf8" }, (error, stdout, stderr) => {
      if (error) reject(new Error(`Tirion model call failed: ${stderr || error.message}`));
      else resolve({ stdout, stderr });
    });
  });
}

export function extractTirionFinalText(stdout: string): string {
  const trimmed = stdout.trim();
  const parsed: unknown = JSON.parse(trimmed);
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error("Tirion result-json output must be a JSON object");
  }
  const record = parsed as Record<string, unknown>;
  const outcome = record.outcome;
  if (typeof outcome === "object" && outcome !== null && "status" in outcome && (outcome as Record<string, unknown>).status !== "completed") {
    throw new Error(`Tirion model call ended with status ${String((outcome as Record<string, unknown>).status)}`);
  }
  if (typeof record.final_text !== "string" || record.final_text.trim() === "") {
    throw new Error("Tirion result-json output is missing non-empty final_text");
  }
  return record.final_text;
}

export function createTirionModelRunner(
  execute: TirionModelExecutor = defaultExecute,
  options: { command?: string; cwd?: string; timeoutMs?: number } = {},
): typeof runAgent {
  const command = options.command ?? "tirion";
  const cwd = options.cwd ?? process.cwd();
  const timeoutMs = options.timeoutMs ?? 180_000;
  return (async (agentConfig: { instructions?: string }, input: unknown) => {
    const prompt = [
      agentConfig.instructions ?? "",
      "Read-only advisory turn: do NOT create, edit, or delete any files.",
      "Input JSON:",
      typeof input === "string" ? input : JSON.stringify(input),
    ].filter(Boolean).join("\n\n");
    const result = await execute(
      command,
      ["-C", cwd, "-p", prompt, "--no-subagents", "--access", "workspace", "--format", "result-json", "--ephemeral"],
      { cwd, timeout: timeoutMs, shell: false },
    );
    return { content: extractTirionFinalText(result.stdout) };
  }) as unknown as typeof runAgent;
}
