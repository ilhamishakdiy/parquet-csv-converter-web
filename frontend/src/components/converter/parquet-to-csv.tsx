"use client";

import { useCallback, useMemo, useState } from "react";
import { ConfigStep, defaultConfig, parseRowLimit, type ConfigState } from "@/components/converter/config-step";
import { ConvertStep } from "@/components/converter/convert-step";
import { JobPanel } from "@/components/converter/job-panel";
import { PreviewStep } from "@/components/converter/preview-step";
import { SourceStep } from "@/components/converter/source-step";
import type { ConnectionState } from "@/hooks/use-connection";
import type { JobHandle } from "@/hooks/use-job";
import { ApiError, api } from "@/lib/api";
import type { CollisionPolicy, Plan, PreviewRequest, SourceInfo } from "@/lib/types";

function stem(fileName: string): string {
  return fileName.replace(/\.parquet$/i, "").replace(/[<>:"/\\|?*]/g, "_");
}

function buildRequest(source: SourceInfo, c: ConfigState): PreviewRequest | null {
  const rowLimit = c.mode === "single" ? 0 : parseRowLimit(c.rowLimitText);
  if (rowLimit === null) return null;
  return {
    fingerprint: source.fingerprint,
    mode: c.mode,
    filter_column: c.filterColumn,
    group_columns: c.mode === "group" ? c.groupColumns : [],
    row_limit: c.mode === "single" ? 800_000 : rowLimit,
    oversize_policy: c.mode === "group" ? c.oversizePolicy : "strict",
    output_prefix: c.prefix.trim(),
  };
}

/** Parquet to CSV: inspect, configure the split, preview the exact files, convert. */
export function ParquetToCsv({ conn, job }: { conn: ConnectionState; job: JobHandle }) {
  const ready = conn.status === "ready";

  const [sourcePath, setSourcePath] = useState("");
  const [inspectedPath, setInspectedPath] = useState<string | null>(null);
  const [source, setSource] = useState<SourceInfo | null>(null);
  const [inspecting, setInspecting] = useState(false);
  const [inspectError, setInspectError] = useState<string | null>(null);

  const [config, setConfig] = useState<ConfigState>(defaultConfig);

  const [plan, setPlan] = useState<Plan | null>(null);
  const [planKey, setPlanKey] = useState<string | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);

  const [destination, setDestination] = useState("");
  const [collision, setCollision] = useState<CollisionPolicy>("fail");
  const [ack, setAck] = useState(false);
  const [starting, setStarting] = useState(false);
  const [convertError, setConvertError] = useState<string | null>(null);

  const handleError = useCallback(
    (err: unknown, set: (m: string) => void) => {
      if (err instanceof ApiError) {
        if (err.code === "invalid_token" || err.code === "backend_unreachable") conn.refresh();
        set(err.message);
      } else set(String(err));
    },
    [conn],
  );

  const sourceStale = source !== null && sourcePath.trim() !== inspectedPath;
  const request = useMemo(() => (source ? buildRequest(source, config) : null), [source, config]);
  const configKey = request ? JSON.stringify(request) : null;
  const planStale = plan !== null && (planKey !== configKey || sourceStale);

  const invalidReason = !source
    ? "Inspect a source file first."
    : sourceStale
      ? "Inspect the changed source path first."
      : !config.prefix.trim()
        ? "Enter a filename prefix."
        : request === null
          ? "Enter a valid row limit."
          : config.mode === "group" && config.groupColumns.length === 0
            ? "Add at least one grouping column."
            : null;

  const needsAck = !!plan && !planStale && plan.requires_acknowledgement;
  const blockedReason = !plan
    ? "Preview the files first."
    : planStale
      ? "Refresh the preview first."
      : !plan.can_convert
        ? "Fix the blocking problem shown in the preview."
        : !destination.trim()
          ? "Enter a destination folder."
          : needsAck && !ack
            ? "Confirm the oversized files above."
            : null;

  const jobActive = job.jobId !== null;
  const jobRunning = job.status?.state === "running" || (jobActive && !job.status);

  const inspect = async (picked?: string) => {
    const path = (picked ?? sourcePath).trim();
    if (picked !== undefined) setSourcePath(picked);
    setInspecting(true);
    setInspectError(null);
    try {
      const info = await api.inspect(path);
      if (!source || source.fingerprint !== info.fingerprint) {
        // FR-03: a new or changed source clears column selections and the preview.
        setConfig((c) => ({ ...c, filterColumn: null, groupColumns: [], prefix: c.prefix || stem(info.file_name) }));
        setPlan(null);
        setPlanKey(null);
      }
      setSource(info);
      setInspectedPath(path);
    } catch (err) {
      setSource(null);
      setPlan(null);
      handleError(err, setInspectError);
    } finally {
      setInspecting(false);
    }
  };

  const preview = async () => {
    if (!request) return;
    setPreviewing(true);
    setPreviewError(null);
    try {
      const p = await api.preview(request);
      setPlan(p);
      setPlanKey(JSON.stringify(request));
      setAck(false);
    } catch (err) {
      setPlan(null);
      handleError(err, setPreviewError);
    } finally {
      setPreviewing(false);
    }
  };

  const convert = async () => {
    if (!plan || blockedReason) return;
    setStarting(true);
    setConvertError(null);
    try {
      const created = await api.createJob({
        preview_id: plan.preview_id,
        destination_dir: destination.trim(),
        collision_policy: collision,
        acknowledge_oversize: ack,
      });
      job.start(created.job_id, "parquet_to_csv");
      // The progress card is at the top of the page.
      window.scrollTo({ top: 0, behavior: "smooth" });
    } catch (err) {
      handleError(err, setConvertError);
      requestAnimationFrame(() =>
        document.getElementById("convert-error")?.scrollIntoView({ behavior: "smooth", block: "center" }),
      );
    } finally {
      setStarting(false);
    }
  };

  const resetJob = () => {
    if (job.result) {
      // Outputs now exist in the destination; require a fresh preview for the next run.
      setPlan(null);
      setPlanKey(null);
    }
    job.reset();
  };

  const locked = !ready || jobActive;

  return (
    <>
      {job.kind === "parquet_to_csv" && (
        <JobPanel job={job} onReset={resetJob} filterColumn={plan?.filter_column ?? null} />
      )}
      <SourceStep
        disabled={locked}
        path={sourcePath}
        onPathChange={setSourcePath}
        onInspect={() => inspect()}
        onBrowsed={(p) => inspect(p)}
        onBrowseError={setInspectError}
        inspecting={inspecting}
        error={inspectError}
        source={source}
        stale={sourceStale}
        approvedRoots={conn.health?.approved_roots}
      />
      <ConfigStep disabled={locked || !source || sourceStale} columns={source?.columns ?? []} config={config} onChange={setConfig} />
      <PreviewStep
        disabled={locked || !source}
        canPreview={!invalidReason}
        invalidReason={invalidReason}
        onPreview={preview}
        previewing={previewing}
        error={previewError}
        plan={plan}
        stale={planStale}
      />
      <ConvertStep
        disabled={locked || !plan}
        destination={destination}
        onDestinationChange={setDestination}
        onBrowseError={setConvertError}
        collision={collision}
        onCollisionChange={setCollision}
        needsAck={needsAck}
        ack={ack}
        onAckChange={setAck}
        canConvert={!blockedReason && !jobRunning}
        blockedReason={blockedReason}
        starting={starting}
        onConvert={convert}
        error={convertError}
      />
    </>
  );
}
