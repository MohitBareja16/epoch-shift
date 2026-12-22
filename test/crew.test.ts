import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Analyst, hypothesisFingerprint, OmegaReceiptMemory, parseHypothesis, type ReceiptMemory } from "../src/crew/analyst.ts";
import { createTirionModelRunner, type OmegaRunEvidence } from "../src/crew/tirion-model.ts";
import { buildLessons, memoryLine, pastFailures } from "../src/crew/lessons.ts";
import { Engineer } from "../src/crew/engineer.ts";
import { MorningEditor, parseMorningBrief, validateMorningBrief } from "../src/crew/morning-editor.ts";
import { DurableWorkflow, type WorkflowServices } from "../src/crew/workflow.ts";
import { loadCheckpoint, saveCheckpoint } from "../src/checkpoint.ts";
import type { ExperimentHypothesis, GateResult, RunHandle, RunReceipt, ShiftCheckpoint } from "../src/types.ts";
import type { VerificationResult } from "../src/gates/verifier.ts";

class MemoryFixture implements ReceiptMemory {
  readonly entries: string[] = [];
  async recall(): Promise<string[]> { return [...this.entries]; }
  async remember(summary: string): Promise<void> { this.entries.push(summary); }
}

const hypothesis: ExperimentHypothesis = {
  id: "hyp-1", title: "Tune regularization", category: "regularization", rationale: "Prior run overfit.",
  expectedDirection: "increase", plannedChange: "Increase regularization by one fixed step.", targetFiles: ["target/train.py"],
  fingerprint: hypothesisFingerprint("regularization", "Increase regularization by one fixed step."),
};

const passedVerification: VerificationResult = {
  passed: true, errors: [], outcome: "READY_FOR_REVIEW", metrics: {
    schemaVersion: 1, runId: "run-1", splitHash: "split", seed: 42, metricName: "harrell_c_index", cvScore: 0.8,
    trainScore: 0.9, foldScores: [0.7, 0.8], durationSeconds: 1, modelFamily: "fixture", featureCount: 2,
  }, delta: 0.1, overfitGap: 0.1,
};

function runnerFixture(counts: { submit: number; reattach: number }) {
  const handle: RunHandle = { runner: "local", runId: "run-1", submittedAt: new Date().toISOString(), artifactDir: "/tmp/out", pid: 321 };
  return {
    kind: "local" as const,
    async submit(): Promise<RunHandle> { counts.submit += 1; return handle; },
    async poll() { return { state: "completed" as const, checkedAt: new Date().toISOString() }; },
    async reattach() { counts.reattach += 1; return { state: "completed" as const, checkedAt: new Date().toISOString() }; },
    async fetchArtifacts() { return { metricsPath: "/tmp/out/metrics.json", logPath: "/tmp/out/train.log" }; },
    async cancel() {},
  };
}

function makeServices(counts: { propose: number; edit: number; commit: number; changed: number; verify: number; pr: number; sonar: number; receipt: number; submit: number; reattach: number }, verify: () => VerificationResult = () => passedVerification, gate: () => GateResult = () => ({ status: "OK", commitSha: "commit-1", checkedAt: new Date().toISOString() })): WorkflowServices {
  return {
    async propose() { counts.propose += 1; return hypothesis; },
    async edit() { counts.edit += 1; },
    async resetWorktree() {},
    async commit() { counts.commit += 1; return `commit-${counts.commit}`; },
    async changedFiles() { counts.changed += 1; return ["target/train.py"]; },
    async verify() { counts.verify += 1; return verify(); },
    runner: runnerFixture(counts),
    async createPullRequest() { counts.pr += 1; return "https://example.invalid/pr/1"; },
    async checkSonar() { counts.sonar += 1; return gate(); },
    async writeReceipt() { counts.receipt += 1; },
    async sleep() {},
  };
}

function counters() {
  return { propose: 0, edit: 0, commit: 0, changed: 0, verify: 0, pr: 0, sonar: 0, receipt: 0, submit: 0, reattach: 0 };
}

function workflowInput(directory: string, services: WorkflowServices) {
  return {
    shiftId: "shift-test", runId: "run-1", baseSha: "base-0", worktreeDir: join(directory, "worktree"), artifactDir: join(directory, "artifacts"),
    branch: "exp/run-1", startedAt: new Date().toISOString(), baselineScore: 0.7, bestScore: 0.7, receipts: [], services,
    runsDir: join(directory, "runs"), allowedEditPaths: ["target/train.py"], frozenPaths: ["target/evaluate.py"], seed: 42,
  };
}

