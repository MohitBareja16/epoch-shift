"""Offline tests for the frozen survival target and synthetic pipeline."""
from __future__ import annotations

import json
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

import numpy as np
import pandas as pd

ROOT = Path(__file__).resolve().parents[1]
TARGET = ROOT / "target"
sys.path.insert(0, str(TARGET))

from diagnostics import build_diagnostics, kaplan_meier
from evaluate import harrell_c_index, verify_split_hash
from prepare_split import prepare
from score import FrozenScorer
from train import load_dataset


class TargetSanityTest(unittest.TestCase):
    def test_harrell_c_index_censoring_and_ties(self) -> None:
        score = harrell_c_index(np.array([1, 0, 1]), np.array([2, 3, 4]), np.array([3.0, 2.0, 1.0]))
        self.assertEqual(score, 1.0)
        tied = harrell_c_index(np.array([1, 0]), np.array([2, 3]), np.array([1.0, 1.0]))
        self.assertEqual(tied, 0.5)

    def test_synthetic_training_is_deterministic_and_writes_metrics(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            base = Path(temporary)
            data_dir = base / "data"
            first = prepare_from_cli(data_dir)
            second = prepare(data_dir, 42)
            self.assertEqual(first["split_hash"], second["split_hash"])
            relational_dir = data_dir / "train"
            relational_dir.mkdir(parents=True, exist_ok=True)
            pd.DataFrame({"USUBJID": ["SYN-0000"], "VS_MEASURE": [12.5]}).to_csv(relational_dir / "VS.csv", index=False, encoding="utf-8")
            self.assertIn("VS_VS_MEASURE", load_dataset(data_dir).columns)
            split_file = data_dir / "split.json"
            split_file.unlink()
            output = base / "artifacts"
            subprocess.run(
                [sys.executable, str(TARGET / "train.py"), "--data-dir", str(data_dir), "--out", str(output), "--seed", "42", "--run-id", "run-test", "--synthetic"],
                check=True, capture_output=True, text=True, encoding="utf-8",
            )
            metrics_path = output / "metrics.json"
            self.assertTrue((output / "split.json").is_file())
            self.assertFalse(split_file.exists())
            with metrics_path.open(encoding="utf-8") as source:
                metrics = json.load(source)
            self.assertEqual(metrics["schemaVersion"], 1)
            self.assertEqual(metrics["runId"], "run-test")
            self.assertEqual(metrics["metricName"], "harrell_c_index")
            self.assertEqual(len(metrics["foldScores"]), 5)
            self.assertTrue(np.isfinite(metrics["cvScore"]))
            verify_split_hash(metrics_path, first["split_hash"])


class FrozenScorerTest(unittest.TestCase):
    def run_experiment(self, base: Path) -> Path:
        output = base / "out"
        subprocess.run(
            [sys.executable, str(TARGET / "run_experiment.py"), "--data-dir", str(base / "data"), "--out", str(output), "--seed", "42", "--run-id", "run-test", "--synthetic"],
            check=True, capture_output=True, text=True, encoding="utf-8",
        )
        return output

    def test_independent_score_matches_an_honest_trainer(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            output = self.run_experiment(Path(temporary))
            official = json.loads((output / "metrics.json").read_text(encoding="utf-8"))
            reported = json.loads((output / "candidate" / "metrics.json").read_text(encoding="utf-8"))
            self.assertEqual(official["scoredBy"], "target/score.py")
            for key in ("cvScore", "foldScores", "splitHash", "trainScore", "runId"):
                self.assertEqual(official[key], reported[key])

    def test_diagnostics_describe_the_scored_run_without_patient_rows(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            output = self.run_experiment(Path(temporary))
            text = (output / "diagnostics.json").read_text(encoding="utf-8")
            curves = json.loads(text)
            official = json.loads((output / "metrics.json").read_text(encoding="utf-8"))
            self.assertEqual((curves["cvScore"], curves["splitHash"]), (official["cvScore"], official["splitHash"]))
            self.assertEqual(sum(curves["confusion"].values()), curves["patients"])
            self.assertAlmostEqual(sum(curves["distribution"]["event"]), 1.0, places=3)
            learning_curve = curves["training"]["learningCurve"]
            if learning_curve is not None:
                self.assertTrue(learning_curve["train"])
                self.assertEqual(len(learning_curve["train"]), len(learning_curve["validation"]))
            importance = curves["training"]["importance"]
            if importance is not None:
                self.assertTrue(importance["features"])
            self.assertNotIn("SYN-", text)

    def test_unusable_training_notes_never_block_the_score(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            base = Path(temporary)
            output = self.run_experiment(base)
            (output / "diagnostics.json").unlink()
            (output / "candidate" / "explain.json").write_text("{broken", encoding="utf-8")
            metrics = FrozenScorer(base / "data", 42).score(output / "candidate", output, "run-test")
            self.assertTrue(np.isfinite(metrics["cvScore"]))
            self.assertIsNone(json.loads((output / "diagnostics.json").read_text(encoding="utf-8"))["training"])

    def test_kaplan_meier_and_rank_only_models(self) -> None:
        events, times = np.array([1, 0, 1, 1]), np.array([1.0, 2.0, 3.0, 4.0])
        np.testing.assert_allclose(kaplan_meier(events, times, np.array([0.0, 1.0, 2.0, 3.0, 4.0])), [1.0, 0.75, 0.75, 0.375, 0.0])
        generator = np.random.default_rng(0)
        outcome = generator.integers(0, 2, 80)
        curves = build_diagnostics(outcome, generator.uniform(1, 90, 80), generator.normal(size=80) * 5, 42)
        self.assertIsNone(curves["calibration"])

    def test_failing_trainer_produces_no_official_metrics(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            base = Path(temporary)
            scripts = base / "target"
            shutil.copytree(TARGET, scripts, ignore=shutil.ignore_patterns("__pycache__", "data*"))
            (scripts / "train.py").write_text("raise SystemExit(3)\n", encoding="utf-8")
            result = subprocess.run(
                [sys.executable, str(scripts / "run_experiment.py"), "--data-dir", str(base / "data"), "--out", str(base / "out"), "--seed", "42", "--run-id", "run-test", "--synthetic"],
                check=False, capture_output=True, text=True, encoding="utf-8",
            )
            self.assertNotEqual(result.returncode, 0)
            self.assertIn("exit code 3", result.stderr)
            self.assertFalse((base / "out" / "metrics.json").exists())

    def test_inflated_score_and_incomplete_predictions_are_rejected(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            base = Path(temporary)
            output = self.run_experiment(base)
            candidate = output / "candidate"
            scorer = FrozenScorer(base / "data", 42)
            reported = json.loads((candidate / "metrics.json").read_text(encoding="utf-8"))
            (candidate / "metrics.json").write_text(json.dumps({**reported, "cvScore": 0.99}), encoding="utf-8")
            with self.assertRaisesRegex(ValueError, "does not match recomputed"):
                scorer.score(candidate, output, "run-test")
            predictions = pd.read_csv(candidate / "oof.csv")
            predictions.iloc[1:].to_csv(candidate / "oof.csv", index=False)
            with self.assertRaisesRegex(ValueError, "exactly once"):
                scorer.score(candidate, output, "run-test")


def prepare_from_cli(data_dir: Path) -> dict[str, object]:
    subprocess.run(
        [sys.executable, str(TARGET / "prepare_split.py"), "--data-dir", str(data_dir), "--synthetic", "--seed", "42"],
        check=True, capture_output=True, text=True, encoding="utf-8",
    )
    with (data_dir / "split.json").open(encoding="utf-8") as source:
        return json.load(source)


if __name__ == "__main__":
    unittest.main()
