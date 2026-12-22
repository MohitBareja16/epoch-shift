"""Frozen experiment entry point: run the editable trainer, then score it independently."""
from __future__ import annotations

import argparse
import multiprocessing
import os
from pathlib import Path

from path_safety import safe_output_path
from score import FrozenScorer
from synthetic_fixture import create_synthetic_fixture


def run_trainer(data_dir: Path, output_dir: Path, seed: int, run_id: str) -> None:
    """Import and call the editable trainer; runs only inside the child process."""
    from train import train

    train(data_dir, output_dir, seed, run_id)


def train_in_child_process(data_dir: Path, output_dir: Path, seed: int, run_id: str) -> None:
    """Keep candidate code out of the scorer's process, without building a command line."""
    child = multiprocessing.get_context("spawn").Process(target=run_trainer, args=(data_dir, output_dir, seed, run_id))
    child.start()
    child.join()
    if child.exitcode != 0:
        raise RuntimeError(f"train.py failed with exit code {child.exitcode}")


def resolve_data_dir(requested: Path | None) -> Path:
    """Use the explicit data directory or the documented environment fallback."""
    if requested is not None:
        return requested.resolve()
    configured = os.environ.get("EPOCHSHIFT_DATA_DIR")
    if configured:
        return Path(configured).resolve()
    raise ValueError("Provide --data-dir or set EPOCHSHIFT_DATA_DIR")


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--data-dir", type=Path)
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--seed", type=int, required=True)
    parser.add_argument("--run-id", required=True)
    parser.add_argument("--synthetic", action="store_true")
    args = parser.parse_args()
    data_dir = resolve_data_dir(args.data_dir)
    if args.synthetic:
        create_synthetic_fixture(data_dir, args.seed)
    output_dir = safe_output_path(args.out)
    candidate_dir = output_dir / "candidate"
    candidate_dir.mkdir(parents=True, exist_ok=True)
    # Labels, folds, and scoring code are loaded before any candidate code can run.
    scorer = FrozenScorer(data_dir, args.seed)
    train_in_child_process(data_dir, candidate_dir, args.seed, args.run_id)
    scorer.score(candidate_dir, output_dir, args.run_id)


if __name__ == "__main__":
    main()
