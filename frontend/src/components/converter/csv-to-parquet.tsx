"use client";

import { useCallback, useState } from "react";
import { FileSearch, FolderOpen, Loader2, Play } from "lucide-react";
import { BrowseButton } from "@/components/converter/browse-button";
import { ColumnTypesStep } from "@/components/converter/column-types-step";
import { JobPanel } from "@/components/converter/job-panel";
import { StepCard } from "@/components/converter/step-card";
import { ErrorAlert } from "@/components/converter/warnings-list";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { ConnectionState } from "@/hooks/use-connection";
import type { JobHandle } from "@/hooks/use-job";
import { ApiError, api } from "@/lib/api";
import { formatBytes, formatNumber } from "@/lib/format";
import type { CsvColumnTypes, CsvReferenceCheck, CsvSourceInfo } from "@/lib/types";

const INVALID_NAME = /[<>:"/\\|?*]/;

function stem(fileName: string): string {
  return fileName.replace(/\.csv$/i, "").replace(/[<>:"/\\|?*]/g, "_");
}

function delimiterLabel(d: string): string {
  return { ",": "comma ( , )", ";": "semicolon ( ; )", "\t": "tab", "|": "pipe ( | )" }[d] ?? `"${d}"`;
}

/** CSV to Parquet: one CSV file into one .parquet file. */
export function CsvToParquet({ conn, job }: { conn: ConnectionState; job: JobHandle }) {
  const ready = conn.status === "ready";

  const [sourcePath, setSourcePath] = useState("");
  const [inspectedPath, setInspectedPath] = useState<string | null>(null);
  const [source, setSource] = useState<CsvSourceInfo | null>(null);
  const [inspecting, setInspecting] = useState(false);
  const [inspectError, setInspectError] = useState<string | null>(null);

  const [destination, setDestination] = useState("");
  const [fileName, setFileName] = useState("");
  const [columnTypes, setColumnTypes] = useState<CsvColumnTypes>("detect");
  const [refPath, setRefPath] = useState("");
  const [refCheck, setRefCheck] = useState<CsvReferenceCheck | null>(null);
  const [refCheckKey, setRefCheckKey] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const [refError, setRefError] = useState<string | null>(null);
  const [overwrite, setOverwrite] = useState(false);
  const [starting, setStarting] = useState(false);
  const [convertError, setConvertError] = useState<string | null>(null);
  const [startWarnings, setStartWarnings] = useState<string[]>([]);

  const handleError = useCallback(
    (err: unknown, set: (m: string) => void) => {
      if (err instanceof ApiError) {
        if (err.code === "invalid_token" || err.code === "backend_unreachable") conn.refresh();
        set(err.message);
      } else set(String(err));
    },
    [conn],
  );

  const stale = source !== null && sourcePath.trim() !== inspectedPath;
  const jobActive = job.jobId !== null;
  const locked = !ready || jobActive;
  const name = fileName.trim().replace(/\.parquet$/i, "").trim();
  // A check belongs to one CSV inspection and one reference path.
  const refKey = source ? `${source.fingerprint}|${refPath.trim()}` : null;
  const refStale = refCheck !== null && refCheckKey !== refKey;

  const blockedReason = !source
    ? "Inspect a CSV source first."
    : stale
      ? "Inspect the changed source path first."
      : !destination.trim()
        ? "Enter a destination folder."
        : !name
          ? "Enter a file name."
          : INVALID_NAME.test(name)
            ? 'The file name cannot contain < > : " / \\ | ? *'
            : columnTypes === "reference" && (!refCheck || refStale)
              ? "Check the columns against the existing Parquet file first."
              : columnTypes === "reference" && !refCheck?.matches
                ? "The CSV columns do not match the existing Parquet file."
                : null;

  const inspect = async (picked?: string) => {
    const path = (picked ?? sourcePath).trim();
    if (picked !== undefined) setSourcePath(picked);
    setInspecting(true);
    setInspectError(null);
    try {
      const info = await api.csvInspect(path);
      setSource(info);
      setInspectedPath(path);
      setFileName((n) => n || stem(info.file_name));
    } catch (err) {
      setSource(null);
      handleError(err, setInspectError);
    } finally {
      setInspecting(false);
    }
  };

  const checkReference = async (picked?: string) => {
    if (!source) return;
    const path = (picked ?? refPath).trim();
    if (picked !== undefined) setRefPath(picked);
    setChecking(true);
    setRefError(null);
    try {
      setRefCheck(await api.csvReference(source.fingerprint, path));
      setRefCheckKey(`${source.fingerprint}|${path}`);
    } catch (err) {
      setRefCheck(null);
      handleError(err, setRefError);
    } finally {
      setChecking(false);
    }
  };

  const convert = async () => {
    if (!source || blockedReason) return;
    setStarting(true);
    setConvertError(null);
    try {
      const created = await api.createCsvJob({
        fingerprint: source.fingerprint,
        destination_dir: destination.trim(),
        file_name: name,
        column_types: columnTypes,
        reference_path: columnTypes === "reference" ? refPath.trim() : null,
        overwrite,
      });
      setStartWarnings(created.warnings);
      job.start(created.job_id, "csv_to_parquet");
      window.scrollTo({ top: 0, behavior: "smooth" });
    } catch (err) {
      handleError(err, setConvertError);
      requestAnimationFrame(() =>
        document.getElementById("csv-convert-error")?.scrollIntoView({ behavior: "smooth", block: "center" }),
      );
    } finally {
      setStarting(false);
    }
  };

  const resetJob = () => {
    setStartWarnings([]);
    job.reset();
  };

  return (
    <>
      {job.kind === "csv_to_parquet" && (
        <>
          <JobPanel job={job} onReset={resetJob} />
          {startWarnings.length > 0 && job.status?.state === "running" && (
            <ul className="list-disc pl-5 text-sm text-amber-700 dark:text-amber-300">
              {startWarnings.map((w) => (
                <li key={w}>{w}</li>
              ))}
            </ul>
          )}
        </>
      )}

      <StepCard
        step={1}
        title="Choose the CSV file"
        description="Paste the full path of a .csv file, or browse to it. It is converted to one Parquet file. Nothing is uploaded."
        disabled={locked}
      >
        <form
          className="flex flex-col gap-2 sm:flex-row sm:items-end"
          onSubmit={(e) => {
            e.preventDefault();
            void inspect();
          }}
        >
          <div className="flex-1 space-y-1.5">
            <Label htmlFor="csv-source-path">CSV file</Label>
            <Input
              id="csv-source-path"
              placeholder="e.g. C:\Users\you\Documents\sales_nov2026.csv"
              value={sourcePath}
              onChange={(e) => setSourcePath(e.target.value)}
              spellCheck={false}
              autoComplete="off"
              className="font-mono text-sm"
            />
          </div>
          <Button type="submit" disabled={!sourcePath.trim() || inspecting}>
            {inspecting ? <Loader2 className="animate-spin" /> : <FileSearch />}
            Inspect
          </Button>
        </form>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <BrowseButton
            kind="file"
            format="csv"
            initialPath={sourcePath}
            onPicked={(p) => void inspect(p)}
            onError={setInspectError}
            icon={<FolderOpen />}
            disabled={inspecting}
          >
            Browse…
          </BrowseButton>
          <span className="text-xs text-muted-foreground">
            If the Explorer window doesn&apos;t appear, check the taskbar.
          </span>
        </div>
        {conn.health?.approved_roots && conn.health.approved_roots.length > 0 && (
          <p className="text-xs text-muted-foreground">
            Approved folders: <span className="font-mono">{conn.health.approved_roots.join("; ")}</span>
          </p>
        )}
        <ErrorAlert message={inspectError} />
        {source && (
          <div className={stale ? "opacity-50" : undefined}>
            {stale && (
              <p className="mb-2 text-sm text-amber-700 dark:text-amber-300">
                The path changed. Inspect again to use the new file.
              </p>
            )}
            <dl className="grid grid-cols-2 gap-3 rounded-lg border bg-muted/40 p-3 text-sm sm:grid-cols-4">
              <Stat label="File" value={source.file_name} mono />
              <Stat label="Size" value={formatBytes(source.size_bytes)} />
              <Stat label="Columns" value={formatNumber(source.columns.length)} />
              <Stat label="Separator" value={delimiterLabel(source.delimiter)} />
            </dl>
            <p className="mt-2 text-xs text-muted-foreground">
              Text encoding: {source.encoding.toUpperCase()}.{" "}
              {source.has_header ? "The first row is used as column names." : "No header row found: columns are named column0, column1, …"}{" "}
              The row count is checked during the conversion.
            </p>
            <ScrollArea className="mt-3 h-56 rounded-lg border">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Column</TableHead>
                    <TableHead className="text-right">Detected type</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {source.columns.map((c) => (
                    <TableRow key={c.name}>
                      <TableCell className="font-mono text-xs">{c.name}</TableCell>
                      <TableCell className="text-right font-mono text-xs text-muted-foreground">
                        {columnTypes === "text" ? "VARCHAR" : c.type}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </ScrollArea>
          </div>
        )}
      </StepCard>

      <ColumnTypesStep
        disabled={locked || !source || stale}
        value={columnTypes}
        onChange={setColumnTypes}
        refPath={refPath}
        onRefPathChange={setRefPath}
        onCheck={(p) => void checkReference(p)}
        checking={checking}
        check={refCheck}
        checkStale={refStale}
        error={refError}
        onError={setRefError}
      />

      <StepCard
        step={3}
        title="Save as one Parquet file"
        description="The file is written to a hidden staging folder first and appears only after its row count is verified."
        disabled={locked || !source}
      >
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label htmlFor="csv-dest">Destination folder</Label>
            <div className="flex gap-2">
              <Input
                id="csv-dest"
                placeholder="e.g. C:\Users\you\Documents\parquet"
                value={destination}
                onChange={(e) => setDestination(e.target.value)}
                className="font-mono text-sm"
                spellCheck={false}
                autoComplete="off"
              />
              <BrowseButton
                kind="folder"
                initialPath={destination}
                onPicked={(p) => setDestination(p)}
                onError={setConvertError}
                icon={<FolderOpen />}
              >
                Browse…
              </BrowseButton>
            </div>
            <p className="text-xs text-muted-foreground">Created if it does not exist (its parent folder must exist).</p>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="csv-file-name">File name</Label>
            <div className="flex items-center gap-1">
              <Input
                id="csv-file-name"
                placeholder="e.g. Malaysia_Sales_Nov2026"
                value={fileName}
                onChange={(e) => setFileName(e.target.value)}
                aria-invalid={!!name && INVALID_NAME.test(name)}
                className="font-mono text-sm"
                spellCheck={false}
                autoComplete="off"
              />
              <span className="font-mono text-sm text-muted-foreground">.parquet</span>
            </div>
            {destination.trim() && name && (
              <p className="truncate text-xs text-muted-foreground" title={`${destination.trim().replace(/[\\/]+$/, "")}\\${name}.parquet`}>
                Saves to <span className="font-mono">{`${destination.trim().replace(/[\\/]+$/, "")}\\${name}.parquet`}</span>
              </p>
            )}
          </div>
        </div>
        <div className="space-y-2">
          <Label htmlFor="csv-overwrite" className="flex items-start gap-2 font-normal">
            <Checkbox id="csv-overwrite" checked={overwrite} onCheckedChange={(v) => setOverwrite(v === true)} className="mt-0.5" />
            <span>
              <span className="block">Replace the file if it already exists</span>
              <span className="block text-xs text-muted-foreground">
                Otherwise the conversion stops and nothing is changed.
              </span>
            </span>
          </Label>
        </div>
        <ErrorAlert id="csv-convert-error" title="The conversion could not start" message={convertError} />
        <div className="flex items-center gap-3">
          <Button size="lg" onClick={convert} disabled={!!blockedReason || starting || jobActive}>
            {starting ? <Loader2 className="animate-spin" /> : <Play />}
            Convert to Parquet
          </Button>
          {blockedReason && <span className="text-sm text-muted-foreground">{blockedReason}</span>}
        </div>
      </StepCard>
    </>
  );
}

function Stat({ label, value, mono }: { label: string; value: string; mono?: boolean }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className={mono ? "truncate font-mono text-xs leading-5" : "font-medium tabular-nums"} title={value}>
        {value}
      </dd>
    </div>
  );
}
