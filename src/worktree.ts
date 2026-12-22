import { execFile as nodeExecFile } from "node:child_process";
import { realpath, rm } from "node:fs/promises";
import { join } from "node:path";

export type GitExecutor = (args: string[], cwd: string) => Promise<string>;

function defaultGit(args: string[], cwd: string): Promise<string> {
  return new Promise((resolve, reject) => {
    nodeExecFile("/usr/bin/git", args, { cwd, shell: false, encoding: "utf8", env: { ...process.env, PATH: "/usr/bin:/bin" } }, (error, stdout, stderr) => {
      if (error) reject(new Error(`git ${args[0]} failed: ${stderr || error.message}`));
      else resolve(stdout.trim());
    });
  });
}

/** Refuse to run a mutating git command unless `directory` is itself a worktree root, not a folder inside the main repo. */
export async function assertWorktreeRoot(directory: string, git: GitExecutor = defaultGit): Promise<void> {
  const top = await git(["rev-parse", "--show-toplevel"], directory);
  if (await realpath(top) !== await realpath(directory)) throw new Error(`'${directory}' is not an isolated worktree root`);
}

/** Drop uncommitted or half-finished edits so every attempt starts from a known commit. */
export async function resetWorktree(directory: string, commitSha: string, git: GitExecutor = defaultGit): Promise<void> {
  await assertWorktreeRoot(directory, git);
  await git(["reset", "--hard", commitSha], directory);
  await git(["clean", "-fd"], directory);
}

export interface WorktreeOptions {
  repositoryDir: string;
  worktreeRoot: string;
  git?: GitExecutor;
}

export interface IsolatedWorktree {
  runId: string;
  branch: string;
  directory: string;
  baseSha: string;
  changedFiles(): Promise<string[]>;
  commit(message: string, allowedPaths: string[]): Promise<string>;
  cleanup(): Promise<void>;
}

export class WorktreeManager {
  private readonly git: GitExecutor;

  private readonly options: WorktreeOptions;

  constructor(options: WorktreeOptions) {
    this.options = options;
    this.git = options.git ?? defaultGit;
  }

  async create(runId: string, baseSha: string, branchName?: string): Promise<IsolatedWorktree> {
    if (!/^[A-Za-z0-9._-]+$/.test(runId)) throw new Error("runId contains unsafe characters");
    const branch = branchName ?? `exp/${runId}`;
    if (!branch.startsWith("exp/") || branch === "main") throw new Error("Experiment worktree branch must start with exp/");
    const directory = join(this.options.worktreeRoot, runId);
    await this.git(["worktree", "add", "-b", branch, directory, baseSha], this.options.repositoryDir);
    const changedFiles = async (): Promise<string[]> => {
      const tracked = await this.git(["diff", "--name-only", baseSha], directory);
      const untracked = await this.git(["ls-files", "--others", "--exclude-standard"], directory);
      return [...new Set(`${tracked}\n${untracked}`.split("\n").map((name) => name.trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b));
    };
    const commit = async (message: string, allowedPaths: string[]): Promise<string> => {
      const files = await changedFiles();
      if (files.length === 0) throw new Error("Cannot commit an empty experiment diff");
      if (files.some((file) => !allowedPaths.includes(file))) throw new Error("Refusing to commit files outside the allowed edit paths");
      await this.git(["add", "--", ...files], directory);
      await this.git(["commit", "-m", message], directory);
      return this.git(["rev-parse", "HEAD"], directory);
    };
    return {
      runId,
      branch,
      directory,
      baseSha,
      changedFiles,
      commit,
      cleanup: async () => {
        await this.git(["worktree", "remove", "--force", directory], this.options.repositoryDir);
        await rm(directory, { recursive: true, force: true });
      },
    };
  }
}
