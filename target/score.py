"""Frozen scorer: recompute the CV metric from out-of-fold predictions."""
from __future__ import annotations

import json
import math
from pathlib import Path
from typing import Any

import numpy as np
import pandas as pd

from diagnostics import build_diagnostics, read_training_notes
from evaluate import assert_finite_scores, harrell_c_index
from path_safety import safe_output_path
from prepare_split import prepare

SCORE_TOLERANCE = 1e-9


class FrozenScorer:
    """Hold labels and folds read before candidate code runs, then score its predictions."""

    def __init__(self, data_dir: Path, seed: int) -> None:
        frame = pd.read_csv(data_dir / "train.csv", encoding="utf-8")
        self.seed = seed
        self.split = prepare(data_dir, seed)
        assignments = self.split["assignments"]
        if not isinstance(assignments, list):
            raise ValueError("Invalid split assignments")
        self.subjects = [str(subject) for subject, _ in assignments]
        self.folds = np.asarray([int(fold) for _, fold in assignments])
        self.events = frame["PROGRESS"].astype(int).to_numpy()
        self.times = frame["PROGRESSDAY"].astype(float).to_numpy()

    def load_risks(self, predictions_path: Path) -> np.ndarray:
        """Return one finite risk per subject in training order."""
        predictions = pd.read_csv(predictions_path, encoding="utf-8", dtype={"USUBJID": str}, float_precision="round_trip")
        if not {"USUBJID", "risk"}.issubset(predictions.columns):
            raise ValueError("oof.csv must contain USUBJID and risk columns")
        if len(predictions) != len(self.subjects) or set(predictions["USUBJID"]) != set(self.subjects):
            raise ValueError("oof.csv must contain every training subject exactly once")
        risks = predictions.set_index("USUBJID")["risk"].reindex(self.subjects).astype(float).to_numpy()
        if not np.isfinite(risks).all():
            raise ValueError("oof.csv contains non-finite risks")
        return risks

    def score(self, candidate_dir: Path, output_dir: Path, run_id: str) -> dict[str, Any]:
        """Write authoritative metrics.json, rejecting a self-reported score that disagrees."""
        with (candidate_dir / "metrics.json").open(encoding="utf-8") as source:
            reported: Any = json.load(source)
        if not isinstance(reported, dict):
            raise ValueError("Candidate metrics.json must contain an object")
        risks = self.load_risks(candidate_dir / "oof.csv")
        fold_scores = [
            harrell_c_index(self.events[self.folds == fold], self.times[self.folds == fold], risks[self.folds == fold])
            for fold in sorted(set(self.folds.tolist()))
        ]
        cv_score = harrell_c_index(self.events, self.times, risks)
        train_score = float(reported["trainScore"])
        assert_finite_scores([*fold_scores, cv_score, train_score])
        if not math.isclose(float(reported["cvScore"]), cv_score, rel_tol=0.0, abs_tol=SCORE_TOLERANCE):
            raise ValueError(f"Reported cvScore {reported['cvScore']} does not match recomputed {cv_score}")
        metrics: dict[str, Any] = {
            "schemaVersion": 1, "runId": run_id, "splitHash": self.split["split_hash"], "seed": self.seed,
            "metricName": "harrell_c_index", "cvScore": cv_score, "trainScore": train_score,
            "foldScores": fold_scores, "durationSeconds": float(reported["durationSeconds"]),
            "modelFamily": str(reported["modelFamily"]), "featureCount": int(reported["featureCount"]),
            "scoredBy": "target/score.py",
        }
        destination = safe_output_path(output_dir) / "metrics.json"
        with destination.open("w", encoding="utf-8") as output:
            json.dump(metrics, output, allow_nan=False, indent=2)
            output.write("\n")
        self.write_diagnostics(candidate_dir, destination.with_name("diagnostics.json"), metrics, risks)
        return metrics

    def write_diagnostics(self, candidate_dir: Path, destination: Path, metrics: dict[str, Any], risks: np.ndarray) -> None:
        """Write report curves after the score is safe; a problem here never invalidates the run."""
        try:
            identity = {"schemaVersion": 1, "runId": metrics["runId"], "splitHash": metrics["splitHash"], "cvScore": metrics["cvScore"]}
            payload = {**identity, **build_diagnostics(self.events, self.times, risks, self.seed), "training": read_training_notes(candidate_dir)}
            destination.write_text(json.dumps(payload, allow_nan=False, indent=2) + "\n", encoding="utf-8")
        except (ValueError, TypeError, IndexError, OSError) as error:
            print(f"Diagnostics skipped: {error}")
