import { execFile as nodeExecFile } from "node:child_process";
import type { CommandExecutor } from "../runners/adapter.ts";

function defaultExecute(command: string, args: string[], options: { cwd?: string; timeout?: number }): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    nodeExecFile(command, args, { ...options, shell: false, encoding: "utf8" }, (error, stdout, stderr) => {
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
