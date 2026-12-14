"use client";

import { CheckCircle2, FolderOpen, ListChecks, Loader2, XCircle } from "lucide-react";
import { BrowseButton } from "@/components/converter/browse-button";
import { StepCard } from "@/components/converter/step-card";
import { ErrorAlert } from "@/components/converter/warnings-list";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatNumber } from "@/lib/format";
import type { CsvColumnTypes, CsvReferenceCheck } from "@/lib/types";

const OPTIONS: { value: CsvColumnTypes; title: string; body: string }[] = [
  { value: "detect", title: "Detect from the CSV", body: "Numbers, dates and text are recognised from the first rows." },
  { value: "text", title: "Keep every column as text", body: "Values stay exactly as written, e.g. leading zeros in 007." },
  {
    value: "reference",
    title: "Same as an existing Parquet file",
    body: "Copy the column types and order from a Parquet file with exactly the same column names.",
  },
];

/** CSV to Parquet: how column types are chosen, including copying them from a reference Parquet file. */
export function ColumnTypesStep({
  disabled,
  value,
  onChange,
  refPath,
  onRefPathChange,
  onCheck,
  checking,
  check,
  checkStale,
  error,
  onError,
}: {
  disabled: boolean;
  value: CsvColumnTypes;
  onChange: (v: CsvColumnTypes) => void;
  refPath: string;
  onRefPathChange: (v: string) => void;
  onCheck: (picked?: string) => void;
  checking: boolean;
  check: CsvReferenceCheck | null;
  checkStale: boolean;
  error: string | null;
  onError: (message: string | null) => void;
}) {
  return (
    <StepCard step={2} title="Column types" description="Choose how each column's type is set in the Parquet file." disabled={disabled}>
      <RadioGroup value={value} onValueChange={(v) => onChange(v as CsvColumnTypes)} className="grid gap-2 sm:grid-cols-3">
        {OPTIONS.map((o) => (
          <Label
            key={o.value}
            htmlFor={`types-${o.value}`}
            className="flex cursor-pointer items-start gap-2 rounded-lg border p-3 font-normal has-[[data-state=checked]]:border-primary has-[[data-state=checked]]:bg-muted/50"
          >
            <RadioGroupItem id={`types-${o.value}`} value={o.value} className="mt-0.5" />
            <span className="space-y-1">
              <span className="block font-medium">{o.title}</span>
              <span className="block text-xs text-muted-foreground">{o.body}</span>
            </span>
          </Label>
        ))}
      </RadioGroup>

      {value === "reference" && (
        <div className="space-y-3">
          <form
            className="flex flex-col gap-2 sm:flex-row sm:items-end"
            onSubmit={(e) => {
              e.preventDefault();
              onCheck();
            }}
          >
            <div className="flex-1 space-y-1.5">
              <Label htmlFor="ref-path">Existing Parquet file (or folder of shards)</Label>
              <Input
                id="ref-path"
                placeholder="e.g. C:\Users\you\Documents\sales_oct2026.parquet"
                value={refPath}
                onChange={(e) => onRefPathChange(e.target.value)}
                className="font-mono text-sm"
                spellCheck={false}
                autoComplete="off"
              />
            </div>
            <BrowseButton kind="file" initialPath={refPath} onPicked={(p) => onCheck(p)} onError={onError} icon={<FolderOpen />} disabled={checking}>
              Browse…
            </BrowseButton>
            <Button type="submit" disabled={!refPath.trim() || checking}>
              {checking ? <Loader2 className="animate-spin" /> : <ListChecks />}
              Check columns
            </Button>
          </form>
          <p className="text-xs text-muted-foreground">
            The CSV must have exactly the same column names (capital letters included) and the same number of columns.
            Only the schema is read, not the data.
          </p>
          <ErrorAlert message={error} />
          {check && (
            <div className={checkStale ? "space-y-2 opacity-50" : "space-y-2"}>
              {checkStale && (
                <p className="text-sm text-amber-700 dark:text-amber-300">The file or CSV changed. Check the columns again.</p>
              )}
              {check.matches ? (
                <p className="flex items-start gap-2 text-sm">
                  <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-emerald-600" />
                  <span>
                    All {formatNumber(check.columns.length)} columns match{" "}
                    <span className="font-mono text-xs">{check.file_name}</span>
                    {check.file_count > 1 && ` (${formatNumber(check.file_count)} shards)`}.
                    {!check.same_order && " The Parquet file will use the reference's column order."}
                  </span>
                </p>
              ) : (
                <div className="space-y-1 rounded-lg border border-destructive/40 p-3 text-sm">
                  <p className="flex items-center gap-2 font-medium">
                    <XCircle className="size-4 text-destructive" /> The columns do not match, so this file cannot be used.
                  </p>
                  <ul className="list-disc pl-6 text-muted-foreground">
                    {check.problems.map((p) => (
                      <li key={p}>{p}</li>
                    ))}
                  </ul>
                </div>
              )}
              <ScrollArea className="h-56 rounded-lg border">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Column</TableHead>
                      <TableHead>Type in the Parquet file</TableHead>
                      <TableHead className="text-right">Detected in the CSV</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {check.columns.map((c) => (
                      <TableRow key={c.name}>
                        <TableCell className="font-mono text-xs">{c.name}</TableCell>
                        <TableCell className="font-mono text-xs">{c.type}</TableCell>
                        <TableCell className="text-right font-mono text-xs text-muted-foreground">
                          {c.csv_type ?? <span className="text-destructive">missing</span>}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </ScrollArea>
            </div>
          )}
        </div>
      )}
    </StepCard>
  );
}
