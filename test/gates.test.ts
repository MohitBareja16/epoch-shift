import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { verifyRun } from "../src/gates/verifier.ts";
import { SonarQubeGate } from "../src/gates/sonarqube.ts";
import { GitHubDraftPullRequest, pullRequestText } from "../src/gates/github-pr.ts";
import { WorktreeManager } from "../src/worktree.ts";
import type { EpochShiftConfig, MetricPayload } from "../src/types.ts";
import type { CommandExecutor } from "../src/runners/adapter.ts";

function config(overrides: Partial<EpochShiftConfig> = {}): Pick<EpochShiftConfig, "allowedEditPaths" | "frozenPaths" | "metricName" | "metricDirection" | "minDelta" | "seed"> {
  return { allowedEditPaths: ["target/train.py"], frozenPaths: ["target/evaluate.py"], metricName: "harrell_c_index", metricDirection: "maximize", minDelta: 0.01, seed: 42, ...overrides };
}

function metrics(overrides: Partial<MetricPayload> = {}): MetricPayload {
  return { schemaVersion: 1, runId: "run-1", splitHash: "hash-1", seed: 42, metricName: "harrell_c_index", cvScore: 0.8, trainScore: 0.9, foldScores: [0.7, 0.8, 0.9, 0.8, 0.8], durationSeconds: 2, modelFamily: "test", featureCount: 2, ...overrides };
}

async function runVerifier(directory: string, changedFiles = ["target/train.py"], payload: unknown = metrics(), options: { gitDiff?: (args: string[], cwd: string) => Promise<string>; configValue?: ReturnType<typeof config>; source?: string; baseSha?: string } = {}) {
  const worktreeDir = join(directory, "worktree");
  const artifactDir = join(directory, "artifacts");
  await mkdir(join(worktreeDir, "target"), { recursive: true });
  await mkdir(artifactDir, { recursive: true });
  await writeFile(join(worktreeDir, "target", "train.py"), options.source ?? "print('ok')\n", "utf8");
  await writeFile(join(artifactDir, "metrics.json"), JSON.stringify(payload), "utf8");
  return verifyRun({ worktreeDir, artifactDir, changedFiles, config: options.configValue ?? config(), baselineScore: 0.7, bestScore: 0.7, splitHash: "hash-1", runId: "run-1", baseSha: options.baseSha, gitDiff: options.gitDiff ?? (async () => "") });
}

async function withTemp(run: (directory: string) => Promise<void>): Promise<void> {
  const directory = await mkdtemp(join(tmpdir(), "epochshift-gates-"));
  try { await run(directory); } finally { await rm(directory, { recursive: true, force: true }); }
}

test("V1 rejects empty, out-of-allowlist, and frozen changes", async () => withTemp(async (directory) => {
  const outOfScope = await runVerifier(directory, ["target/evaluate.py"]);
  assert.equal(outOfScope.outcome, "BLOCKED_SCOPE");
  assert.match(outOfScope.errors[0], /V1/);
  const empty = await runVerifier(directory, []);
  assert.match(empty.errors[0], /V1/);
}));

test("V2 rejects secret-like diff content and Python syntax errors", async () => withTemp(async (directory) => {
  const secret = await runVerifier(directory, ["target/train.py"], metrics(), { gitDiff: async () => "+KGAT_abcdefghijklmnopqrstuv" });
  assert.match(secret.errors.join(" "), /V2 secret-like/);
  const baseCalls: string[][] = [];
  const baseSecret = await runVerifier(directory, ["target/train.py"], metrics(), { baseSha: "base123", gitDiff: async (args) => { baseCalls.push(args); return "+github_pat_abcdefghijklmnopqrstuv"; } });
  assert.match(baseSecret.errors.join(" "), /V2 secret-like/);
  assert.deepEqual(baseCalls[0], ["diff", "base123", "--", "target/train.py"]);
  const syntax = await runVerifier(directory, ["target/train.py"], metrics(), { source: "def broken(:\n" });
  assert.match(syntax.errors.join(" "), /V2 Python syntax/);
}));

test("V2 allows ordinary words such as risk-adjusted and ignores removed lines", async () => withTemp(async (directory) => {
  const patch = "+# risk-adjusted-hazard-score for task-specific mask-based folds\n-KGAT_abcdefghijklmnopqrstuv\n";
  assert.equal((await runVerifier(directory, ["target/train.py"], metrics(), { gitDiff: async () => patch })).passed, true);
}));

