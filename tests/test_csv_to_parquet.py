"""CSV to Parquet: one CSV file into one Parquet file, through the API and worker."""

import duckdb

from backend import naming

from .conftest import convert, inspect, make_parquet, preview, wait_job


def csv_inspect(client, path):
    r = client.post("/csv/inspect", json={"source_path": str(path)})
    assert r.status_code == 200, r.text
    return r.json()


def csv_convert(client, fingerprint, dest, file_name="Out", **kw):
    r = client.post("/csv/jobs", json={"fingerprint": fingerprint, "destination_dir": str(dest), "file_name": file_name, **kw})
    assert r.status_code == 200, r.text
    job_id = r.json()["job_id"]
    st = wait_job(client, job_id)
    res = client.get(f"/jobs/{job_id}/result")
    return st, (res.json() if res.status_code == 200 else None)


def read_parquet(path):
    con = duckdb.connect()
    return con.execute(f"SELECT * FROM read_parquet('{path}') ORDER BY 1").fetchall(), con.execute(
        f"DESCRIBE SELECT * FROM read_parquet('{path}')"
    ).fetchall()


def test_single_csv_to_one_parquet(env):
    src = env.root / "sales.csv"
    src.write_text('id;name;amount\n1;"comma, inside";1.5\n2;"";\n3;café 数据;2\n', encoding="utf-8")
    info = csv_inspect(env.client, src)
    assert info["format"] == "csv" and info["delimiter"] == ";" and info["has_header"]
    assert [c["name"] for c in info["columns"]] == ["id", "name", "amount"]

    out = env.root / "out"
    status, result = csv_convert(env.client, info["fingerprint"], out, file_name="Sales Nov.parquet")
    assert status["state"] == "succeeded", status
    assert result["file_name"] == "Sales Nov.parquet" and result["total_rows"] == 3
    assert sorted(p.name for p in out.iterdir()) == ["Sales Nov.parquet"]

    rows, schema = read_parquet(out / "Sales Nov.parquet")
    # An empty quoted field stays empty text; an empty field is NULL.
    assert rows == [(1, "comma, inside", 1.5), (2, "", None), (3, "café 数据", 2.0)]
    assert [(c[0], c[1]) for c in schema] == [("id", "BIGINT"), ("name", "VARCHAR"), ("amount", "DOUBLE")]


def test_all_text_keeps_leading_zeros(env):
    src = env.root / "codes.csv"
    src.write_text("id,code\n1,007\n2,010\n", encoding="utf-8")
    info = csv_inspect(env.client, src)
    out = env.root / "out"
    status, result = csv_convert(env.client, info["fingerprint"], out, file_name="codes", column_types="text")
    assert status["state"] == "succeeded", status
    rows, schema = read_parquet(out / "codes.parquet")
    assert rows == [("1", "007"), ("2", "010")]
    assert {c[1] for c in schema} == {"VARCHAR"}


def test_folder_is_rejected(env):
    folder = env.root / "parts"
    folder.mkdir()
    (folder / "a.csv").write_text("x\n1\n", encoding="utf-8")
    r = env.client.post("/csv/inspect", json={"source_path": str(folder)})
    assert r.status_code == 400 and r.json()["detail"]["code"] == "source_is_folder"


def test_round_trip_from_this_tools_csv_output(env):
    src = make_parquet(env.root / "src.parquet", "SELECT i AS id, CASE WHEN i % 3 = 0 THEN NULL ELSE 's' || i END AS s FROM range(2500) r(i)")
    plan = preview(env.client, inspect(env.client, src)["fingerprint"], mode="single")
    csv_out = env.root / "csv"
    status, _ = convert(env.client, plan["preview_id"], csv_out)
    assert status["state"] == "succeeded"

    info = csv_inspect(env.client, csv_out / "Out.csv")
    status, result = csv_convert(env.client, info["fingerprint"], env.root / "back", file_name="roundtrip")
    assert status["state"] == "succeeded", status
    con = duckdb.connect()
    diff = con.execute(
        f"SELECT count(*) FROM ((SELECT * FROM '{src}' EXCEPT ALL SELECT * FROM '{env.root / 'back' / 'roundtrip.parquet'}') "
        f"UNION ALL (SELECT * FROM '{env.root / 'back' / 'roundtrip.parquet'}' EXCEPT ALL SELECT * FROM '{src}'))"
    ).fetchone()[0]
    assert diff == 0 and result["total_rows"] == 2500


def test_existing_file_needs_overwrite(env):
    src = env.root / "a.csv"
    src.write_text("x\n1\n", encoding="utf-8")
    info = csv_inspect(env.client, src)
    out = env.root / "out"
    out.mkdir()
    (out / "a.parquet").write_bytes(b"old")
    r = env.client.post("/csv/jobs", json={"fingerprint": info["fingerprint"], "destination_dir": str(out), "file_name": "a"})
    assert r.status_code == 409 and r.json()["detail"]["code"] == "destination_collision"

    status, result = csv_convert(env.client, info["fingerprint"], out, file_name="a", overwrite=True)
    assert status["state"] == "succeeded", status
    assert read_parquet(out / "a.parquet")[0] == [(1,)]
    assert sorted(p.name for p in out.iterdir()) == ["a.parquet"]


