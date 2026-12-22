import { createHash } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import { runAgent } from "@future-agi/omega-sdk";
import { FileMemoryStore } from "@future-agi/omega-memory";
import type { ShiftLessons } from "./lessons.ts";
import type { ExperimentHypothesis, RunReceipt } from "../types.ts";

const CATEGORIES: ExperimentHypothesis["category"][] = ["feature_engineering", "hyperparameter", "regularization", "model_family", "preprocessing", "ensembling"];
const DIRECTIONS: ExperimentHypothesis["expectedDirection"][] = ["increase", "decrease"];

export interface AnalystInput {
  model: string;
  allowedEditPaths: string[];
  receipts: RunReceipt[];
  seenFingerprints: string[];
  offline?: boolean;
  /** What earlier runs in this shift taught, computed from their receipts. */
  lessons?: ShiftLessons;
  /** Source of the script the candidate will be built on. */
  currentSource?: string;
  metric?: { name: string; direction: string; minDelta: number; bestScore: number; bestRunId: string };
}

export interface ReceiptMemory {
  recall(): Promise<string[]>;
  remember(summary: string): Promise<void>;
}

export class OmegaReceiptMemory implements ReceiptMemory {
  private readonly store: FileMemoryStore;
  private readonly filePath: string;

  constructor(filePath: string) {
    this.filePath = filePath;
    this.store = new FileMemoryStore(filePath);
  }

  async recall(): Promise<string[]> {
    const records = await this.store.list("global");
    return records.filter((record) => record.tags.includes("epochshift-receipt")).map((record) => record.content);
  }

  async remember(summary: string): Promise<void> {
    await mkdir(dirname(this.filePath), { recursive: true });
    await this.store.put({ scope: "global", content: summary, tags: ["epochshift-receipt"], importance: 0.7 });
  }

}

export function hypothesisFingerprint(category: ExperimentHypothesis["category"], plannedChange: string): string {
  const normalized = plannedChange.trim().replace(/\s+/g, " ");
  return createHash("sha256").update(`${category}\n${normalized}`, "utf8").digest("hex");
}

export function parseHypothesis(text: string, allowedFiles: string[], knownRunIds: string[] = []): ExperimentHypothesis {
  const parsed: unknown = JSON.parse(stripJsonFence(text));
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) throw new Error("Analyst output must be a JSON object");
  const value = parsed as Record<string, unknown>;
  if (typeof value.category !== "string" || !CATEGORIES.includes(value.category as ExperimentHypothesis["category"])) throw new Error("Analyst output has an invalid category");
  if (typeof value.expectedDirection !== "string" || !DIRECTIONS.includes(value.expectedDirection as ExperimentHypothesis["expectedDirection"])) throw new Error("Analyst output has an invalid expectedDirection");
  if (typeof value.targetFiles !== "object" || !Array.isArray(value.targetFiles) || value.targetFiles.some((file) => typeof file !== "string" || !allowedFiles.includes(file))) throw new Error("Analyst targetFiles must be a subset of allowedEditPaths");
  for (const field of ["id", "title", "rationale", "plannedChange"] as const) {
    if (typeof value[field] !== "string" || value[field].trim() === "") throw new Error(`Analyst output field '${field}' must be a non-empty string`);
  }
  if (value.targetFiles.length === 0) throw new Error("Analyst targetFiles must not be empty");
  const category = value.category as ExperimentHypothesis["category"];
  const basedOnRuns = Array.isArray(value.basedOnRuns) ? [...new Set(value.basedOnRuns.filter((runId): runId is string => typeof runId === "string" && knownRunIds.includes(runId)))] : [];
  const fingerprint = hypothesisFingerprint(category, value.plannedChange as string);
  return {
    id: value.id as string,
    title: value.title as string,
    category,
    rationale: value.rationale as string,
    expectedDirection: value.expectedDirection as ExperimentHypothesis["expectedDirection"],
    plannedChange: value.plannedChange as string,
    targetFiles: value.targetFiles as string[],
    fingerprint,
    ...(basedOnRuns.length > 0 ? { basedOnRuns } : {}),
  };
}

