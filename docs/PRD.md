# EpochShift — Product Requirements Document (PRD)

> **Tagline:** *Go to sleep at 4 AM with a baseline model. Wake up to a ranked experiment leaderboard, CV graphs, and a SonarQube-gated draft PR.*

| Field | Value |
| :--- | :--- |
| **Project Name** | EpochShift (`MohitBareja16/my-night-shift`) |
| **Event** | WeMakeDevs **Night Shift** Hackathon (Dec 17–23, 2026, IST) |
| **Submission Deadline** | Wednesday, December 23, 2026 · 11:59 PM IST |
| **Primary Coding Agent** | Tirion (Sonar) |
| **Agent Orchestrator** | Omega (`@future-agi/omega-core`, `@future-agi/omega-sdk`, `@future-agi/omega-memory` v1.8.0) |
| **Code Quality Gate** | SonarQube Cloud (`MohitBareja16_my-night-shift`, Automatic Analysis) |
| **Initial Runners** | `KaggleRunner` (**primary overnight runner**, Kaggle CLI `2.2.5`) + `LocalRunner` (offline synthetic smoke tests & CI) |
| **Target Competition** | [`novartis-breastcancer`](https://www.kaggle.com/competitions/novartis-breastcancer/overview) ($50k Featured · Day-99 landmark survival ranking · Harrell's C-index `maximize`) |
| **License** | MIT |
| **Status** | Pre-build Specification (Dec 20, 2026) |

---

## 1. Problem Statement

ML/DL engineers and Kaggle competitors hit the same painful loop every night:
1. You kick off a training run at 3–4 AM, pass out exhausted, and wake up to either a single finished run or a silent crash (`OOM`, `NaN` loss, bad edit, API drop).
2. Next afternoon, you burn hours reconstructing *which* hyperparameters ran, *what* changed in the code, whether the train/validation split drifted (silent data leakage), and *what* to try next.
3. Unsupervised AI-edited training scripts routinely introduce hidden ML bugs: unseeded randomness, swallowed exceptions hiding `NaN`s, hardcoded paths/tokens, unclosed files, or spaghetti code that breaks reproducibility.

**EpochShift** solves this with a durable, crash-safe overnight crew of AI agents that runs **disciplined, single-variable ML experiments**, verifies every result with **deterministic code** (never LLM vibes), enforces **production-grade ML code hygiene via SonarQube Cloud**, and leaves an **honest Morning Report** with logs, graphs, and draft PRs for human review.

---

## 2. Target Users

* **Kaggle / ML competition participants** who want safe, repeatable overnight iteration on tabular/CV/NLP baselines.
* **ML/DL engineers & researchers** running long experiments who want crash-safe orchestration, strict CV comparability, and clean git history for every hypothesis.
* **Solo devs & students** who go to sleep after getting a baseline working and want to wake up ready to submit or review concrete, verified improvements.

---

## 3. Sponsor Stack — Load-Bearing Roles

Remove any one of the three tools and EpochShift loses a core guarantee:

| Tool | Exact Responsibility | What It Does **NOT** Do |
| :--- | :--- | :--- |
| **Omega** *(Future AGI)* | Orchestrates the 4-role crew, enforces role boundaries, stores experiment history in memory, checkpoints every superstep to disk, handles **crash recovery / pull-the-plug resume**, and logs governed receipts to `runs/`. | Does **not** edit training code directly or invent metric verdicts. |
| **Tirion** *(Sonar)* | Runs headlessly (`tirion --prompt`) inside an **isolated git worktree/branch** to implement **one hypothesis at a time** in the allowed training file(s). Also used as the primary coding tool to build EpochShift itself. | Does **not** merge branches, touch `main`, change split logic, or run outside the allowed file list. |
| **SonarQube Cloud** *(Sonar)* | Enforces **production-grade ML code hygiene** on every candidate commit (no leaked Kaggle/API keys, no unclosed files, no high-complexity spaghetti, no silent bugs / broad `except:` blocks swallowing `NaN` crashes). A candidate is **NOT promoted to `best` or marked ready for review unless BOTH its CV metric beats baseline AND SonarQube passes.** Also gates `my-night-shift`'s own `main` branch. | Does **not** critique neural-network architecture math (e.g., choosing cosine vs. step LR). ML hypothesis critique belongs to the **Analyst** agent. |

---

## 4. Product Scope

### 4.1 In Scope (v1 — Hackathon MVP)
1. **ML target project for [`novartis-breastcancer`](https://www.kaggle.com/competitions/novartis-breastcancer/overview)** bundled in `target/` — relational Day-99 landmark survival tables (`train.csv` + `ECG`, `ECOG`, `PriorMED`, `PriorRAD`, `PriorSUR`, `QS1`, `QS2`, `VS`, ~1.2 MB total), metric **Harrell's C-index (`maximize`)** on `(PROGRESS, PROGRESSDAY)`, **never redistributed in GitHub** (mounted directly inside Kaggle via `competition_sources: ["novartis-breastcancer"]`). Offline CI/tests use a tiny synthetic survival fixture generated in code.
2. **4-Role Omega Crew** (`Analyst`, `Engineer`, `Gatekeeper`, `Morning Editor`) running on a **checkpointed, crash-safe workflow**.
3. **Pluggable `RunnerAdapter` interface** with **two working real implementations**:
   * **`KaggleRunner` (primary overnight runner):** pushes a **private** versioned kernel via `kaggle` CLI (`kernels push`) with `competition_sources: ["novartis-breastcancer"]`, runs training on **Kaggle's compute** (CPU/GPU — no laptop GPU needed!), polls status (`kernels status`), fetches outputs & metrics (`kernels output`), and survives controller restarts by re-attaching to the saved kernel slug + version.
   * **`LocalRunner` (fast smoke/CI runner):** spawns the isolated Python training script against a synthetic survival fixture (or local user-downloaded data), persists PID/run-id, supports mid-run re-attach / clean recovery, streams stdout/stderr to `runs/`.
4. **Isolated git worktree per experiment** (`exp/run-XXX`) so `main` is never modified by unattended agents.
5. **Deterministic Verifier (pure code, zero LLM calls)**:
   * Checks allowed-file boundaries (no changes to split generator, evaluator, or runner scripts).
   * Checks metric JSON validity (finite numbers, no `NaN`/`inf`).
   * Checks `split_hash` equality with baseline (apples-to-apples CV, leakage tripwire).
   * Checks improvement `delta >= min_delta` (higher-is-better or lower-is-better per config).
   * Verifies `seed` and exact `git_sha` recorded.
6. **SonarQube Cloud Quality Gate check** on every promoted candidate branch/draft PR (`PASS` required; `ERROR`, `PENDING`, or unreachable keeps the candidate `BLOCKED_GATE` — never silently treated as passing).
7. **Bounded retries:** if a candidate fails verification or SonarQube gate with actionable feedback, Tirion gets **at most 1 revision attempt**. If it fails again, status is `BLOCKED` and the shift moves on.
8. **Human-in-the-loop safety:** **never auto-merges.** Opens/updates draft PRs only; human approves and merges in the morning.
9. **Morning Report** (`runs/<shift-id>/report.html` + `report.md`) with real graphs (CV progression curve, train-vs-val gap, kept vs discarded vs blocked breakdown), diffs, SonarQube statuses, and an **honest failures/blockers** section.
10. **Pull-the-plug recovery:** lockfile + per-step checkpoint persistence so killing the process mid-run (e.g. `SIGKILL` / `SIGTERM`) and restarting resumes without re-calling Tirion or launching duplicate training jobs.

### 4.2 Out of Scope (v1 — Explicitly Deferred)
* **Google Colab runner:** Colab has no official headless job API; attempting browser automation is fragile and out of scope for v1. Documented only as a future `RunnerAdapter` target.
* **Cloud GPU runners (AWS/GCP/Modal/RunPod):** Interface designed for them (`RunnerAdapter`), **not** implemented or faked in v1.
* **Auto-merging PRs** or **auto-submitting to live Kaggle competition leaderboards**.
* **Distributed multi-node training** or heavy deep learning frameworks (`torch` is not currently installed in this environment).
* **Custom SonarQube Quality Gate modification** (strictly forbidden by hackathon rules).

---

## 5. Functional Requirements

| ID | Requirement | Priority | Acceptance Criteria |
| :--- | :--- | :---: | :--- |
| **FR-1** | Initialize a shift from `epochshift.config.json` with dataset, metric direction, `min_delta`, runner (`local` / `kaggle`), max iterations, max duration, allowed edit paths, and SonarQube project key. | P0 | Config validates via strict schema; invalid paths or missing required fields exit non-zero before spending tokens. |
| **FR-2** | Establish and freeze baseline run (`run-000`) with `baseline_score`, `split_hash`, and `seed`. | P0 | `baseline.json` written with checksum; subsequent runs reject any mismatched `split_hash`. |
| **FR-3** | `Analyst` proposes one testable, single-variable hypothesis JSON per iteration based on prior receipts & Omega memory (never repeating a previously failed hypothesis verbatim). | P0 | Schema-validated `ExperimentHypothesis`; duplicate hypothesis fingerprint is skipped or rejected. |
| **FR-4** | `Engineer` invokes `tirion --prompt` inside a dedicated `git worktree` (`exp/run-XXX`) with explicit allowed-file constraints. | P0 | Only allowed training files change; edits outside scope immediately fail Gatekeeper. |
| **FR-5** | Execute experiment via `LocalRunner` or `KaggleRunner` with persistent handle (`runHandle`) saved to checkpoint **before** polling starts. | P0 | Killing controller during execution/polling and restarting **re-attaches** or resumes without launching a duplicate job. |
| **FR-6** | Run deterministic Verifier on produced artifacts & metrics. | P0 | Rejects `NaN`/`inf`, missing keys, altered `split_hash`, missing `seed`, or regression (`delta < min_delta`). |
| **FR-7** | Push promoted candidate branch, open **draft PR**, and poll SonarQube Cloud Quality Gate for that **exact commit SHA**. | P0 | Candidate only reaches `READY_FOR_REVIEW` when **both** metric improved **and** SonarQube reports `OK`. |
| **FR-8** | Allow at most 1 Tirion revision pass on recoverable verification/SonarQube failures; otherwise mark `BLOCKED` and continue. | P0 | Never loops infinitely; bounded cost per iteration. |
| **FR-9** | Write append-only timestamped JSONL audit events + per-run receipts under `runs/<shift-id>/`. | P0 | Survives crashes; supports ≥ 6 continuous unattended hours of logging. |
| **FR-10** | Generate self-contained `report.html` (with inline SVG/Canvas graphs, zero external CDN dependencies) and `report.md` summarizing the shift, including failed/blocked runs. | P0 | Opens cleanly offline; every metric traces back to an existing receipt file. |
| **FR-11** | Enforce single-controller lockfile (`runs/<shift-id>/shift.lock`) with dead-PID takeover. | P0 | Prevents two concurrent shifts from corrupting worktrees or duplicating runs. |
| **FR-12** | Support `--dry-run` / recorded offline mode for fast CI testing with zero API keys. | P1 | `npm test` and Omega checks run cleanly without tokens or network. |

---

## 6. Non-Functional Requirements

* **No fabricated data:** Every number in logs, graphs, PR bodies, and Morning Reports must come from a real run receipt (fake logs = hackathon disqualification).
* **Zero secrets committed:** Kaggle tokens, GitHub tokens, SonarQube tokens, and model keys live only in env vars / `~/.kaggle/` / credential stores; `.gitignore` blocks `.env` and scratch credential files.
* **Type safety & SonarQube hygiene:** TypeScript `strict: true`, small single-purpose functions (low cognitive complexity), explicit error handling (no silent empty `catch {}` or Python `except:`), no hardcoded secrets, parameterized/safe subprocess calls (`execFile` with arg arrays, never shell string concatenation).
* **Cost control:** Single-variable hypotheses, hard `maxIterations` + `maxDurationHours` caps, and max 1 revision per failed candidate.
* **Crash safety:** Atomic checkpoint writes (`write temp file → fsync → rename`) after every state transition.

---

## 7. Hackathon Scoring Alignment

| Criterion (Pts) | How EpochShift Maximizes Score |
| :--- | :--- |
| **Tirion + SonarQube (25)** | Built primarily with Tirion; `tirion --prompt` writes every candidate experiment; SonarQube Cloud enforces ML code hygiene on both `my-night-shift` (`main`) and every candidate PR commit. |
| **Omega (25)** | Clear 4-role crew with Omega Memory + disk checkpoints + crash-safe resume (`pull-the-plug` proven live) + governed receipts + 6+ hour unattended run log in `runs/`. |
| **Work Together — tie-breaker (20)** | **Best tier:** Omega delegates *every* experiment code edit to Tirion, runs it, verifies deterministically, and refuses to promote/mark ready until SonarQube Cloud passes on that exact commit. |
| **Real-world usefulness (20)** | Uncontested ML/Kaggle niche (0 competing repos); genuine recurring pain point; safe worktree isolation; zero auto-merge. |
| **Demo video ≤ 3 min (10)** | Visually compelling: live leaderboard + CV progression graphs + Tirion editing + live `kill` & resume mid-run + SonarQube PR gate. |
| **Bonus: Best Morning Report** | Self-contained HTML dashboard with real SVG graphs, hypothesis diff table, kept vs. discarded vs. blocked breakdown, and brutally honest failure notes. |

---

## 8. Key Risks & Mitigations

| Risk | Mitigation |
| :--- | :--- |
| **Overstating SonarQube as an ML-math critic** | Explicit docs & README wording: *Analyst critiques ML metrics; SonarQube enforces ML code hygiene.* |
| **Multi-device scope creep** | Lock v1 strictly to `LocalRunner` + `KaggleRunner`. Document Colab/Cloud as future adapters only. |
| **Tirion modifying frozen split/evaluator** | Hard allowlist diff check in Gatekeeper (`git diff --name-only`) rejects any out-of-scope file change before running training. |
| **Data leakage inflating CV score** | Deterministic `split_hash` computed by frozen evaluation harness; mismatch auto-rejects run. |
| **Duplicate runs after crash** | Persist `runHandle` + step completion flags atomically before polling; `reattach()` checks live PID / Kaggle kernel status before submitting anything new. |
| **Tight timeline (3.3 days left)** | Build vertical slice (`LocalRunner` + 1 full loop) first, rehearse + run pull-the-plug on Day 2, start 6+ hour unattended run Mon night (Dec 21–22), leaving buffer before Dec 23. |

---

## 9. Sprint Schedule (IST)

| Window | Milestone |
| :--- | :--- |
| **Sun Dec 20 (evening)** | Finish pre-build docs (done), pick tabular Kaggle-style dataset, scaffold `src/` + `target/` baseline via Tirion. |
| **Mon Dec 21 (day)** | Implement Omega crew + `LocalRunner` + `KaggleRunner` + deterministic Verifier + SonarQube PR gate + Morning Report HTML. Run 2-iteration rehearsal + pull-the-plug drill. |
| **Mon Dec 21 night → Tue Dec 22 morning** | Execute **≥ 6-hour unattended shift** (real local iterations + optional real Kaggle kernel run). |
| **Tue Dec 22 (day/evening)** | Inspect final SonarQube Cloud gates, polish honest Morning Report + README (list any secondary AI tools), record **≤ 3 min demo video**. |
| **Wed Dec 23 (before deadline)** | Verify all links, publish X + LinkedIn posts (Keychron bonus), submit feedback form & hackathon entry well ahead of **11:59 PM IST**. |
