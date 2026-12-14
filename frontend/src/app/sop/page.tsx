import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import { ArrowRight } from "lucide-react";
import { Button } from "@/components/ui/button";

export const metadata: Metadata = {
  title: "SOP | Parquet to CSV Converter",
};

const BEFORE: ReactNode[] = [
  <>
    The converter is set up on your PC. If not, follow{" "}
    <Link className="underline" href="/start/">
      How to start
    </Link>{" "}
    first.
  </>,
  <>
    Start it with the <strong>Parquet to CSV Converter</strong> shortcut on your desktop (or Start.bat) and keep its
    black window open.
  </>,
  <>
    On the Converter page, wait until the badge shows <strong>Converter connected</strong>.
  </>,
];

const PARQUET_TO_CSV: [string, ReactNode][] = [
  ["Choose the mode", <>At the top of the Converter page, click <strong>Parquet → CSV</strong>.</>],
  [
    "Choose the Parquet source",
    <>
      Click <strong>Browse…</strong> and pick a <code>.parquet</code> file, or paste the path of a file or a folder of
      shards (e.g. a BigQuery export) and click <strong>Inspect</strong>.
    </>,
  ],
  [
    "Configure the output",
    <>
      Enter a <strong>Filename prefix</strong> and pick an export mode: <strong>Single CSV</strong>,{" "}
      <strong>Split by row count</strong>, or <strong>Group-aware split</strong> (keeps e.g. a store in one file).
      Optionally separate files by a filter column.
    </>,
  ],
  [
    "Preview the files",
    <>
      Click <strong>Preview</strong> and check the file names and row counts. Nothing is written yet.
    </>,
  ],
  [
    "Convert",
    <>
      Choose the <strong>Destination folder</strong>, choose what happens if files with the same names already exist,
      then click <strong>Convert</strong>. Wait for <strong>Conversion complete</strong> and open the folder or{" "}
      <code>_catalog.csv</code>.
    </>,
  ],
];

const CSV_TO_PARQUET: [string, ReactNode][] = [
  ["Choose the mode", <>At the top of the Converter page, click <strong>CSV → Parquet</strong>.</>],
  [
    "Choose the CSV file",
    <>
      Click <strong>Browse…</strong> and pick one <code>.csv</code> file, or paste its path and click{" "}
      <strong>Inspect</strong>. Check the column names shown.
    </>,
  ],
  [
    "Column types",
    <>
      Leave <strong>Detect from the CSV</strong>. Pick <strong>Keep every column as text</strong> for codes with
      leading zeros (e.g. 007). Pick <strong>Same as an existing Parquet file</strong> to match an earlier file, then
      click <strong>Check columns</strong>.
    </>,
  ],
  [
    "Save as one Parquet file",
    <>
      Choose the <strong>Destination folder</strong> and type a <strong>File name</strong> (.parquet is added). Tick{" "}
      <strong>Replace the file if it already exists</strong> only to overwrite.
    </>,
  ],
  [
    "Convert",
    <>
      Click <strong>Convert to Parquet</strong> and wait for <strong>Conversion complete</strong>. Click{" "}
      <strong>Open destination folder</strong> to see the file.
    </>,
  ],
];

const IF_FAILS: ReactNode[] = [
  "Nothing is written when a conversion fails, and existing files are not changed. Read the message, fix the cause and convert again.",
  <>
    “A value further down the file does not match the column type”: choose <strong>Keep every column as text</strong>{" "}
    and convert again.
  </>,
  <>
    “The CSV file is not UTF-8 text”: in Excel, <strong>Save As</strong> → <strong>CSV UTF-8 (Comma delimited)</strong>.
  </>,
  <>
    “Older version” or “Not connected”: close the black converter window and start it again. More fixes are on{" "}
    <Link className="underline" href="/start/">
      How to start
    </Link>
    .
  </>,
];

export default function SopPage() {
  return (
    <div className="flex-1">
      <section className="border-b bg-muted/30">
        <div className="mx-auto max-w-5xl space-y-4 px-4 py-12">
          <h1 className="text-3xl font-semibold tracking-tight">SOP</h1>
          <p className="max-w-2xl text-muted-foreground">
            Standard steps for converting files with the converter: Parquet to CSV, and CSV to Parquet.
          </p>
        </div>
      </section>

      <div className="mx-auto max-w-5xl space-y-12 px-4 py-12">
        <section>
          <h2 className="text-xl font-semibold tracking-tight">Before you start</h2>
          <ul className="mt-4 list-disc space-y-2 pl-5 text-sm">
            {BEFORE.map((item, i) => (
              <li key={i}>{item}</li>
            ))}
          </ul>
        </section>

        <Procedure title="Parquet → CSV" steps={PARQUET_TO_CSV} />
        <Procedure title="CSV → Parquet" steps={CSV_TO_PARQUET} />

        <section>
          <h2 className="text-xl font-semibold tracking-tight">If it fails</h2>
          <ul className="mt-4 list-disc space-y-2 pl-5 text-sm">
            {IF_FAILS.map((item, i) => (
              <li key={i}>{item}</li>
            ))}
          </ul>
        </section>

        <div className="flex flex-col items-start gap-3 rounded-xl border bg-muted/30 p-5 sm:flex-row sm:items-center sm:justify-between">
          <p className="font-medium">Ready to convert?</p>
          <Button asChild>
            <Link href="/convert/">
              Open the converter <ArrowRight />
            </Link>
          </Button>
        </div>
      </div>
    </div>
  );
}

function Procedure({ title, steps }: { title: string; steps: [string, ReactNode][] }) {
  return (
    <section>
      <h2 className="text-xl font-semibold tracking-tight">{title}</h2>
      <ol className="mt-4 space-y-3">
        {steps.map(([stepTitle, body], i) => (
          <li key={stepTitle} className="flex gap-4 rounded-xl border bg-card p-5">
            <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-primary text-sm font-semibold text-primary-foreground">
              {i + 1}
            </span>
            <div className="space-y-1">
              <h3 className="font-medium">{stepTitle}</h3>
              <div className="text-sm text-muted-foreground">{body}</div>
            </div>
          </li>
        ))}
      </ol>
    </section>
  );
}
