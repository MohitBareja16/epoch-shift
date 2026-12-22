import { execFile as nodeExecFile } from "node:child_process";
import type { ModelProvider, ModelRequest } from "@future-agi/omega-core";
import { runAgent } from "@future-agi/omega-sdk";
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
    nodeExecFile(command, args, { ...options, encoding: "utf8", maxBuffer: 32 * 1024 * 1024 }, (error, stdout, stderr) => {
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

export interface OmegaRunEvidence {
  agent: string;
  runId: string;
  traceId: string;
}

export interface TirionModelOptions {
  command?: string;
  cwd?: string;
  timeoutMs?: number;
  onRun?: (evidence: OmegaRunEvidence) => Promise<void>;
}

function messageText(message: ModelRequest["messages"][number]): string {
  const content = typeof message.content === "string" ? message.content : JSON.stringify(message.content);
  return `[${message.role}]\n${content}`;
}

/** Expose headless Tirion to the Omega runtime as a text-only model provider. */
export function createTirionProvider(execute: TirionModelExecutor = defaultExecute, options: TirionModelOptions = {}): ModelProvider {
  const cwd = options.cwd ?? process.cwd();
  return {
    id: "tirion",
    supports: ["text"],
    async generate(request) {
      const prompt = ["Read-only advisory turn: do NOT create, edit, or delete any files.", ...request.messages.map(messageText)].join("\n\n");
      const result = await execute(
        options.command ?? "tirion",
        ["-C", cwd, "-p", prompt, "--no-subagents", "--access", "workspace", "--format", "result-json", "--ephemeral"],
        { cwd, timeout: options.timeoutMs ?? 180_000, shell: false },
      );
      return { content: extractTirionFinalText(result.stdout) };
    },
  };
}

/** Run crew agents through the Omega runtime, with Tirion supplying the model turns. */
export function createTirionModelRunner(execute: TirionModelExecutor = defaultExecute, options: TirionModelOptions = {}): typeof runAgent {
  const provider = createTirionProvider(execute, options);
  return (async (agentConfig: { name: string; instructions: string }, input: string) => {
    const result = await runAgent({ name: agentConfig.name, instructions: agentConfig.instructions, model: provider.id }, input, { providers: [provider] });
    await options.onRun?.({ agent: agentConfig.name, runId: result.id, traceId: result.traceId });
    return result;
  }) as typeof runAgent;
}
