import { runAgent } from "@future-agi/omega-sdk";

export interface ReportStats {
  [key: string]: string | number | boolean | null | ReportStats | Array<string | number | boolean | null>;
}

export interface MorningBrief {
  narrative: string;
  nextNightQueue: string[];
}

export interface MorningEditorInput {
  model: string;
  stats: unknown;
  offline?: boolean;
}

export function validateMorningBrief(value: unknown): MorningBrief {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error("Morning Editor output must be an object");
  const record = value as Record<string, unknown>;
  if (typeof record.narrative !== "string" || !Array.isArray(record.nextNightQueue) || record.nextNightQueue.some((item) => typeof item !== "string")) throw new Error("Morning Editor output must contain narrative and string nextNightQueue");
  const text = [record.narrative, ...(record.nextNightQueue as string[])].join(" ");
  if (hasMetricLikeNumber(text)) throw new Error("Morning Editor may not introduce fabricated metric-like decimals or percentages");
  return { narrative: record.narrative, nextNightQueue: record.nextNightQueue as string[] };
}

export function stripJsonFence(text: string): string {
  const trimmed = text.trim();
  if (!trimmed.startsWith("```")) return trimmed;
  const lineEnd = trimmed.indexOf("\n");
  if (lineEnd < 0) return trimmed;
  const label = trimmed.slice(3, lineEnd).trim().toLowerCase();
  if (label !== "" && label !== "json") return trimmed;
  const body = trimmed.slice(lineEnd + 1).trim();
  if (!body.endsWith("```")) return trimmed;
  return body.slice(0, -3).trim();
}

function hasMetricLikeNumber(text: string): boolean {
  for (let index = 0; index < text.length; index += 1) {
    const first = text.charCodeAt(index);
    if (first < 48 || first > 57) continue;
    let end = index + 1;
    while (end < text.length && text.charCodeAt(end) >= 48 && text.charCodeAt(end) <= 57) end += 1;
    if (text[end] === "%") return true;
    if (text[end] === "." && end + 1 < text.length) {
      const next = text.charCodeAt(end + 1);
      const before = index === 0 ? "" : text[index - 1] ?? "";
      if (next >= 48 && next <= 57 && !isWordCharacter(before)) {
        end += 1;
        while (end < text.length && text.charCodeAt(end) >= 48 && text.charCodeAt(end) <= 57) end += 1;
        if (end === text.length || !isWordCharacter(text[end] ?? "")) return true;
      }
    }
    index = end - 1;
  }
  return false;
}

function isWordCharacter(character: string): boolean {
  if (character.length === 0) return false;
  const code = character.charCodeAt(0);
  return (code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code === 95;
}

export function parseMorningBrief(text: string): MorningBrief {
  return validateMorningBrief(JSON.parse(stripJsonFence(text)) as unknown);
}

export class MorningEditor {
  private readonly runModel: typeof runAgent;

  constructor(runModel: typeof runAgent = runAgent) {
    this.runModel = runModel;
  }

  async write(input: MorningEditorInput): Promise<MorningBrief> {
    const output = input.offline
      ? { narrative: "Review the verified outcomes and investigate the blocked experiment before continuing.", nextNightQueue: ["Review blocked experiment evidence", "Choose one bounded follow-up hypothesis"] }
      : await this.ask(input.model, input.stats);
    return validateMorningBrief(output);
  }

  private async ask(model: string, stats: unknown): Promise<unknown> {
    const result = await this.runModel({
      name: "EpochShift Morning Editor",
      model,
      instructions: "Write a concise narrative and next-night queue using the supplied precomputed report stats. Return only JSON with narrative:string and nextNightQueue:string[]. Do not calculate, change, invent, or restate numeric values; the renderer owns every number.",
    }, JSON.stringify(stats));
    const content = typeof result.content === "string" ? result.content : JSON.stringify(result.content);
    return parseMorningBrief(content);
  }
}
