import { readFile } from "node:fs/promises";
import type { EpochShiftConfig } from "./types.ts";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function requireString(record: Record<string, unknown>, key: string, path: string): string {
  const value = record[key];
  if (typeof value !== "string" || value.trim() === "") throw new Error(`${path}.${key} must be a non-empty string`);
  return value;
}

function requireBoolean(record: Record<string, unknown>, key: string, path: string): boolean {
  const value = record[key];
  if (typeof value !== "boolean") throw new Error(`${path}.${key} must be a boolean`);
  return value;
}

function requireNumber(record: Record<string, unknown>, key: string, path: string, minimum?: number): number {
  const value = record[key];
  if (typeof value !== "number" || !Number.isFinite(value) || (minimum !== undefined && value < minimum)) {
    throw new Error(`${path}.${key} must be a finite number${minimum === undefined ? "" : ` >= ${minimum}`}`);
  }
  return value;
}

function requireStringArray(record: Record<string, unknown>, key: string, path: string): string[] {
  const value = record[key];
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string" || item.trim() === "")) {
    throw new Error(`${path}.${key} must be an array of non-empty strings`);
  }
  return value;
}

function requireRecord(value: unknown, path: string): Record<string, unknown> {
  if (!isRecord(value)) throw new Error(`${path} must be an object`);
  return value;
}

export function validateConfig(value: unknown): EpochShiftConfig {
  const root = requireRecord(value, "config");
  const runner = requireString(root, "runner", "config");
  if (runner !== "local" && runner !== "kaggle") throw new Error("config.runner must be 'local' or 'kaggle'");
  const direction = requireString(root, "metricDirection", "config");
  if (direction !== "maximize" && direction !== "minimize") throw new Error("config.metricDirection must be 'maximize' or 'minimize'");
  const shiftId = requireString(root, "shiftId", "config");
  if (!/^[A-Za-z0-9._-]+$/.test(shiftId)) throw new Error("config.shiftId may contain only letters, numbers, dots, underscores, and hyphens");
  const sonar = requireRecord(root.sonarqube, "config.sonarqube");
  const github = requireRecord(root.github, "config.github");
  const models = requireRecord(root.models, "config.models");
  const result: EpochShiftConfig = {
    shiftId, projectName: requireString(root, "projectName", "config"), runner,
    metricName: requireString(root, "metricName", "config"), metricDirection: direction,
    minDelta: requireNumber(root, "minDelta", "config", 0), seed: requireNumber(root, "seed", "config"),
    maxIterations: requireNumber(root, "maxIterations", "config", 1), maxDurationHours: requireNumber(root, "maxDurationHours", "config", 0),
    slotIntervalMinutes: requireNumber(root, "slotIntervalMinutes", "config", 0), maxRevisionsPerRun: requireNumber(root, "maxRevisionsPerRun", "config", 0),
    allowedEditPaths: requireStringArray(root, "allowedEditPaths", "config"), frozenPaths: requireStringArray(root, "frozenPaths", "config"),
    sonarqube: { hostUrl: requireString(sonar, "hostUrl", "config.sonarqube"), projectKey: requireString(sonar, "projectKey", "config.sonarqube"), branchBase: requireString(sonar, "branchBase", "config.sonarqube"), pollTimeoutSeconds: requireNumber(sonar, "pollTimeoutSeconds", "config.sonarqube", 1), pollIntervalSeconds: requireNumber(sonar, "pollIntervalSeconds", "config.sonarqube", 1) },
    github: { repo: requireString(github, "repo", "config.github"), baseBranch: requireString(github, "baseBranch", "config.github"), openDraftPrs: requireBoolean(github, "openDraftPrs", "config.github") },
    models: { analyst: requireString(models, "analyst", "config.models"), morningEditor: requireString(models, "morningEditor", "config.models"), tirionAccess: requireString(models, "tirionAccess", "config.models") as "workspace" | "auto" }
  };
  if (result.models.tirionAccess !== "workspace" && result.models.tirionAccess !== "auto") throw new Error("config.models.tirionAccess must be 'workspace' or 'auto'");
  if (result.allowedEditPaths.some((editPath) => result.frozenPaths.includes(editPath))) throw new Error("config.allowedEditPaths and config.frozenPaths must not overlap");
  if (runner === "local" || root.local !== undefined) {
    const local = requireRecord(root.local, "config.local");
    result.local = { pythonBin: requireString(local, "pythonBin", "config.local"), trainScript: requireString(local, "trainScript", "config.local"), runTimeoutSeconds: requireNumber(local, "runTimeoutSeconds", "config.local", 1) };
  }
  if (runner === "kaggle") {
    const kaggle = requireRecord(root.kaggle, "config.kaggle");
    result.kaggle = { username: requireString(kaggle, "username", "config.kaggle"), kernelSlug: requireString(kaggle, "kernelSlug", "config.kaggle"), datasetSources: requireStringArray(kaggle, "datasetSources", "config.kaggle"), competitionSources: requireStringArray(kaggle, "competitionSources", "config.kaggle"), isPrivate: requireBoolean(kaggle, "isPrivate", "config.kaggle"), enableGpu: requireBoolean(kaggle, "enableGpu", "config.kaggle"), enableInternet: requireBoolean(kaggle, "enableInternet", "config.kaggle"), pollTimeoutSeconds: requireNumber(kaggle, "pollTimeoutSeconds", "config.kaggle", 1), pollIntervalSeconds: requireNumber(kaggle, "pollIntervalSeconds", "config.kaggle", 1) };
  }
  if (root.wandb !== undefined) {
    const wandb = requireRecord(root.wandb, "config.wandb");
    const project = requireString(wandb, "project", "config.wandb");
    if (!/^[A-Za-z0-9._-]+$/.test(project)) throw new Error("config.wandb.project may contain only letters, numbers, dots, underscores, and hyphens");
    result.wandb = { enabled: requireBoolean(wandb, "enabled", "config.wandb"), project, ...(wandb.entity === undefined ? {} : { entity: requireString(wandb, "entity", "config.wandb") }) };
  }
  return result;
}

export async function loadConfig(path = "epochshift.config.json"): Promise<EpochShiftConfig> {
  let text: string;
  try { text = await readFile(path, "utf8"); } catch (error) {
    throw new Error(`Unable to read config file '${path}': ${error instanceof Error ? error.message : String(error)}`);
  }
  let parsed: unknown;
  try { parsed = JSON.parse(text) as unknown; } catch (error) {
    throw new Error(`Invalid JSON in '${path}': ${error instanceof Error ? error.message : String(error)}`);
  }
  return validateConfig(parsed);
}