function stripJsonFence(text: string): string {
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

export class Analyst {
  private readonly memory: ReceiptMemory;
  private readonly runModel: typeof runAgent;

  constructor(memory: ReceiptMemory, runModel: typeof runAgent = runAgent) {
    this.memory = memory;
    this.runModel = runModel;
  }

  async propose(input: AnalystInput): Promise<ExperimentHypothesis> {
    if (input.allowedEditPaths.length === 0) throw new Error("Analyst requires at least one allowed edit path");
    const memory = await this.memory.recall();
    if (input.offline) return this.accept(JSON.stringify(this.offlineHypothesis(input.allowedEditPaths, input.receipts.length + 1)), input, memory);
    let feedback: string | null = null;
    for (let attempt = 0; ; attempt += 1) {
      const answer = await this.askModel(input, memory, feedback);
      try {
        return await this.accept(answer, input, memory);
      } catch (error) {
        if (attempt >= 1) throw error;
        feedback = error instanceof Error ? error.message : String(error);
      }
    }
  }

  private async accept(answer: string, input: AnalystInput, memory: string[]): Promise<ExperimentHypothesis> {
    const hypothesis = parseHypothesis(answer, input.allowedEditPaths, input.receipts.map((receipt) => receipt.runId));
    if (input.seenFingerprints.includes(hypothesis.fingerprint) || memory.some((record) => record.includes(hypothesis.fingerprint))) throw new Error("Analyst proposed a duplicate hypothesis fingerprint");
    await this.memory.remember(`${hypothesis.fingerprint}: ${hypothesis.category}: ${hypothesis.plannedChange}`);
    return hypothesis;
  }

  private offlineHypothesis(allowedFiles: string[], revision: number): Omit<ExperimentHypothesis, "fingerprint"> {
    return { id: `hyp-offline-${revision}`, title: "Adjust regularization", category: "regularization", rationale: "Offline deterministic smoke hypothesis.", expectedDirection: "increase", plannedChange: `Increase the baseline model regularization strength by one fixed step; planned variation ${revision}.`, targetFiles: [allowedFiles[0]] };
  }

  private async askModel(input: AnalystInput, memory: string[], rejectedAnswerReason: string | null): Promise<string> {
    const result = await this.runModel({
      name: "EpochShift Analyst",
      model: input.model,
      instructions: [
        "Propose exactly one single-variable ML experiment. Return only one JSON object, no markdown.",
        `Fields: id, title, rationale, plannedChange (non-empty strings); category (one of ${CATEGORIES.join(", ")}); expectedDirection (increase or decrease); targetFiles (non-empty subset of allowedEditPaths); basedOnRuns (array of the runIds in lessons whose results led to this idea).`,
        "The change is applied on top of currentSource, which already contains every accepted change. Read lessons before proposing: lessons.runs says what each finished run changed, measured, and taught; lessons.categories shows which kinds of idea have paid off; lessons.currentModel describes the model you are improving.",
        "Let those results decide the idea, and say in the rationale which result led to it. Extend what worked, turn away from what lowered the score, and use the learning curve and top features when they are present.",
        "Do not repeat a scored change, even reworded. An idea that was blocked may be retried if plannedChange also says how to avoid the recorded problem.",
        "Prefer changes likely to improve most folds, and address the overfit gap when it is large. Never use the outcome columns as predictors.",
      ].join(" "),
    }, JSON.stringify({ allowedEditPaths: input.allowedEditPaths, metric: input.metric ?? null, lessons: input.lessons ?? null, omegaMemory: memory, currentSource: input.currentSource ?? null, rejectedAnswerReason }));
    return typeof result.content === "string" ? result.content : JSON.stringify(result.content);
  }
}