test("analyst validates one offline hypothesis and deduplicates fingerprints", async () => {
  const memory = new MemoryFixture();
  const analyst = new Analyst(memory);
  const proposal = await analyst.propose({ model: "unused", allowedEditPaths: ["target/train.py"], receipts: [], seenFingerprints: [], offline: true });
  assert.equal(proposal.fingerprint, hypothesisFingerprint(proposal.category, proposal.plannedChange));
  const fenced = parseHypothesis(["```json", JSON.stringify(proposal), "```"].join("\n"), ["target/train.py"]);
  assert.equal(fenced.fingerprint, proposal.fingerprint);
  await assert.rejects(analyst.propose({ model: "unused", allowedEditPaths: ["target/train.py"], receipts: [], seenFingerprints: [proposal.fingerprint], offline: true }), /duplicate/);
});

test("Omega file memory stores and recalls receipt summaries offline", async () => {
  const directory = await mkdtemp(join(tmpdir(), "epochshift-memory-"));
  try {
    const memory = new OmegaReceiptMemory(join(directory, "memory.json"));
    await memory.remember("prior run had an overfit gap");
    assert.deepEqual(await memory.recall(), ["prior run had an overfit gap"]);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("engineer sends bounded shell-free Tirion prompt with retry feedback", async () => {
  let command = "";
  let args: string[] = [];
  const engineer = new Engineer(async (receivedCommand, receivedArgs, options) => {
    command = receivedCommand;
    args = receivedArgs;
    assert.equal(options.shell, false);
    assert.equal(options.timeout, 5000);
    return { stdout: "{}", stderr: "" };
  });
  await engineer.edit({ worktreeDir: "/tmp/worktree", hypothesis, allowedEditPaths: ["target/train.py"], frozenPaths: ["target/evaluate.py"], retryFeedback: "Fix the split hash mismatch", pastFailures: ["run-004, stopped at quality gate: unused import"], timeoutMs: 5000 });
  assert.equal(command, "tirion");
  assert.ok(args.includes("--access") && args.includes("workspace"));
  assert.equal(args[args.indexOf("--format") + 1], "result-json");
  assert.ok(args.includes("--ephemeral"));
  assert.ok(args[args.indexOf("-p") + 1].includes("Fix the split hash mismatch"));
  assert.match(args[args.indexOf("-p") + 1] ?? "", /do not repeat them: run-004/);
  assert.match(args[args.indexOf("-p") + 1] ?? "", /compiles with python3 -m py_compile; do not run test suites or training/);
});

test("morning editor offline response cannot add numeric values", async () => {
  const editor = new MorningEditor();
  const brief = await editor.write({ model: "unused", stats: { passedRuns: 4 }, offline: true });
  assert.equal(brief.nextNightQueue.length, 2);
  assert.deepEqual(validateMorningBrief({ narrative: "Review run-003 and Day-99; PR #4 uses v2.", nextNightQueue: ["Check hyp-003"] }), { narrative: "Review run-003 and Day-99; PR #4 uses v2.", nextNightQueue: ["Check hyp-003"] });
  assert.throws(() => validateMorningBrief({ narrative: "Score was 0.92", nextNightQueue: [] }), /metric-like/);
  assert.throws(() => validateMorningBrief({ narrative: "Gain was 12%", nextNightQueue: [] }), /metric-like/);
  const fenced = ["```json", JSON.stringify({ narrative: "Review run-003.", nextNightQueue: [] }), "```"].join("\n");
  assert.equal(parseMorningBrief(fenced).narrative, "Review run-003.");
});

test("workflow checkpoints every step and writes a verified receipt", async () => {
  const directory = await mkdtemp(join(tmpdir(), "epochshift-workflow-"));
  try {
    const count = counters();
    const services = makeServices(count);
    const result = await new DurableWorkflow(services).run(workflowInput(directory, services));
    assert.equal(result.receipt?.outcome, "READY_FOR_REVIEW");
    assert.deepEqual(result.checkpoint.completedRunIds, ["run-1"]);
    assert.equal(count.submit, 1);
    assert.equal(count.edit, 1);
    assert.equal(count.receipt, 1);
    assert.deepEqual(await loadCheckpoint("shift-test", join(directory, "runs")), result.checkpoint);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("workflow starts run-001 cleanly from a baseline-only checkpoint", async () => {
  const directory = await mkdtemp(join(tmpdir(), "epochshift-baseline-resume-"));
  try {
    const count = counters();
    const services = makeServices(count);
    const now = new Date().toISOString();
    const baselineOnly: ShiftCheckpoint = {
      schemaVersion: 1, shiftId: "shift-test", startedAt: now, updatedAt: now,
      baseline: { score: 0.7, splitHash: "split", seed: 42, commitSha: "base-0" },
      bestScore: 0.7, bestRunId: "run-000", completedRunIds: ["run-000"], seenHypothesisFingerprints: [], activeRun: null,
    };
    await saveCheckpoint("shift-test", baselineOnly, join(directory, "runs"));
    const input = { ...workflowInput(directory, services), runId: "run-001", branch: "exp/run-001" };
    const result = await new DurableWorkflow(services).run(input);
    assert.equal(result.receipt?.runId, "run-001");
    assert.deepEqual(result.checkpoint.completedRunIds, ["run-000", "run-001"]);
    assert.equal(count.propose, 1);
    assert.equal(count.submit, 1);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("workflow resume reattaches RUNNING handle without repeating Tirion or submit", async () => {
  const directory = await mkdtemp(join(tmpdir(), "epochshift-resume-"));
  try {
    const count = counters();
    const services = makeServices(count);
    const activeCheckpoint: ShiftCheckpoint = {
      schemaVersion: 1, shiftId: "shift-test", startedAt: new Date().toISOString(), updatedAt: new Date().toISOString(), baseline: null,
      bestScore: 0.7, bestRunId: null, completedRunIds: [], seenHypothesisFingerprints: [hypothesis.fingerprint],
      activeRun: { runId: "run-1", attempt: 0, step: "RUNNING", branch: "exp/run-1", worktreeDir: join(directory, "worktree"), commitSha: "commit-1", hypothesis, runnerHandle: { runner: "local", runId: "run-1", submittedAt: new Date().toISOString(), artifactDir: join(directory, "artifacts"), pid: 321 }, draftPrUrl: null, lastFailureFeedback: null },
    };
    await saveCheckpoint("shift-test", activeCheckpoint, join(directory, "runs"));
    const result = await new DurableWorkflow(services).run(workflowInput(directory, services));
    assert.equal(result.receipt?.outcome, "READY_FOR_REVIEW");
    assert.equal(count.submit, 0);
    assert.equal(count.reattach, 1);
    assert.equal(count.edit, 0);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("workflow records DISCARDED_NO_GAIN without retrying", async () => {
  const directory = await mkdtemp(join(tmpdir(), "epochshift-no-gain-"));
  try {
    const count = counters();
    const discarded: VerificationResult = { ...passedVerification, passed: false, errors: ["V6 improvement below minDelta"], outcome: "DISCARDED_NO_GAIN" };
    const services = makeServices(count, () => discarded);
    const result = await new DurableWorkflow(services).run(workflowInput(directory, services));
    assert.equal(result.receipt?.outcome, "DISCARDED_NO_GAIN");
    assert.equal(result.receipt?.attempt, 0);
    assert.equal(count.edit, 1);
    assert.equal(count.submit, 1);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("workflow allows exactly one revision attempt on a failed verification", async () => {
  const directory = await mkdtemp(join(tmpdir(), "epochshift-revision-"));
  try {
    const count = counters();
    const invalid: VerificationResult = { ...passedVerification, passed: false, errors: ["V5 bad splitHash"], outcome: "BLOCKED_INVALID_METRICS" };
    const services = makeServices(count, () => count.verify === 1 ? invalid : passedVerification);
    const result = await new DurableWorkflow(services).run(workflowInput(directory, services));
    assert.equal(result.receipt?.attempt, 1);
    assert.equal(result.receipt?.outcome, "READY_FOR_REVIEW");
    assert.equal(count.edit, 2);
    assert.equal(count.submit, 2);
    assert.equal(count.propose, 1);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("workflow records unexpected step errors as blocked and lets the next run proceed", async () => {
  const boom = async (): Promise<never> => { throw new Error("boom ghp_abcdefghijklmnopqrstuv"); };
  const cases: Array<[string, (services: WorkflowServices) => void, RunReceipt["outcome"]]> = [
    ["propose", (services) => { services.propose = boom; }, "BLOCKED_TIRION"],
    ["edit", (services) => { services.edit = boom; }, "BLOCKED_TIRION"],
    ["submit", (services) => { services.runner.submit = boom; }, "BLOCKED_RUNNER"],
    ["fetch", (services) => { services.runner.fetchArtifacts = boom; }, "BLOCKED_RUNNER"],
    ["pr", (services) => { services.createPullRequest = boom; }, "BLOCKED_GATE"],
  ];
  for (const [name, sabotage, outcome] of cases) {
    const directory = await mkdtemp(join(tmpdir(), `epochshift-fail-${name}-`));
    try {
      const failing = makeServices(counters());
      sabotage(failing);
      const failed = await new DurableWorkflow(failing).run(workflowInput(directory, failing));
      assert.equal(failed.receipt?.outcome, outcome, name);
      assert.match(failed.receipt?.honestNote ?? "", /boom \[REDACTED\]/);
      assert.equal(failed.checkpoint.activeRun, null);
      assert.equal(failed.checkpoint.bestScore, 0.7);
      const healthy = makeServices(counters());
      const next = await new DurableWorkflow(healthy).run({ ...workflowInput(directory, healthy), runId: "run-2", branch: "exp/run-2" });
      assert.equal(next.receipt?.outcome, "READY_FOR_REVIEW");
      assert.deepEqual(next.checkpoint.completedRunIds, ["run-1", "run-2"]);
    } finally { await rm(directory, { recursive: true, force: true }); }
  }
});

test("workflow waits the configured interval before every runner poll", async () => {
  const directory = await mkdtemp(join(tmpdir(), "epochshift-poll-"));
  try {
    const services = makeServices(counters());
    const sleeps: number[] = [];
    let polls = 0;
    services.sleep = async (milliseconds) => { sleeps.push(milliseconds); };
    services.runner.poll = async () => { polls += 1; return { state: polls < 3 ? "running" : "completed", checkedAt: new Date().toISOString() }; };
    await new DurableWorkflow(services).run({ ...workflowInput(directory, services), pollIntervalMs: 30_000 });
    assert.deepEqual(sleeps, [30_000, 30_000, 30_000]);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("workflow resets to a known commit, blocks scope violations before commit, and retries once", async () => {
  const directory = await mkdtemp(join(tmpdir(), "epochshift-scope-"));
  try {
    const count = counters();
    const services = makeServices(count);
    const resets: string[] = [];
    services.resetWorktree = async (_directory, commitSha) => { resets.push(commitSha); };
    services.changedFiles = async () => count.edit === 1 ? ["target/evaluate.py", "target/train.py"] : ["target/train.py"];
    const result = await new DurableWorkflow(services).run({ ...workflowInput(directory, services), baseRunId: "run-000" });
    assert.equal(result.receipt?.outcome, "READY_FOR_REVIEW");
    assert.equal(result.receipt?.attempt, 1);
    assert.equal(result.receipt?.baseRunId, "run-000");
    assert.equal(count.commit, 1);
    assert.deepEqual(resets, ["base-0", "base-0"]);
    assert.equal(result.checkpoint.bestCommitSha, "commit-1");
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("gate revision keeps the committed candidate as its starting point", async () => {
  const directory = await mkdtemp(join(tmpdir(), "epochshift-gate-revision-"));
  try {
    const count = counters();
    const services = makeServices(count, () => passedVerification, () => ({ status: count.sonar === 1 ? "ERROR" : "OK", commitSha: "sha", failedConditions: ["fix line 9"], checkedAt: new Date().toISOString() }));
    const resets: string[] = [];
    services.resetWorktree = async (_directory, commitSha) => { resets.push(commitSha); };
    const result = await new DurableWorkflow(services).run(workflowInput(directory, services));
    assert.equal(result.receipt?.outcome, "READY_FOR_REVIEW");
    assert.deepEqual(resets, ["base-0", "commit-1"]);
    assert.equal(result.checkpoint.bestCommitSha, "commit-2");
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("analyst runs through Omega, sees code and history, and corrects one bad answer", async () => {
  const prompts: string[] = [];
  const evidence: OmegaRunEvidence[] = [];
  const { fingerprint: _fingerprint, ...proposal } = hypothesis;
  const runner = createTirionModelRunner(async (_command, args) => {
    prompts.push(args[args.indexOf("-p") + 1] ?? "");
    return { stdout: JSON.stringify({ final_text: prompts.length === 1 ? "not json" : JSON.stringify(proposal) }), stderr: "" };
  }, { onRun: async (entry) => { evidence.push(entry); } });
  const result = await new Analyst(new MemoryFixture(), runner).propose({ model: "tirion", allowedEditPaths: ["target/train.py"], receipts: [], seenFingerprints: [], currentSource: "learning_rate=0.08" });
  assert.equal(result.fingerprint, hypothesis.fingerprint);
  assert.equal(prompts.length, 2);
  assert.match(prompts[0] ?? "", /learning_rate=0\.08/);
  assert.match(prompts[1] ?? "", /rejectedAnswerReason\\*":\\*"[^n]/);
  assert.equal(evidence.length, 2);
  assert.ok(evidence.every((entry) => entry.runId && entry.traceId));
});

function finishedRun(runId: string, outcome: RunReceipt["outcome"], score: number | null, delta: number | null, extra: Partial<RunReceipt> = {}): RunReceipt {
  return {
    schemaVersion: 1, shiftId: "s", runId, attempt: 0, outcome, hypothesis: outcome === "BASELINE" ? null : { ...hypothesis, title: `Idea ${runId}` }, branch: "b", commitSha: null, changedFiles: [], runnerHandle: null,
    metrics: score === null ? null : { schemaVersion: 1, runId, splitHash: "split", seed: 42, metricName: "harrell_c_index", cvScore: score, trainScore: score + 0.1, foldScores: [score, score], durationSeconds: 1, modelFamily: "fixture", featureCount: 2 },
    baselineScore: 0.6, previousBestScore: 0.6, deltaFromBest: delta, overfitGap: 0.1, verifierErrors: [], sonarGate: null, draftPrUrl: null, startedAt: `2026-12-22T0${runId.at(-1)}:00:00.000Z`, finishedAt: "2026-12-22T09:00:00.000Z", durationSeconds: 1, honestNote: "Kernel crashed", baseRunId: "run-000", ...extra,
  };
}

test("lessons carry outcomes, failures, and the learning curve into the next proposal", async () => {
  const receipts = [
    finishedRun("run-000", "BASELINE", 0.6, 0), finishedRun("run-001", "READY_FOR_REVIEW", 0.62, 0.02), finishedRun("run-002", "DISCARDED_NO_GAIN", 0.58, -0.04), finishedRun("run-003", "BLOCKED_RUNNER", null, null),
    finishedRun("run-004", "BLOCKED_GATE", 0.63, 0.01, { sonarGate: { status: "ERROR", commitSha: "c", checkedAt: "", failedConditions: ["target/train.py:9: unused import"] } }),
  ];
  const curves = { roc: { auc: 0.7, x: [], y: [] }, cvInterval: [0.6, 0.64], learningCurve: { iterations: [1, 20, 60], train: [0.7, 0.6, 0.5], validation: [0.7, 0.64, 0.67] }, importance: [{ name: "AGE", drop: 0.02 }] } as unknown as Parameters<typeof buildLessons>[2];
  const lessons = buildLessons(receipts, "run-001", curves);
  assert.deepEqual(lessons.runs.map((run) => run.lesson.split(/[.:]/)[0]), ["Starting point", "It worked and is already in currentSource", "It lowered the score", "The idea was never fairly tested, so it is still open", "The idea scored well but was rejected for another reason, so it is worth retrying without that problem"]);
  assert.equal(lessons.categories.regularization, "4 tried, 1 accepted, best change +0.0200");
  assert.match(JSON.stringify(lessons.currentModel), /"validationLossLowestAt":20.*later iterations overfit.*AGE/);
  assert.deepEqual(pastFailures(receipts).map((line) => line.slice(0, 7)), ["run-003", "run-004"]);
  assert.match(memoryLine(receipts[2] as RunReceipt, receipts), /run-002 outcome: Idea run-002 -> No gain\..*lowered the score/);
  let prompt = "";
  const { fingerprint: _fingerprint, ...proposal } = hypothesis;
  const runner = createTirionModelRunner(async (_command, args) => { prompt = args[args.indexOf("-p") + 1] ?? ""; return { stdout: JSON.stringify({ final_text: JSON.stringify({ ...proposal, basedOnRuns: ["run-001", "run-001", "run-099", 7] }) }), stderr: "" }; });
  const result = await new Analyst(new MemoryFixture(), runner).propose({ model: "tirion", allowedEditPaths: ["target/train.py"], receipts, lessons, seenFingerprints: [] });
  assert.match(prompt, /unused import/);
  assert.match(prompt, /validationLossLowestAt/);
  assert.deepEqual(result.basedOnRuns, ["run-001"]);
});
