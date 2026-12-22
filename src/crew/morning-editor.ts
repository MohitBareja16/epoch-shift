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
  let index = 0;
  let numberStarted = false;
  let startsAtWordBoundary = false;
  let decimalPending = false;
  let fractionHasDigit = false;
  let previousDigit = false;
  while (index < text.length) {
    const character = text[index] ?? "";
    const code = text.charCodeAt(index);
    const isDigit = code >= 48 && code <= 57;
    if (isDigit) {
      if (!numberStarted) {
        const previous = index === 0 ? "" : text[index - 1] ?? "";
        startsAtWordBoundary = !isWordCharacter(previous);
        numberStarted = true;
      }
      if (decimalPending) fractionHasDigit = true;
      previousDigit = true;
    } else if (character === "%" && previousDigit) {
      return true;
    } else if (character === "." && numberStarted && previousDigit && startsAtWordBoundary) {
      decimalPending = true;
      previousDigit = false;
    } else {
      if (decimalPending && fractionHasDigit && !isWordCharacter(character)) return true;
      numberStarted = false;
      startsAtWordBoundary = false;
      decimalPending = false;
      fractionHasDigit = false;
      previousDigit = false;
    }
    index += 1;
  }
  return decimalPending && fractionHasDigit;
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
      instructions: [
        "You brief a machine-learning engineer who has just woken up. Use only the supplied stats and experiments.",
        "narrative: three to five short plain sentences saying which ideas worked, which did not and the likely reason, and any pattern worth following. Name the ideas in words, not status codes. State the direction of a change (raised, lowered, added) only as its idea or reasonForTrying gives it, and call an explanation likely, not proven.",
        "nextNightQueue: two or three specific, untested experiments, each one sentence, based on what happened.",
        "Return only JSON with narrative:string and nextNightQueue:string[]. Do not write decimals or percentages; the report shows every number, and text containing them is rejected.",
      ].join(" "),
    }, JSON.stringify(stats));
    const content = typeof result.content === "string" ? result.content : JSON.stringify(result.content);
    return parseMorningBrief(content);
  }
}