test("PR text reports verified numbers and cannot mention GitHub users", () => {
  const hypothesis = { id: "h", title: "Tune @octocat", category: "regularization" as const, rationale: "Gap", expectedDirection: "increase" as const, plannedChange: "l2=1", targetFiles: ["target/train.py"], fingerprint: "f" };
  const { title, body } = pullRequestText({ runId: "run-003", baseRunId: "run-001", hypothesis, metrics: metrics(), metricName: "harrell_c_index", baselineScore: 0.7, delta: 0.0123, overfitGap: 0.1 });
  assert.match(title, /run-003.*\+0\.0123/);
  assert.match(body, /builds on run-001/);
  assert.doesNotMatch(title + body, /@octocat/);
});

test("SonarQube recovers from a transient network error", async () => {
  let calls = 0;
  let clock = 0;
  const check = sonar(async (input) => {
    calls += 1;
    if (calls === 1) throw new Error("network blip");
    const url = String(input);
    if (url.includes("project_pull_requests")) return jsonResponse({ pullRequests: [{ key: "17", commit: { sha: "abc123" } }] });
    return url.includes("qualitygates") ? jsonResponse({ projectStatus: { status: "OK" } }) : jsonResponse({ issues: [] });
  }, { now: () => clock, sleep: async () => { clock += 1; } });
  assert.equal((await check.check()).result.status, "OK");
});

test("V3 rejects missing or mismatched metrics schema", async () => withTemp(async (directory) => {
  const missing = await runVerifier(directory, ["target/train.py"], null);
  assert.equal(missing.outcome, "BLOCKED_INVALID_METRICS");
  const wrongRun = await runVerifier(directory, ["target/train.py"], metrics({ runId: "other" }));
  assert.match(wrongRun.errors.join(" "), /V3/);
}));

test("V4 rejects non-finite-style values and too few folds", async () => withTemp(async (directory) => {
  const invalid = await runVerifier(directory, ["target/train.py"], metrics({ cvScore: Number.NaN }));
  assert.match(invalid.errors.join(" "), /V3|V4/);
  const fewFolds = await runVerifier(directory, ["target/train.py"], metrics({ foldScores: [0.8] }));
  assert.match(fewFolds.errors.join(" "), /V4/);
}));

test("V5 rejects split hash, metric name, and seed mismatches", async () => withTemp(async (directory) => {
  const mismatch = await runVerifier(directory, ["target/train.py"], metrics({ splitHash: "wrong", metricName: "other", seed: 7 }));
  assert.match(mismatch.errors.join(" "), /V5/);
}));

test("V6 enforces maximize/minimize thresholds and reports overfit gap", async () => withTemp(async (directory) => {
  const noGain = await runVerifier(directory, ["target/train.py"], metrics({ cvScore: 0.705 }));
  assert.match(noGain.errors.join(" "), /V6/);
  const minimize = await runVerifier(directory, ["target/train.py"], metrics({ cvScore: 0.65, trainScore: 0.6 }), { configValue: config({ metricDirection: "minimize" }) });
  assert.equal(minimize.passed, true);
  assert.ok(minimize.overfitGap !== null && minimize.overfitGap > 0);
}));

function sonar(fetcher: typeof fetch, options: Partial<ConstructorParameters<typeof SonarQubeGate>[0]> = {}): SonarQubeGate {
  return new SonarQubeGate({ hostUrl: "https://sonar.invalid", projectKey: "project-key", pullRequest: "17", commitSha: "abc123", fetcher, now: () => 100, sleep: async () => undefined, timeoutMs: 10, ...options });
}

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
}

test("SonarQube fails closed for wrong revision, unreachable network, ERROR, and pending timeout", async () => {
  let wrongClock = 100;
  const wrongRevision = sonar(async () => jsonResponse({ pullRequests: [{ key: "17", commit: { sha: "old" } }] }), { now: () => wrongClock, sleep: async () => { wrongClock += 10; } });
  assert.equal((await wrongRevision.check()).result.status, "PENDING");
  const unreachable = sonar(async () => { throw new Error("network down"); });
  assert.equal((await unreachable.check()).result.status, "UNREACHABLE");
  const failing = sonar(async (input) => String(input).includes("project_pull_requests") ? jsonResponse({ pullRequests: [{ key: "17", commit: { sha: "abc123" } }] }) : jsonResponse({ projectStatus: { status: "ERROR" } }));
  assert.equal((await failing.check()).result.status, "ERROR");
  let clock = 100;
  const pending = sonar(async (input) => String(input).includes("project_pull_requests") ? jsonResponse({ pullRequests: [{ key: "17", commit: { sha: "abc123" } }] }) : jsonResponse({ projectStatus: { status: "PENDING" } }), { now: () => clock, sleep: async () => { clock += 10; } });
  assert.equal((await pending.check()).result.status, "PENDING");
});

