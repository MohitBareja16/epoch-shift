import { execFile as nodeExecFile } from "node:child_process";
import type { CommandExecutor } from "../runners/adapter.ts";
import { redactText } from "../logger.ts";
import type { ExperimentHypothesis, MetricPayload } from "../types.ts";

const COMMAND_TIMEOUT_MS = 120_000;

function defaultExecute(command: string, args: string[], options: { cwd?: string; timeout?: number }): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    nodeExecFile(command, args, { timeout: COMMAND_TIMEOUT_MS, ...options, shell: false, encoding: "utf8" }, (error, stdout, stderr) => {
      if (error) reject(new Error(stderr || error.message));
      else resolve({ stdout, stderr });
    });
  });
}

export interface DraftPullRequestInput {
  repoDir: string;
  branch: string;
  baseBranch: string;
  runId: string;
  title: string;
  body: string;
}

export interface PullRequestSummary {
  runId: string;
  baseRunId: string;
  hypothesis: ExperimentHypothesis | null;
  metrics: MetricPayload | null;
  metricName: string;
  baselineScore: number;
  delta: number | null;
  overfitGap: number | null;
}

/** Keep model-written text from leaking secrets or notifying GitHub users. */
function safeText(text: string): string {
  return redactText(text).replaceAll("@", "@\u200B").replace(/\s+/g, " ").trim();
}

function signed(value: number | null): string {
  return value === null ? "n/a" : `${value >= 0 ? "+" : ""}${value.toFixed(4)}`;
}

export function pullRequestText(summary: PullRequestSummary): { title: string; body: string } {
  const change = safeText(summary.hypothesis?.title ?? "Automated candidate").slice(0, 100);
  const body = [
    `**Hypothesis:** ${change}`, "",
    ...(summary.hypothesis ? [`**Why:** ${safeText(summary.hypothesis.rationale)}`, "", `**Change:** ${safeText(summary.hypothesis.plannedChange)}`, ""] : []),
    "| Check | Value |", "|---|---|",
    `| ${summary.metricName} (cross-validated) | ${summary.metrics?.cvScore.toFixed(4) ?? "n/a"} |`,
    `| Gain over ${summary.baseRunId} | ${signed(summary.delta)} |`,
    `| Shift baseline | ${summary.baselineScore.toFixed(4)} |`,
    `| Fold scores | ${summary.metrics?.foldScores.map((score) => score.toFixed(4)).join(", ") ?? "n/a"} |`,
    `| Train/validation gap | ${summary.overfitGap?.toFixed(4) ?? "n/a"} |`, "",
    ...(summary.baseRunId === "run-000" ? [] : [`This branch builds on ${summary.baseRunId}, so the diff also contains that run's accepted change.`, ""]),
    "Opened as a draft by EpochShift. A human must review and merge it.",
  ].join("\n");
  return { title: `EpochShift ${summary.runId}: ${change} (${signed(summary.delta)})`, body };
}

export class GitHubDraftPullRequest {
  private readonly execute: CommandExecutor;

  constructor(execute: CommandExecutor = defaultExecute) {
    this.execute = execute;
  }

  async publish(input: DraftPullRequestInput): Promise<string> {
    if (!input.branch.startsWith("exp/") || input.branch === "main") throw new Error("Only an exp/<runId> branch may be published");
    await this.execute("git", ["push", "-u", "origin", input.branch], { cwd: input.repoDir });
    const existing = await this.execute("gh", ["pr", "view", input.branch, "--json", "url", "-q", ".url"], { cwd: input.repoDir }).catch(() => ({ stdout: "", stderr: "" }));
    if (existing.stdout.trim()) {
      const url = existing.stdout.trim();
      await this.execute("gh", ["pr", "edit", url, "--title", input.title, "--body", input.body, "--base", input.baseBranch], { cwd: input.repoDir });
      return url;
    }
    const result = await this.execute("gh", ["pr", "create", "--draft", "--base", input.baseBranch, "--head", input.branch, "--title", input.title, "--body", input.body], { cwd: input.repoDir });
    return result.stdout.trim();
  }
}
