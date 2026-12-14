"use client";

import { useCallback, useEffect, useState } from "react";
import { ApiError, api } from "@/lib/api";
import { estimateRemaining, type Eta, type ProgressSample } from "@/lib/eta";
import type { CsvJobResult, JobKind, JobResult, JobStatus } from "@/lib/types";

const POLL_MS = 750;

export type JobHandle = {
  jobId: string | null;
  kind: JobKind | null;
  status: JobStatus | null;
  /** Set once the job succeeded; its shape depends on kind. */
  result: JobResult | CsvJobResult | null;
  eta: Eta | null;
  cancelling: boolean;
  start: (jobId: string, kind: JobKind) => void;
  cancel: () => Promise<void>;
  reset: () => void;
};

/** One conversion at a time (the local API runs one job), polled until it ends. */
export function useJob(onError: (err: unknown) => void): JobHandle {
  const [job, setJob] = useState<{ id: string; kind: JobKind } | null>(null);
  const [status, setStatus] = useState<JobStatus | null>(null);
  const [result, setResult] = useState<JobResult | CsvJobResult | null>(null);
  const [eta, setEta] = useState<Eta | null>(null);
  const [cancelling, setCancelling] = useState(false);

  useEffect(() => {
    if (!job) return;
    let stop = false;
    let timer: ReturnType<typeof setTimeout>;
    const samples: ProgressSample[] = [];
    const tick = async () => {
      try {
        const st = await api.jobStatus(job.id);
        if (stop) return;
        setStatus(st);
        samples.push({ t: st.elapsed_seconds, p: st.progress });
        const remaining = st.state === "running" ? estimateRemaining(samples) : null;
        setEta(remaining === null ? null : { seconds: remaining, finishAt: Date.now() + remaining * 1000 });
        if (st.state === "succeeded") {
          setResult(job.kind === "csv_to_parquet" ? await api.csvJobResult(job.id) : await api.jobResult(job.id));
          return;
        }
        if (st.state !== "running") return;
      } catch (err) {
        if (err instanceof ApiError && err.status === 404) {
          setJob(null);
          return;
        }
      }
      if (!stop) timer = setTimeout(tick, POLL_MS);
    };
    void tick();
    return () => {
      stop = true;
      clearTimeout(timer);
    };
  }, [job]);

  const start = useCallback((id: string, kind: JobKind) => {
    setStatus(null);
    setResult(null);
    setEta(null);
    setJob({ id, kind });
  }, []);

  const cancel = async () => {
    if (!job) return;
    setCancelling(true);
    try {
      setStatus(await api.cancelJob(job.id));
    } catch (err) {
      onError(err);
    } finally {
      setCancelling(false);
    }
  };

  const reset = () => {
    setJob(null);
    setStatus(null);
    setResult(null);
  };

  return { jobId: job?.id ?? null, kind: job?.kind ?? null, status, result, eta, cancelling, start, cancel, reset };
}