def test_bad_inputs(env):
    assert env.client.post("/csv/inspect", json={"source_path": str(env.root / "nope.csv")}).status_code == 404
    (env.root / "x.parquet").write_bytes(b"")
    r = env.client.post("/csv/inspect", json={"source_path": str(env.root / "x.parquet")})
    assert r.json()["detail"]["code"] == "source_not_csv"

    src = env.root / "a.csv"
    src.write_text("x\n1\n", encoding="utf-8")
    fp = csv_inspect(env.client, src)["fingerprint"]
    for bad in ("", "a:b", "CON", ".hidden"):
        r = env.client.post("/csv/jobs", json={"fingerprint": fp, "destination_dir": str(env.root / "o"), "file_name": bad})
        assert r.json()["detail"]["code"] == "invalid_file_name", bad
    r = env.client.post("/csv/jobs", json={"fingerprint": "nope", "destination_dir": str(env.root / "o"), "file_name": "a"})
    assert r.status_code == 409


def test_latin1_csv_is_read(env):
    src = env.root / "old.csv"
    src.write_bytes("name\ncaf\xe9\n".encode("latin-1"))
    info = csv_inspect(env.client, src)
    assert info["encoding"] == "latin-1"
    status, _ = csv_convert(env.client, info["fingerprint"], env.root / "out", file_name="old")
    assert status["state"] == "succeeded", status
    assert read_parquet(env.root / "out" / "old.parquet")[0] == [("café",)]


def test_type_mismatch_suggests_text(env):
    src = env.root / "late.csv"
    src.write_text("id\n" + "1\n" * 30000 + "abc\n", encoding="utf-8")
    info = csv_inspect(env.client, src)
    status, _ = csv_convert(env.client, info["fingerprint"], env.root / "out", file_name="late")
    if status["state"] == "failed":
        assert status["error"]["code"] == "csv_type_mismatch", status
        assert not (env.root / "out" / "late.parquet").exists()
    status, result = csv_convert(env.client, info["fingerprint"], env.root / "out2", file_name="late", column_types="text")
    assert status["state"] == "succeeded" and result["total_rows"] == 30001


def test_health_reports_job_kind(env):
    src = env.root / "a.csv"
    src.write_text("x\n1\n", encoding="utf-8")
    info = csv_inspect(env.client, src)
    csv_convert(env.client, info["fingerprint"], env.root / "out", file_name="a")
    assert env.client.get("/health").json()["running_job_kind"] is None


def test_validate_file_name():
    assert naming.validate_file_name("Sales", ".parquet") == "Sales.parquet"
    assert naming.validate_file_name(" Sales.PARQUET ", ".parquet") == "Sales.parquet"


def test_types_from_reference_parquet(env):
    ref = make_parquet(
        env.root / "ref.parquet",
        "SELECT 'MY001'::VARCHAR AS store, 7::INTEGER AS qty, 12.50::DECIMAL(18,2) AS price, DATE '2026-11-01' AS day, true AS active",
    )
    src = env.root / "new.csv"
    # Same names, different order; the store code looks numeric and qty is empty in one row.
    src.write_text("qty,store,day,price,active\n3,007,2026-12-01,1.20,false\n,010,2026-12-02,3,true\n", encoding="utf-8")
    info = csv_inspect(env.client, src)

    check = env.client.post("/csv/reference", json={"fingerprint": info["fingerprint"], "reference_path": str(ref)}).json()
    assert check["matches"] and not check["same_order"]
    assert [c["name"] for c in check["columns"]] == ["store", "qty", "price", "day", "active"]

    out = env.root / "out"
    status, result = csv_convert(env.client, info["fingerprint"], out, file_name="typed", column_types="reference", reference_path=str(ref))
    assert status["state"] == "succeeded", status
    assert any(c["name"] == "reference_schema" for c in result["validation"]["checks"])
    con = duckdb.connect()
    typed = out / "typed.parquet"
    assert con.execute(f"DESCRIBE SELECT * FROM '{typed}'").fetchall() == con.execute(f"DESCRIBE SELECT * FROM '{ref}'").fetchall()
    rows = con.execute(f"SELECT store, qty, CAST(price AS VARCHAR), CAST(day AS VARCHAR), active FROM '{typed}' ORDER BY store").fetchall()
    assert rows == [("007", 3, "1.20", "2026-12-01", False), ("010", None, "3.00", "2026-12-02", True)]


def test_reference_must_have_same_columns(env):
    ref = make_parquet(env.root / "ref.parquet", "SELECT 1 AS a, 2 AS b")
    src = env.root / "x.csv"
    src.write_text("a,B,c\n1,2,3\n", encoding="utf-8")
    info = csv_inspect(env.client, src)
    check = env.client.post("/csv/reference", json={"fingerprint": info["fingerprint"], "reference_path": str(ref)}).json()
    assert not check["matches"]
    assert any("3 column(s)" in p for p in check["problems"])
    assert any("not in the CSV: b" in p for p in check["problems"])
    r = env.client.post(
        "/csv/jobs",
        json={"fingerprint": info["fingerprint"], "destination_dir": str(env.root / "o"), "file_name": "x", "column_types": "reference", "reference_path": str(ref)},
    )
    assert r.status_code == 400 and r.json()["detail"]["code"] == "reference_mismatch"
    assert not (env.root / "o").exists()


def test_reference_value_that_does_not_fit_fails_cleanly(env):
    ref = make_parquet(env.root / "ref.parquet", "SELECT 1::INTEGER AS n")
    src = env.root / "bad.csv"
    src.write_text("n\n1\nabc\n", encoding="utf-8")
    info = csv_inspect(env.client, src)
    status, _ = csv_convert(env.client, info["fingerprint"], env.root / "out", file_name="bad", column_types="reference", reference_path=str(ref))
    assert status["state"] == "failed" and status["error"]["code"] == "csv_reference_type_mismatch", status
    assert not (env.root / "out" / "bad.parquet").exists()
