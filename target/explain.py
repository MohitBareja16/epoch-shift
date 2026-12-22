"""Frozen, optional training notes: learning curve and permutation importance from fold models.

These describe a model; they never affect its score, and a failure here never fails training.
"""
from __future__ import annotations

import json
import time
from pathlib import Path
from typing import Any

import numpy as np
import pandas as pd
from sklearn.metrics import log_loss, roc_auc_score

from path_safety import safe_output_path

MAX_FEATURES = 12
MAX_CURVE_POINTS = 60
TIME_BUDGET_SECONDS = 45.0
SKIPPABLE = (ValueError, TypeError, AttributeError, KeyError, IndexError, NotImplementedError)


class TrainingNotes:
    """Collect notes fold by fold, using held-out rows only for importance."""

    def __init__(self, seed: int) -> None:
        self.generator = np.random.default_rng(seed)
        self.curves: list[tuple[list[float], list[float]]] = []
        self.drops: list[pd.Series] = []
        self.spent = 0.0

    def add_fold(self, model: Any, train_x: pd.DataFrame, train_y: np.ndarray, valid_x: pd.DataFrame, valid_y: np.ndarray) -> None:
        """Record one fitted fold model; unsupported model types are skipped."""
        started = time.monotonic()
        try:
            curve = self.staged_loss(model, train_x, train_y), self.staged_loss(model, valid_x, valid_y)
            if curve[0] and curve[1]:
                self.curves.append(curve)
            if self.spent < TIME_BUDGET_SECONDS:
                self.drops.append(self.importance(model, valid_x, valid_y))
        except SKIPPABLE as error:
            print(f"Training notes skipped for one fold: {error}")
        self.spent += time.monotonic() - started

    @staticmethod
    def staged_loss(model: Any, features: pd.DataFrame, target: np.ndarray) -> list[float]:
        """Log loss after each boosting iteration, for models that expose stages."""
        steps = getattr(model, "steps", None)
        estimator = steps[-1][1] if steps else model
        if not hasattr(estimator, "staged_predict_proba"):
            return []
        prepared = model[:-1].transform(features) if steps and len(steps) > 1 else features
        return [float(log_loss(target, stage[:, 1], labels=[0, 1])) for stage in estimator.staged_predict_proba(prepared)]

    def importance(self, model: Any, features: pd.DataFrame, target: np.ndarray) -> pd.Series:
        """Drop in held-out ROC AUC when one column is shuffled."""
        reference = roc_auc_score(target, model.predict_proba(features)[:, 1])
        drops: dict[str, float] = {}
        for column in features.columns:
            values = features[column].to_numpy()
            if pd.Series(values).nunique(dropna=False) < 2:
                continue
            shuffled = features.copy(deep=False)
            shuffled[column] = self.generator.permutation(values)
            drops[str(column)] = float(reference - roc_auc_score(target, model.predict_proba(shuffled)[:, 1]))
        return pd.Series(drops, dtype=float)

    def write(self, output_dir: Path) -> None:
        """Write explain.json with fold averages."""
        payload: dict[str, Any] = {"learningCurve": None, "importance": None}
        if self.curves:
            length = min(min(len(train), len(valid)) for train, valid in self.curves)
            picks = np.unique(np.linspace(0, length - 1, min(length, MAX_CURVE_POINTS)).astype(int))
            averages = [np.mean([curve[side][:length] for curve in self.curves], axis=0) for side in (0, 1)]
            payload["learningCurve"] = {
                "iterations": [int(pick) + 1 for pick in picks],
                "train": [round(float(averages[0][pick]), 5) for pick in picks],
                "validation": [round(float(averages[1][pick]), 5) for pick in picks],
            }
        if self.drops:
            mean = pd.concat(self.drops, axis=1).fillna(0.0).mean(axis=1).sort_values(ascending=False)
            payload["importance"] = {"folds": len(self.drops), "features": [{"name": str(name), "drop": round(float(drop), 5)} for name, drop in mean.head(MAX_FEATURES).items() if drop > 0]}
        destination = safe_output_path(output_dir) / "explain.json"
        destination.write_text(json.dumps(payload, allow_nan=False, indent=2) + "\n", encoding="utf-8")
