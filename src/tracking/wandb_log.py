"""Send prepared experiment summaries (JSON on stdin) to Weights & Biases; prints run links as JSON."""
from __future__ import annotations

import json
import os
import sys
import tempfile
from typing import Any

import wandb

LOGGED = "rows_logged"


def private_settings() -> wandb.Settings:
    """Send only what the controller prepared: no source, git details, hostname, or machine statistics."""
    return wandb.Settings(
        disable_code=True, disable_git=True, x_disable_meta=True, x_disable_stats=True, x_disable_machine_info=True, x_save_requirements=False,
        host="epochshift", console="off", silent=True, init_timeout=60,
    )


def draw(chart: dict[str, Any]) -> Any:
    """Build a native W&B chart, so runs can be compared in the workspace."""
    axis, series, title = chart["x"], chart["series"], chart["title"]
    if chart["kind"] == "lines":
        return wandb.plot.line_series(xs=axis["values"], ys=[entry["values"] for entry in series], keys=[entry["name"] for entry in series], title=title, xname=axis["name"])
    value = series[0]
    table = wandb.Table(columns=[axis["name"], value["name"]], data=[list(row) for row in zip(axis["values"], value["values"])])
    plot = wandb.plot.bar if chart["kind"] == "bar" else wandb.plot.line
    return plot(table, axis["name"], value["name"], title=title)


def log_run(project: str, entity: str | None, item: dict[str, Any], directory: str) -> str | None:
    """Create or resume one run; rows already uploaded are not sent twice."""
    with wandb.init(
        project=project, entity=entity, id=item["id"], name=item["name"], group=item["group"], job_type=item["jobType"], tags=item["tags"],
        notes=item["notes"], config=item["config"], resume="allow", dir=directory, settings=private_settings(),
    ) as run:
        run.config.update(item["config"], allow_val_change=True)
        already = int(run.summary.get(LOGGED) or 0) if run.resumed else 0
        run.define_metric(item["axis"])
        run.define_metric("*", step_metric=item["axis"])
        for row in item["history"][already:]:
            run.log(row)
        if not run.resumed and item["charts"]:
            run.log({chart["key"]: draw(chart) for chart in item["charts"]})
        run.summary.update({**item["summary"], LOGGED: len(item["history"])})
        return run.url


def main() -> None:
    payload = json.load(sys.stdin)
    if os.environ.get("WANDB_MODE") != "offline" and not wandb.login(prompt=False):
        raise SystemExit("Not logged in to Weights & Biases; run: wandb login")
    with tempfile.TemporaryDirectory(prefix="epochshift-wandb-") as directory:
        os.environ["WANDB_DATA_DIR"] = directory
        links = {item["id"]: log_run(payload["project"], payload["entity"], item, directory) for item in payload["runs"]}
    print(json.dumps(links))


if __name__ == "__main__":
    main()
