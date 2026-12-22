import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DurableWorkflow, type WorkflowInput, type WorkflowServices } from "../src/crew/workflow.ts";
import type { VerificationResult } from "../src/gates/verifier.ts";
import type { ExperimentHypothesis, RunHandle } from "../src/types.ts";

const STEP_IDS = ["propose", "edit", "scope", "train", "verify", "publish", "gate", "record"];

const hypothesis: ExperimentHypothesis = {
  id: "hyp-1", title: "Tune regularization", category: "regularization", rationale: "Prior run overfit.",
  expectedDirection: "increase", plannedChange: "Increase regularization by one fixed step.", targetFiles: ["target/train.py"], fingerprint: "fp-1",
};

const passed: VerificationResult = {
  passed: true, errors: [], outcome: "READY_FOR_REVIEW", metrics: {
    schemaVersion: 1, runId: "run-1", splitHash: "split", seed: 42, metricName: "harrell_c_index", cvScore: 0.8,
    trainScore: 0.9, foldScores: [0.7, 0.8], durationSeconds: 1, modelFamily: "fixture", featureCount: 2,
  }, delta: 0.1, overfitGap: 0.1,
};

function fixture() {
  const count = { propose: 0, edit: 0, commit: 0, submit: 0, poll: 0, reattach: 0, verify: 0, pr: 0, sonar: 0, receipt: 0 };
  const now = (): string => new Date().toISOString();
  const handle: RunHandle = { runner: "local", runId: "run-1", submittedAt: now(), artifactDir: "/tmp/out", pid: 321 };
  const services: WorkflowServices = {
    async propose() { count.propose += 1; return hypothesis; },
    async edit() { count.edit += 1; },
    async resetWorktree() {},
    async commit() { count.commit += 1; return `commit-${count.commit}`; },
    async changedFiles() { return ["target/train.py"]; },
    async verify() { count.verify += 1; return passed; },
    runner: {
      kind: "local",
      async submit() { count.submit += 1; return handle; },
      async poll() { count.poll += 1; return { state: "completed", checkedAt: now() }; },
      async reattach() { count.reattach += 1; return { state: "completed", checkedAt: now() }; },
      async fetchArtifacts() { return { metricsPath: "/tmp/out/metrics.json", logPath: "/tmp/out/train.log" }; },
      async cancel() {},
    },
    async createPullRequest() { count.pr += 1; return "https://example.invalid/pr/1"; },
    async checkSonar() { count.sonar += 1; return { status: "OK", commitSha: "commit-1", checkedAt: now() }; },
    async writeReceipt() { count.receipt += 1; },
    async sleep() {},
  };
  return { count, services };
}

/** A call that never returns, standing in for a killed process: the run that awaits it is abandoned. */
function hang(): { reached: Promise<void>; call: () => Promise<never> } {
  let arrived = (): void => {};
  const reached = new Promise<void>((resolve) => { arrived = resolve; });
  return { reached, call: () => { arrived(); return new Promise<never>(() => {}); } };
}

async function withShift(body: (input: (services: WorkflowServices) => WorkflowInput, shiftDir: string) => Promise<void>): Promise<void> {
  const directory = await mkdtemp(join(tmpdir(), "epochshift-omega-"));
  const input = (services: WorkflowServices): WorkflowInput => ({
    shiftId: "shift-test", runId: "run-1", baseSha: "base-0", worktreeDir: join(directory, "worktree"), artifactDir: join(directory, "artifacts"),
    branch: "exp/run-1", startedAt: new Date().toISOString(), baselineScore: 0.7, bestScore: 0.7, receipts: [], services,
    runsDir: join(directory, "runs"), allowedEditPaths: ["target/train.py"], frozenPaths: ["target/evaluate.py"], seed: 42,
  });
  try {
    await body(input, join(directory, "runs", "shift-test"));
  } finally { await rm(directory, { recursive: true, force: true }); }
}

