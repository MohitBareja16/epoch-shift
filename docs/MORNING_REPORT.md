# EpochShift — Morning Report Specification

> Designed for both daily ML/Kaggle usefulness **and** the Night Shift **Best Morning Report** bonus (AirPods 5 for every team member).

**Judging cue from WeMakeDevs:** *"Clear, useful, honest about what went wrong, and fun to read."*

---

## 1. Output Files

Generated automatically at the end of every shift (and on-demand via `npm run shift:report -- --shift <shift-id>`):

* **`runs/<shift-id>/report.html`** — self-contained HTML report (inline CSS + inline SVG charts; **zero** external CDN/JS dependencies so it opens offline straight from the repo!).
* **`runs/<shift-id>/report.md`** — concise Markdown summary suitable for GitHub PR comments, Slack/Discord, or README preview.

---

## 2. Sections (in Order)

1. **Headline:** what happened to the score, in one sentence, then the tally, four figures, and the progress chart (best-so-far line with one mark per run).
2. **Needs you today:** at most three actions, computed from receipts: the PR to review, the most promising blocked run, and the first idea for tonight.
3. **Morning brief and next night's queue:** the only text written by the Morning Editor.
4. **What is in the best model:** the chain of accepted changes and the gain from each.
5. **Experiment leaderboard:** every run, including failures, with a plain-language reason, score, change, and folds improved. Unreadable receipts are shown as `MISSING/CORRUPT RECEIPT`.
6. **Overfitting:** the distance between train and validation score per run.
7. **How the night ran:** timeline, crash recovery, and audit integrity.

The page has no scripts or external files, follows light and dark mode, and works on a phone. `npm run report:demo` renders it from invented, clearly labelled data outside `runs/`.

---

## 3. Anti-Hallucination Rules

* **Charts, tables, KPIs, and counts** are computed 100% by TypeScript code directly from `receipts/*.json` and `events.jsonl`.
* The **Morning Editor** Omega agent only writes the **narrative brief** and **next-night suggestions** from the computed JSON summary — and is forbidden from modifying numeric fields.
* If a receipt is missing or corrupt, the renderer displays an explicit `"MISSING/CORRUPT RECEIPT"` warning row instead of skipping it silently.
