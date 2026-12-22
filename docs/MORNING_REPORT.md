# EpochShift — Morning Report Specification

> Designed for both daily ML/Kaggle usefulness **and** the Night Shift **Best Morning Report** bonus (AirPods 5 for every team member).

**Judging cue from WeMakeDevs:** *"Clear, useful, honest about what went wrong, and fun to read."*

---

## 1. Output Files

Generated automatically at the end of every shift (and on-demand via `npm run shift:report -- --shift <shift-id>`):

* **`runs/<shift-id>/report.html`** — self-contained HTML report (inline CSS, SVG charts and one small inline script; **zero** external dependencies so it opens offline straight from the repo!).
* **`runs/<shift-id>/report.md`** — concise Markdown summary suitable for GitHub PR comments, Slack/Discord, or README preview.

---

## 2. Sections (in Order)

1. **Overview:** what happened to the score in one sentence, five KPI tiles, CV score by run with the best-so-far line, at most three actions for today, the brief, and the next night's queue.
2. **Training results:** gain from each accepted change, train and validation score, fold-score box plots, and a run schedule (Gantt) showing controller downtime.
3. **Model evaluation:** best model against the baseline: ROC, precision-recall, calibration, Kaplan-Meier survival by predicted risk, risk distribution, confusion matrix, learning curve, and permutation feature importance.
4. **Experiment leaderboard:** every run, including failures, with a plain-language reason and filters. Unreadable receipts are shown as `MISSING/CORRUPT RECEIPT`.
5. **Crash recovery and audit integrity.**

The evaluation curves come from `artifacts/<run>/diagnostics.json`. The frozen scorer computes them from the verified out-of-fold predictions, binned so no patient-level value is stored. They are drawn only when the file's score and split match the receipt. The learning curve and feature importance are recorded by the trainer through the frozen `target/explain.py`.

The page loads nothing from elsewhere: one small inline script handles tooltips and the theme switch. It follows light and dark mode and works on a phone. `npm run report:demo` renders it from invented, clearly labelled data outside `runs/`.

---

## 3. Anti-Hallucination Rules

* **Charts, tables, KPIs, and counts** are computed 100% by TypeScript code directly from `receipts/*.json`, `events.jsonl`, and `diagnostics.json`.
* The **Morning Editor** Omega agent only writes the **narrative brief** and **next-night suggestions** from the computed JSON summary — and is forbidden from modifying numeric fields.
* If a receipt is missing or corrupt, the renderer displays an explicit `"MISSING/CORRUPT RECEIPT"` warning row instead of skipping it silently.