/** Run until `hung` is called, then leave that run behind. */
async function crash(input: WorkflowInput, hung: { reached: Promise<void> }): Promise<void> {
  await Promise.race([hung.reached, new DurableWorkflow(input.services).run(input).then(() => assert.fail("run finished before the crash point"))]);
}

async function events(shiftDir: string): Promise<Array<{ event: string; detail: Record<string, unknown> }>> {
  return (await readFile(join(shiftDir, "events.jsonl"), "utf8")).trim().split("\n").map((line) => JSON.parse(line));
}

async function finishedSteps(shiftDir: string): Promise<unknown[]> {
  return (await events(shiftDir)).filter((entry) => entry.event === "omega_step_finished").map((entry) => entry.detail.step);
}

function omegaPath(shiftDir: string, attempt: number): string {
  return join(shiftDir, "omega", `run-1-a${attempt}.json`);
}

test("happy path runs every step once and leaves a finished Omega checkpoint", async () => {
  await withShift(async (input, shiftDir) => {
    const { count, services } = fixture();
    const result = await new DurableWorkflow(services).run(input(services));
    assert.equal(result.receipt?.outcome, "READY_FOR_REVIEW");
    assert.deepEqual(count, { propose: 1, edit: 1, commit: 1, submit: 1, poll: 1, reattach: 0, verify: 1, pr: 1, sonar: 1, receipt: 1 });
    assert.deepEqual(await finishedSteps(shiftDir), STEP_IDS);
    const saved = await readFile(omegaPath(shiftDir, 0), "utf8");
    assert.equal(JSON.parse(saved).phase, "finished");
    assert.ok(!saved.includes(hypothesis.plannedChange) && !saved.includes("example.invalid"));
    assert.equal((await stat(omegaPath(shiftDir, 0))).mode & 0o777, 0o600);
  });
});

test("a blocked step routes straight to record", async () => {
  await withShift(async (input, shiftDir) => {
    const { count, services } = fixture();
    services.changedFiles = async () => [];
    const result = await new DurableWorkflow(services).run(input(services));
    assert.equal(result.receipt?.outcome, "BLOCKED_TIRION");
    assert.equal(result.receipt?.honestNote, "Tirion produced no diff");
    assert.deepEqual([count.submit, count.verify, count.pr, count.sonar], [0, 0, 0, 0]);
    assert.deepEqual(await finishedSteps(shiftDir), ["propose", "edit", "record"]);
  });
});

test("an unexpected error is recorded and its text stays out of the Omega checkpoint", async () => {
  await withShift(async (input, shiftDir) => {
    const { count, services } = fixture();
    services.runner.submit = async () => { throw new Error("private-detail"); };
    const result = await new DurableWorkflow(services).run(input(services));
    assert.equal(result.receipt?.outcome, "BLOCKED_RUNNER");
    assert.equal(count.verify, 0);
    assert.ok(!(await readFile(omegaPath(shiftDir, 0), "utf8")).includes("private-detail"));
  });
});

test("restart after a crash following edit does not propose or edit again", async () => {
  await withShift(async (input, shiftDir) => {
    const { count, services } = fixture();
    const hung = hang();
    // The first changedFiles call belongs to edit, the second to scope.
    let calls = 0;
    services.changedFiles = async () => (++calls === 2 ? hung.call() : ["target/train.py"]);
    await crash(input(services), hung);
    const result = await new DurableWorkflow(services).run(input(services));
    assert.equal(result.receipt?.outcome, "READY_FOR_REVIEW");
    assert.deepEqual([count.propose, count.edit, count.commit], [1, 1, 1]);
    const resumed = (await events(shiftDir)).find((entry) => entry.event === "omega_workflow_resumed");
    assert.deepEqual(resumed?.detail, { attempt: 0, completedStepIds: ["input", "propose", "edit"], nextStepIds: ["scope"] });
    assert.deepEqual(await finishedSteps(shiftDir), STEP_IDS);
  });
});

