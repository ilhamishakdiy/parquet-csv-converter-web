"use client";

import { useCallback, useEffect, useState } from "react";
import { ArrowRight, Lock } from "lucide-react";
import { ConnectionBadge, SetupGuide } from "@/components/converter/connection-panel";
import { CsvToParquet } from "@/components/converter/csv-to-parquet";
import { ParquetToCsv } from "@/components/converter/parquet-to-csv";
import { ErrorAlert } from "@/components/converter/warnings-list";
import { useConnection } from "@/hooks/use-connection";
import { useJob } from "@/hooks/use-job";
import { ApiError } from "@/lib/api";
import type { JobKind } from "@/lib/types";
import { cn } from "@/lib/utils";

const MODES: { value: JobKind; from: string; to: string; body: string }[] = [
  { value: "parquet_to_csv", from: "Parquet", to: "CSV", body: "Split into Excel-friendly CSV files" },
  { value: "csv_to_parquet", from: "CSV", to: "Parquet", body: "Convert a CSV file to a Parquet file" },
];

export function ConverterApp() {
  const conn = useConnection();
  const [mode, setMode] = useState<JobKind>("parquet_to_csv");
  const [jobError, setJobError] = useState<string | null>(null);
  const onJobError = useCallback((err: unknown) => setJobError(err instanceof ApiError ? err.message : String(err)), []);
  const job = useJob(onJobError);
  const { start } = job;

  // Reattach to a conversion that is already running (e.g. after a page reload), in its own mode.
  const runningId = conn.health?.running_job_id;
  const runningKind = conn.health?.running_job_kind ?? "parquet_to_csv";
  useEffect(() => {
    if (!runningId || job.jobId) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- sync with server-side job state
    setMode(runningKind);
    start(runningId, runningKind);
  }, [runningId, runningKind, job.jobId, start]);

  const jobActive = job.jobId !== null;

  return (
    <div className="flex-1 bg-muted/30">
      <div className="mx-auto max-w-5xl space-y-4 px-4 py-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-xl font-semibold tracking-tight">Converter</h1>
            <p className="flex items-center gap-1 text-xs text-muted-foreground">
              <Lock className="size-3" /> All processing happens on this PC. Nothing is uploaded.
            </p>
          </div>
          <ConnectionBadge conn={conn} />
        </div>
        <SetupGuide conn={conn} />

        <div role="tablist" aria-label="Conversion direction" className="grid gap-2 sm:grid-cols-2">
          {MODES.map((m) => {
            const selected = mode === m.value;
            return (
              <button
                key={m.value}
                type="button"
                role="tab"
                aria-selected={selected}
                disabled={jobActive && !selected}
                title={jobActive && !selected ? "Finish or cancel the current conversion first." : undefined}
                onClick={() => setMode(m.value)}
                className={cn(
                  "flex flex-col items-start gap-0.5 rounded-xl border bg-card px-4 py-3 text-left transition-colors",
                  "hover:bg-muted/50 disabled:cursor-not-allowed disabled:opacity-50",
                  selected && "border-primary ring-2 ring-primary/20",
                )}
              >
                <span className="flex items-center gap-1.5 font-medium">
                  {m.from} <ArrowRight className="size-4" /> {m.to}
                </span>
                <span className="text-xs text-muted-foreground">{m.body}</span>
              </button>
            );
          })}
        </div>
        <ErrorAlert message={jobError} />

        {/* Both stay mounted so switching back keeps what was entered. */}
        <div className="space-y-4" hidden={mode !== "parquet_to_csv"}>
          <ParquetToCsv conn={conn} job={job} />
        </div>
        <div className="space-y-4" hidden={mode !== "csv_to_parquet"}>
          <CsvToParquet conn={conn} job={job} />
        </div>
      </div>
    </div>
  );
}
