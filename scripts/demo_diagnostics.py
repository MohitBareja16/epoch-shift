"""Simulate patients and training notes for the demo report. Nothing here comes from a real shift."""
from __future__ import annotations

import json
import sys
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "target"))

from diagnostics import build_diagnostics
from evaluate import harrell_c_index

# Fixed, beside the repository, so demo data can never land in runs/.
OUTPUT = ROOT.parent / "demo-report-preview" / "demo-night" / "artifacts"
SPLIT = "demo-split-hash"
FEATURES = (("VS_WEIGHT_slope", 0.0241), ("ECOG_change", 0.0187), ("PriorMED_count", 0.0122), ("VS_SYSBP_max", 0.0104), ("AGEGROUP", 0.0081), ("ECG_QTCF_mean", 0.0066), ("QS1_SCORE3", 0.0052), ("PriorRAD_days", 0.0037), ("VS_HRTRATE_slope", 0.0029), ("ECG_RR_mean", 0.0018))


def simulate(score: float, rate: float, floor: float, turn: float, iterations: int) -> dict[str, object]:
    """Mix a hidden severity with noise until the simulated risks reach the requested score."""
    generator = np.random.default_rng(7)
    severity = generator.normal(size=900)
    onset = generator.exponential(420 * np.exp(-0.7 * severity))
    follow_up = generator.uniform(60, 900, 900)
    events = (onset <= follow_up).astype(int)
    times = np.ceil(np.minimum(onset, follow_up))
    noise = generator.normal(size=900)
    low, high = 0.0, 1.0
    for _ in range(30):
        weight = (low + high) / 2
        mixed = weight * severity + (1 - weight) * noise
        low, high = (weight, high) if harrell_c_index(events, times, mixed) < score else (low, weight)
    scaled = (mixed - mixed.mean()) / mixed.std()
    risks = 1.0 / (1.0 + np.exp(-(np.log(events.mean() / (1 - events.mean())) + 0.62 * scaled)))
    steps = np.unique(np.linspace(1, iterations, 50).astype(int))
    train = 0.36 + 0.33 * np.exp(-steps * rate)
    validation = floor + (0.69 - floor) * np.exp(-steps / (turn / 3)) + 0.00022 * np.maximum(0, steps - turn)
    return {
        **build_diagnostics(events, times, risks, 42),
        "training": {
            "learningCurve": {"iterations": steps.tolist(), "train": train.round(5).tolist(), "validation": validation.round(5).tolist()},
            "importance": {"folds": 5, "features": [{"name": name, "drop": drop} for name, drop in FEATURES]},
        },
    }


def main() -> None:
    for run_id, score, curve in (("run-000", 0.6054, (0.016, 0.652, 25, 60)), ("run-009", 0.6394, (0.007, 0.631, 70, 160))):
        directory = OUTPUT / run_id
        directory.mkdir(parents=True, exist_ok=True)
        payload = {"schemaVersion": 1, "runId": run_id, "splitHash": SPLIT, "cvScore": score, **simulate(score, *curve)}
        (directory / "diagnostics.json").write_text(json.dumps(payload, allow_nan=False, indent=2) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
