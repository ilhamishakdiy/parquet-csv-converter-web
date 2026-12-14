"""CSV to Parquet: one .csv file into one .parquet file.

Inspection sniffs the delimiter, header, encoding and column types (DuckDB reads a sample;
CSV has no metadata, so the row count is only known after the conversion). The job runs in
the worker subprocess like the Parquet to CSV export: write to a staging folder inside the
destination, check the row count in the written Parquet file, then publish.
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import time
from dataclasses import asdict, dataclass
from pathlib import Path

import duckdb

from .db import connect, qi, ql
from .errors import AppError, friendly_duckdb_error
from .exporter import Status, remove_tree, run_with_progress, write_json_atomic
from .inspection import Column, is_scalar_type

CSV_SUFFIXES = (".csv",)
COMPRESSION = "snappy"  # read by every Parquet tool (Excel Power Query, pandas, Spark, BigQuery)
COLUMN_TYPES = ("detect", "text", "reference")
# Type names as DuckDB prints them for scalar Parquet columns, e.g. DECIMAL(18,2), TIMESTAMP WITH TIME ZONE.
_TYPE_RE = re.compile(r"^[A-Z][A-Z0-9_ ]*(\(\d+(,\s*\d+)?\))?$")

STAGES = {
    "checking_source": (0.00, 0.02),
    "writing_parquet": (0.02, 0.95),
    "validating": (0.95, 0.98),
    "publishing": (0.98, 1.00),
}


@dataclass
class CsvSourceInfo:
    path: str
    file_name: str
    files: list[list]  # [[path, size_bytes, modified_ns]] for the one CSV file
    size_bytes: int
    encoding: str
    delimiter: str
    has_header: bool
    columns: list[Column]
    fingerprint: str

    def to_public(self) -> dict:
        data = asdict(self)
        data.pop("files")
        data["format"] = "csv"
        return data

    def to_spec(self) -> dict:
        return asdict(self)

    @staticmethod
    def from_spec(data: dict) -> "CsvSourceInfo":
        return CsvSourceInfo(**{**data, "columns": [Column(**c) for c in data["columns"]]})


def list_csv_files(path: Path) -> list[list]:
    """The one CSV file as [[path, size_bytes, modified_ns]]. Folders are not accepted."""
    if not path.exists():
        raise AppError("source_not_found", f"File not found: {path}", 404)
    if path.is_dir():
        raise AppError("source_is_folder", "Choose one .csv file, not a folder. Each CSV file is converted to its own Parquet file.")
    if path.suffix.lower() not in CSV_SUFFIXES:
        raise AppError("source_not_csv", "Choose a .csv file.")
    try:
        st = path.stat()
        with open(path, "rb") as fh:
            fh.read(4)
    except OSError as exc:
        raise AppError("source_unreadable", f"Windows denied reading {path}: {exc}", 403) from exc
    return [[str(path), st.st_size, st.st_mtime_ns]]


def read_csv_sql(files: list[list], encoding: str, all_text: bool = False) -> str:
    """read_csv() over the CSV file. Empty fields are NULL; quoted "" stays empty text."""
    opts = [f"encoding = {ql(encoding)}", "allow_quoted_nulls = false"]
    if all_text:
        opts.append("all_varchar = true")
    return f"read_csv({ql(files[0][0])}, {', '.join(opts)})"


def _bom_encoding(path: str) -> str | None:
    with open(path, "rb") as fh:
        head = fh.read(3)
    if head.startswith((b"\xff\xfe", b"\xfe\xff")):
        return "utf-16"
    return None


def _is_encoding_error(exc: Exception) -> bool:
    text = str(exc).lower()
    return "invalid unicode" in text or "not utf-8" in text


def csv_error(exc: Exception, column_types: str = "detect") -> AppError:
    """Map DuckDB CSV errors to messages a non-technical user can act on."""
    text = str(exc)
    lowered = text.lower()
    first = text.splitlines()[0] if text else ""
    if _is_encoding_error(exc):
        return AppError(
            "csv_encoding",
            "The CSV file is not UTF-8 text. In Excel, use Save As and choose 'CSV UTF-8 (Comma delimited)', then try again.",
        )
    if column_types == "reference" and ("could not convert" in lowered or "conversion error" in lowered):
        return AppError(
            "csv_reference_type_mismatch",
            f"A value in the CSV does not fit the column type from the reference Parquet file ({first}). "
            "Fix the value in the CSV, or choose another way to set the column types.",
        )
    if "could not convert" in lowered or "conversion error" in lowered:
        return AppError(
            "csv_type_mismatch",
            "A value further down the file does not match the column type detected from the first rows "
            f"({first}). Under Column types, choose 'Keep every column as text' (or 'Same as an existing Parquet file') and convert again.",
        )
    if "csv error" in lowered or "sniff" in lowered:
        return AppError("csv_invalid", f"The CSV file could not be read: {first}", 400)
    return friendly_duckdb_error(exc)


def compute_fingerprint(path: Path, files: list[list], encoding: str, columns: list[Column]) -> str:
    payload = json.dumps(
        [os.path.normcase(str(path)), [[os.path.normcase(f[0]), f[1], f[2]] for f in files], encoding, [[c.name, c.type] for c in columns]],
        separators=(",", ":"),
    )
    return hashlib.sha256(payload.encode("utf-8")).hexdigest()[:32]


def inspect_csv(path: Path, temp_dir: Path, memory_limit: str, threads: int) -> CsvSourceInfo:
    files = list_csv_files(path)
    con = connect(temp_dir, memory_limit, threads)
    try:
        candidates = [_bom_encoding(files[0][0]) or "utf-8", "latin-1"]
        last: Exception | None = None
        for encoding in dict.fromkeys(candidates):
            try:
                described = con.execute(f"DESCRIBE SELECT * FROM {read_csv_sql(files, encoding)}").fetchall()
                sniff = con.execute(
                    "SELECT Delimiter, HasHeader FROM sniff_csv(?, encoding = ?)", [files[0][0], encoding]
                ).fetchone()
                break
            except duckdb.Error as exc:
                last = exc
                if not _is_encoding_error(exc):
                    raise
        else:
            assert last is not None
            raise last
    except duckdb.Error as exc:
        raise csv_error(exc) from exc
    finally:
        con.close()

    columns = [Column(name=r[0], type=r[1], scalar=is_scalar_type(r[1])) for r in described]
    return CsvSourceInfo(
        path=str(path),
        file_name=path.name,
        files=files,
        size_bytes=sum(f[1] for f in files),
        encoding=encoding,
        delimiter=sniff[0],
        has_header=bool(sniff[1]),
        columns=columns,
        fingerprint=compute_fingerprint(path, files, encoding, columns),
    )


def current_fingerprint(info: CsvSourceInfo, temp_dir: Path, memory_limit: str, threads: int) -> str:
    """Detect a source that changed since inspection (any CSV added, removed or modified)."""
    path = Path(info.path)
    try:
        files = list_csv_files(path)
    except AppError as exc:
        raise AppError("source_changed", f"The CSV file changed since it was inspected: {exc.message} Inspect it again.", 409) from exc
    if files == info.files:
        return info.fingerprint
    return inspect_csv(path, temp_dir, memory_limit, threads).fingerprint


def compare_reference(info: CsvSourceInfo, ref_columns: list[Column]) -> dict:
    """Can the CSV take its column types from the reference Parquet schema?

    The column names must be exactly the same (case included) and the column count equal.
    The order may differ: the Parquet file is written in the reference's column order.
    """
    csv_names = [c.name for c in info.columns]
    ref_names = [c.name for c in ref_columns]
    csv_types = {c.name: c.type for c in info.columns}
    problems: list[str] = []
    if len(csv_names) != len(ref_names):
        problems.append(f"The CSV has {len(csv_names)} column(s) but the reference Parquet has {len(ref_names)}.")
    missing = [n for n in ref_names if n not in csv_types]
    extra = [n for n in csv_names if n not in set(ref_names)]
    if missing:
        problems.append("In the reference but not in the CSV: " + ", ".join(missing[:10]) + (" …" if len(missing) > 10 else ""))
    if extra:
        problems.append("In the CSV but not in the reference: " + ", ".join(extra[:10]) + (" …" if len(extra) > 10 else ""))
    unsupported = [c.name for c in ref_columns if not c.scalar or not _TYPE_RE.match(c.type)]
    if unsupported:
        problems.append("These reference columns have nested or special types that a CSV cannot fill: " + ", ".join(unsupported[:10]))
    return {
        "matches": not problems,
        "problems": problems,
        "same_order": csv_names == ref_names,
        "columns": [{"name": c.name, "type": c.type, "csv_type": csv_types.get(c.name)} for c in ref_columns],
    }


def select_sql(info: CsvSourceInfo, column_types: str, ref_columns: list[list] | None) -> str:
    """The SELECT that feeds the Parquet file for the chosen column-type mode."""
    if column_types != "reference":
        return f"SELECT * FROM {read_csv_sql(info.files, info.encoding, column_types == 'text')}"
    cols = []
    for name, type_ in ref_columns or []:
        if not _TYPE_RE.match(type_):
            raise AppError("reference_unsupported_type", f"Column '{name}' has type {type_}, which cannot be filled from a CSV.")
        if type_ == "VARCHAR":
            cols.append(qi(name))
        else:
            # Strict CAST: a value that does not fit fails the job instead of becoming NULL.
            cols.append(f"CAST(NULLIF({qi(name)}, '') AS {type_}) AS {qi(name)}")
    return f"SELECT {', '.join(cols)} FROM {read_csv_sql(info.files, info.encoding, all_text=True)}"


def run_job(job_dir: Path) -> None:
    spec = json.loads((job_dir / "spec.json").read_text(encoding="utf-8"))
    info = CsvSourceInfo.from_spec(spec["source"])
    destination = Path(spec["destination"])
    staging = Path(spec["staging"])
    temp_dir = Path(spec["temp_dir"])
    name = spec["file_name"]
    status = Status(job_dir / "status.json", 1, STAGES)
    started = time.time()
    con = None
    try:
        status.stage("checking_source")
        if current_fingerprint(info, temp_dir, spec["memory_limit"], spec["threads"]) != info.fingerprint:
            raise AppError("source_changed", "The CSV file changed after it was inspected. Inspect it again.", 409)
        staging.mkdir(parents=False, exist_ok=False)
        staged = staging / name

        con = connect(temp_dir, spec["memory_limit"], spec["threads"])
        status.stage("writing_parquet")
        column_types = spec.get("column_types", "detect")
        reference = spec.get("reference") or {}
        query = select_sql(info, column_types, reference.get("columns"))
        try:
            copied = run_with_progress(
                con, f"COPY ({query}) TO {ql(str(staged))} (FORMAT parquet, COMPRESSION {COMPRESSION})", status
            )
        except duckdb.Error as exc:
            raise csv_error(exc, column_types) from exc
        rows_read = int(copied[0]) if copied else -1

        status.stage("validating")
        rows_written, columns_written = con.execute(
            "SELECT (SELECT coalesce(sum(num_rows), 0) FROM parquet_file_metadata(?)), "
            "(SELECT count(*) FROM (DESCRIBE SELECT * FROM read_parquet(?)))",
            [str(staged), str(staged)],
        ).fetchone()
        written_schema = [[r[0], r[1]] for r in con.execute("DESCRIBE SELECT * FROM read_parquet(?)", [str(staged)]).fetchall()]
        con.close()
        con = None
        if rows_written != rows_read:
            raise AppError(
                "validation_failed",
                f"Read {rows_read:,} CSV rows but the Parquet file holds {rows_written:,}. Nothing was published.",
            )
        if columns_written != len(info.columns):
            raise AppError(
                "validation_failed",
                f"The Parquet file has {columns_written} columns but the CSV has {len(info.columns)}. Nothing was published.",
            )
        if column_types == "reference" and written_schema != reference["columns"]:
            raise AppError(
                "validation_failed",
                "The Parquet file's column names and types do not match the reference Parquet file. Nothing was published.",
            )
        if current_fingerprint(info, temp_dir, spec["memory_limit"], spec["threads"]) != info.fingerprint:
            raise AppError("source_changed", "The CSV file changed during the conversion. Nothing was published.", 409)
        status.data["parts_completed"] = 1
        status.within(1.0)

        status.stage("publishing")
        size = staged.stat().st_size
        _publish_one(name, staging, destination, overwrite=bool(spec.get("overwrite")))
        remove_tree(staging)

        output = destination / name
        result = {
            "job_id": spec["job_id"],
            "kind": "csv_to_parquet",
            "destination": str(destination),
            "output_path": str(output),
            "file_name": name,
            "size_bytes": size,
            "total_rows": int(rows_written),
            "column_count": int(columns_written),
            "source_bytes": info.size_bytes,
            "column_types": column_types,
            "reference_path": reference.get("path"),
            "compression": COMPRESSION,
            "duration_seconds": round(time.time() - started, 2),
            "validation": {
                "status": "passed",
                "checks": [
                    {"name": "source_unchanged", "passed": True, "detail": "The CSV file was unchanged before and after the conversion."},
                    {"name": "row_count", "passed": True, "detail": f"{int(rows_written):,} rows read from CSV = {int(rows_written):,} rows in the Parquet file."},
                    {"name": "columns", "passed": True, "detail": f"All {int(columns_written)} column(s) were written."},
                ],
            },
        }
        if column_types == "reference":
            result["validation"]["checks"].append(
                {"name": "reference_schema", "passed": True, "detail": "Column names, order and types match the reference Parquet file."}
            )
        write_json_atomic(job_dir / "result.json", result)
        status.finish("succeeded")
    except AppError as exc:
        _fail(status, staging, exc.to_dict())
    except duckdb.Error as exc:
        _fail(status, staging, friendly_duckdb_error(exc).to_dict())
    except OSError as exc:
        err = AppError("io_error", f"A file operation failed: {exc}")
        if getattr(exc, "winerror", None) == 112 or "space" in str(exc).lower():
            err = AppError("disk_full", "The disk ran out of space. Free up space on the destination drive and try again.")
        _fail(status, staging, err.to_dict())
    except Exception as exc:  # noqa: BLE001 - last resort, still never publish
        _fail(status, staging, {"code": "internal_error", "message": f"Unexpected error: {exc!r}"})
    finally:
        if con is not None:
            con.close()
        remove_tree(temp_dir)


def _fail(status: Status, staging: Path, error: dict) -> None:
    remove_tree(staging)
    status.finish("failed", error)


def _publish_one(name: str, staging: Path, destination: Path, overwrite: bool) -> None:
    """Move the verified file into place. An existing file is replaced only with ``overwrite``,
    and is put back if the move fails (e.g. the old file is open in another program)."""
    target = destination / name
    if target.exists() and not overwrite:
        raise AppError("destination_collision", f"{name} appeared in the destination during the conversion. Nothing was published.", 409)
    backup = staging / "_replaced"
    set_aside = False
    if target.exists():
        backup.mkdir(exist_ok=True)
        try:
            os.rename(target, backup / name)
        except PermissionError as exc:
            raise AppError(
                "destination_locked",
                f"Cannot replace {name}: it is open in another program. Close it and convert again. Nothing was changed.",
                409,
            ) from exc
        set_aside = True
    try:
        os.rename(staging / name, target)
    except OSError:
        if set_aside:
            try:
                os.rename(backup / name, target)
            except OSError:
                keep = destination / f"_replaced_files_{time.strftime('%Y%m%d_%H%M%S')}"
                os.rename(backup, keep)
                raise AppError("publish_failed", f"Publishing failed and the original file could not be put back. It is safe in {keep}.")
        raise