test("restart after a crash during training reattaches and submits once", async () => {
  await withShift(async (input, shiftDir) => {
    const { count, services } = fixture();
    const hung = hang();
    services.runner.poll = hung.call;
    await crash(input(services), hung);
    const result = await new DurableWorkflow(services).run(input(services));
    assert.equal(result.receipt?.outcome, "READY_FOR_REVIEW");
    assert.deepEqual([count.submit, count.reattach], [1, 1]);
    const names = (await events(shiftDir)).map((entry) => entry.event);
    assert.ok(names.includes("omega_workflow_resumed") && names.includes("runner_reattached"));
  });
});

test("restart after a crash between a blocked step and record keeps the outcome", async () => {
  await withShift(async (input) => {
    const { count, services } = fixture();
    services.verify = async () => ({ ...passed, passed: false, errors: ["V6 improvement below minDelta"], outcome: "DISCARDED_NO_GAIN" });
    const hung = hang();
    services.writeReceipt = hung.call;
    await crash(input(services), hung);
    services.writeReceipt = async () => {};
    const result = await new DurableWorkflow(services).run(input(services));
    assert.equal(result.receipt?.outcome, "DISCARDED_NO_GAIN");
    assert.equal(result.receipt?.honestNote, "V6 improvement below minDelta");
    assert.equal(result.receipt?.metrics?.cvScore, 0.8);
    assert.deepEqual([count.submit, count.pr], [1, 0]);
  });
});

for (const [name, damage] of [
  ["is missing", null],
  ["is corrupt", () => "{not json"],
  ["has another graph fingerprint", (saved: string) => JSON.stringify({ ...JSON.parse(saved), graphFingerprint: "other" })],
  ["names unknown steps", (saved: string) => JSON.stringify({ ...JSON.parse(saved), nextNodeIds: ["nowhere"] })],
  ["is ahead of the shift checkpoint", (saved: string) => JSON.stringify({ ...JSON.parse(saved), completedNodeIds: ["input", "propose", "edit", "scope", "train"], nextNodeIds: ["verify"] })],
] as const) {
  test(`an Omega checkpoint that ${name} falls back to the shift checkpoint`, async () => {
    await withShift(async (input, shiftDir) => {
      const { count, services } = fixture();
      const hung = hang();
      let calls = 0;
      services.changedFiles = async () => (++calls === 2 ? hung.call() : ["target/train.py"]);
      await crash(input(services), hung);
      const path = omegaPath(shiftDir, 0);
      if (damage) await writeFile(path, damage(await readFile(path, "utf8")));
      else await rm(path);
      const result = await new DurableWorkflow(services).run(input(services));
      assert.equal(result.receipt?.outcome, "READY_FOR_REVIEW");
      assert.deepEqual([count.propose, count.edit, count.submit, count.receipt], [1, 1, 1, 1]);
      assert.equal(JSON.parse(await readFile(path, "utf8")).phase, "finished");
    });
  });
}

test("a SonarQube ERROR gate sends its feedback to edit and succeeds on attempt 1", async () => {
  await withShift(async (input, shiftDir) => {
    const { count, services } = fixture();
    const feedback: Array<string | null | undefined> = [];
    services.edit = async (edit) => { feedback.push(edit.retryFeedback); };
    services.checkSonar = async () => ({ status: ++count.sonar === 1 ? "ERROR" : "OK", commitSha: "sha", failedConditions: ["fix line 9"], checkedAt: new Date().toISOString() });
    const result = await new DurableWorkflow(services).run(input(services));
    assert.equal(result.receipt?.outcome, "READY_FOR_REVIEW");
    assert.equal(result.receipt?.attempt, 1);
    assert.deepEqual(feedback, [null, "fix line 9"]);
    assert.deepEqual([count.propose, count.submit, count.receipt], [1, 2, 1]);
    for (const attempt of [0, 1]) assert.equal(JSON.parse(await readFile(omegaPath(shiftDir, attempt), "utf8")).phase, "finished");
  });
});