test("SonarQube ERROR result carries failed conditions and issue details", async () => {
  const check = sonar(async (input) => {
    const url = String(input);
    if (url.includes("project_pull_requests")) return jsonResponse({ pullRequests: [{ key: "17", commit: { sha: "abc123" } }] });
    if (url.includes("qualitygates")) return jsonResponse({ projectStatus: { status: "ERROR", conditions: [{ metricKey: "new_reliability_rating", status: "ERROR", actualValue: "3" }, { metricKey: "new_coverage", status: "OK", actualValue: "90" }] } });
    return jsonResponse({ issues: [{ component: "target/train.py", line: 9, rule: "python:S1", message: "fix me" }] });
  });
  const { result } = await check.check();
  assert.equal(result.status, "ERROR");
  assert.deepEqual(result.failedConditions, ["SonarQube quality gate is ERROR", "Failed condition new_reliability_rating: actual 3", "target/train.py:9:python:S1:fix me"]);
});

test("SonarQube retries analysis discovery until the exact revision appears", async () => {
  let clock = 20;
  let analysisCalls = 0;
  const urls: URL[] = [];
  const check = sonar(async (input) => {
    const url = new URL(String(input));
    urls.push(url);
    if (url.pathname.endsWith("project_pull_requests/list")) {
      analysisCalls += 1;
      return jsonResponse({ pullRequests: [{ key: "17", commit: { sha: analysisCalls < 2 ? "older" : "abc123" } }] });
    }
    if (url.pathname.endsWith("qualitygates/project_status")) return jsonResponse({ projectStatus: { status: "OK" } });
    return jsonResponse({ issues: [] });
  }, { now: () => clock, sleep: async () => { clock += 5; }, timeoutMs: 20 });
  const result = await check.check();
  assert.equal(result.result.status, "OK");
  assert.equal(analysisCalls, 2);
  assert.ok(result.result.dashboardUrl?.includes("pullRequest=17"));
  const qualityUrl = urls.find((url) => url.pathname.endsWith("qualitygates/project_status"));
  assert.equal(qualityUrl?.searchParams.get("projectKey"), "project-key");
  assert.equal(qualityUrl?.searchParams.has("project"), false);
  assert.equal(result.result.checkedAt, new Date(clock).toISOString());
});

test("SonarQube exact revision and OK gate return issue feedback", async () => {
  const urls: string[] = [];
  const check = sonar(async (input) => {
    const url = String(input);
    urls.push(url);
    if (url.includes("project_pull_requests")) return jsonResponse({ pullRequests: [{ key: "17", commit: { sha: "abc123" } }] });
    if (url.includes("qualitygates")) return jsonResponse({ projectStatus: { status: "OK" } });
    return jsonResponse({ issues: [{ component: "src/a.ts", line: 4, rule: "x", message: "review" }] });
  });
  const result = await check.check();
  assert.equal(result.result.status, "OK");
  assert.deepEqual(result.retryFeedback, ["src/a.ts:4:x:review"]);
  assert.ok(urls.filter((url) => !url.includes("project_pull_requests")).every((url) => url.includes("pullRequest=17")));
});

test("draft PR only pushes and creates a draft; worktree uses exp branch and guarded commit", async () => {
  const commands: string[][] = [];
  const execute: CommandExecutor = async (command, args) => { commands.push([command, ...args]); return { stdout: command === "gh" && args[1] === "create" ? "https://example.invalid/pr/1" : "", stderr: "" }; };
  const pr = new GitHubDraftPullRequest(execute);
  assert.equal(await pr.publish({ repoDir: "/tmp/repo", branch: "exp/run-1", baseBranch: "main", runId: "run-1", title: "Run", body: "Summary" }), "https://example.invalid/pr/1");
  assert.ok(commands.some((command) => command[0] === "gh" && command.includes("--draft")));
  assert.equal(commands.some((command) => command.includes("merge")), false);
  const gitCalls: string[][] = [];
  const manager = new WorktreeManager({ repositoryDir: "/repo", worktreeRoot: "/tmp/wt", git: async (args) => { gitCalls.push(args); return args[0] === "diff" ? "target/train.py" : args[0] === "ls-files" ? "" : "deadbeef"; } });
  const worktree = await manager.create("run-1", "base-sha");
  assert.equal(worktree.branch, "exp/run-1");
  await worktree.commit("experiment", ["target/train.py"]);
  assert.ok(gitCalls.some((args) => args[0] === "add"));
  const listCalls: string[][] = [];
  const listingManager = new WorktreeManager({ repositoryDir: "/repo", worktreeRoot: "/tmp/wt", git: async (args) => { listCalls.push(args); return args[0] === "diff" ? "target/train.py\ntarget/evaluate.py" : "target/train.py\nnotes.txt"; } });
  const listed = await listingManager.create("run-2", "base-sha");
  assert.deepEqual(await listed.changedFiles(), ["notes.txt", "target/evaluate.py", "target/train.py"]);
  assert.ok(listCalls.some((args) => args[0] === "ls-files"));
  await assert.rejects(manager.create("../main", "base-sha"), /unsafe/);
});
