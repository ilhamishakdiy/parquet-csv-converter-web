"""Conversion subprocess entry point: python -m backend.worker <job_dir>."""

from __future__ import annotations

import json
import sys
from pathlib import Path

from . import csv_to_parquet, exporter


def main() -> int:
    if len(sys.argv) != 2:
        print("usage: python -m backend.worker <job_dir>", file=sys.stderr)
        return 2
    job_dir = Path(sys.argv[1])
    spec = json.loads((job_dir / "spec.json").read_text(encoding="utf-8"))
    if spec.get("kind") == "csv_to_parquet":
        csv_to_parquet.run_job(job_dir)
    else:
        exporter.run_job(job_dir)
    return 0


if __name__ == "__main__":
    sys.exit(main())
