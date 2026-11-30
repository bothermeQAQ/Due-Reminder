"use client";
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { api, refreshAll } from "@/lib/api";
import { Button, ErrorText, Field, Input, Segmented, Select, Textarea, cn, useToast } from "@/components/ui";

const SAMPLES = [
  { id: "syllabus.pdf", label: "syllabus PDF" },
  { id: "syllabus-scanned.pdf", label: "scanned syllabus" },
  { id: "canvas-feed.ics", label: "Canvas .ics" },
  { id: "extension.eml", label: "extension email" },
  { id: "gradescope.html", label: "Gradescope page" },
];

export type ImportKind = "auto" | "syllabus" | "ics" | "email" | "gradescope";

const KIND_HELP: Record<ImportKind, string> = {
  auto: "Syllabus PDFs (text or scanned), .ics calendars, .eml emails and saved Gradescope pages.",
  syllabus: "A syllabus or schedule as PDF, Word-exported PDF, text or Markdown. Scanned PDFs are read with OCR.",
  ics: "A calendar file exported from Canvas or any calendar app.",
  email: "Emails saved as .eml (Gmail: ⋮ → Download message).",
  gradescope: "Your Gradescope course page saved as HTML (⌘S / Ctrl+S → “Webpage, HTML only”).",
};

/** Upload or paste → extracted items → Review. Nothing becomes a task before the user confirms. */
export function ImportPanel({ defaultKind = "auto", compact, onImported, onBusy }: { defaultKind?: ImportKind; compact?: boolean; onBusy?: (busy: boolean) => void; onImported?: (batchIds: string[]) => void }) {
  const router = useRouter();
  const toast = useToast();
  const [mode, setMode] = useState<"file" | "text">("file");
  const [kind, setKind] = useState<ImportKind>(defaultKind);
  const [textKind, setTextKind] = useState<"email" | "syllabus" | "gradescope">(defaultKind === "gradescope" ? "gradescope" : defaultKind === "email" ? "email" : "syllabus");
  const [text, setText] = useState("");
  const [courseCode, setCourseCode] = useState("");
  const [refDate, setRefDate] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const [drag, setDrag] = useState(false);
  const [busy, setLocalBusy] = useState(false);
  const setBusy = (value: boolean) => {
    setLocalBusy(value);
    onBusy?.(value);
  };
  const [err, setErr] = useState<unknown>(null);
  const input = useRef<HTMLInputElement>(null);

  const done = (batchIds: string[], warnings: string[]) => {
    refreshAll();
    if (warnings.length) toast(warnings[0]);
    if (onImported) return onImported(batchIds);
    if (batchIds.length === 1) router.push(`/review/${batchIds[0]}`);
    else toast(`${batchIds.length} imports are ready to review`);
  };

  const upload = async (list: File[]) => {
    setBusy(true);
    setErr(null);
    try {
      const fd = new FormData();
      list.forEach((f) => fd.append("files", f));
      fd.set("kind", kind);
      if (courseCode) fd.set("courseCode", courseCode);
      if (refDate) fd.set("referenceDate", refDate);
      const r = await api<{ results: Array<{ batchId: string; warnings: string[] }> }>("/api/imports/upload", { method: "POST", body: fd });
      setFiles([]);
      if (input.current) input.current.value = "";
      done(
        r.results.map((x) => x.batchId),
        r.results.flatMap((x) => x.warnings),
      );
    } catch (e) {
      setErr(e);
    } finally {
      setBusy(false);
    }
  };

  const sample = async (id: string) => {
    setBusy(true);
    setErr(null);
    try {
      const res = await fetch(`/api/samples/${id}`);
      if (!res.ok) throw new Error("Couldn't load the sample.");
      const blob = await res.blob();
      const name = /filename="([^"]+)"/.exec(res.headers.get("content-disposition") ?? "")?.[1] ?? id;
      await upload([new File([blob], name, { type: blob.type })]);
    } catch (e) {
      setErr(e);
      setBusy(false);
    }
  };

  const paste = async () => {
    setBusy(true);
    setErr(null);
    try {
      const r = await api<{ batchId: string; warnings: string[] }>("/api/imports/text", { method: "POST", json: { kind: textKind, text, courseCode: courseCode || null, referenceDate: refDate || null } });
      setText("");
      done([r.batchId], r.warnings);
    } catch (e) {
      setErr(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      <Segmented
        label="Import from"
        value={mode}
        onChange={setMode}
        options={[
          { value: "file", label: "Upload files" },
          { value: "text", label: "Paste text" },
        ]}
      />
      {mode === "file" ? (
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setDrag(true);
          }}
          onDragLeave={() => setDrag(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDrag(false);
            setFiles(Array.from(e.dataTransfer.files).slice(0, 5));
          }}
          className={cn("rounded-panel border border-dashed px-5 text-center transition-colors", compact ? "py-5" : "py-8", drag ? "border-accent bg-accent-soft" : "border-line-strong bg-surface")}
        >
          <p className="text-body text-ink">
            Drop files here, or{" "}
            <button type="button" className="font-medium text-accent-text hover:underline" onClick={() => input.current?.click()}>
              choose files
            </button>
          </p>
          <p className="mx-auto mt-1 max-w-md text-small text-ink-3">{KIND_HELP[kind]}</p>
          <input ref={input} type="file" multiple accept=".pdf,.ics,.ical,.eml,.txt,.md,.html,.htm" className="sr-only" onChange={(e) => setFiles(Array.from(e.target.files ?? []).slice(0, 5))} aria-label="Choose files" />
          {files.length > 0 && <p className="mt-3 text-small text-ink-2">{files.map((f) => f.name).join(", ")}</p>}
          <p className="mt-2 text-meta text-ink-3">Up to 5 files · PDF up to 15 MB, others up to 5 MB</p>
        </div>
      ) : (
        <div className="space-y-2">
          <Select aria-label="What are you pasting?" className="w-auto" value={textKind} onChange={(e) => setTextKind(e.target.value as typeof textKind)}>
            <option value="syllabus">Syllabus or schedule</option>
            <option value="email">Email or announcement</option>
            <option value="gradescope">Gradescope assignments table</option>
          </Select>
          <Textarea
            rows={8}
            value={text}
            onChange={(e) => setText(e.target.value)}
            aria-label="Text to import"
            placeholder={
              textKind === "email"
                ? "From: Instructor <instructor@example.edu>\nDate: Wed, 25 Nov 2026 10:15:00 -0800\nSubject: Assignment 8 extended\n\nAssignment 8 is now due Sunday at 11:59 PM…"
                : textKind === "gradescope"
                  ? "Select the assignments table on your Gradescope course page, copy it, and paste it here."
                  : "Paste the schedule or deadlines section of the syllabus."
            }
          />
          {textKind === "email" && <p className="text-meta text-ink-3">Include the Date: line so “next Friday” resolves to the right day.</p>}
        </div>
      )}
      <div className="grid gap-3 sm:grid-cols-3">
        {mode === "file" && (
          <Field label="File type">
            {(id) => (
              <Select id={id} value={kind} onChange={(e) => setKind(e.target.value as ImportKind)}>
                <option value="auto">Detect automatically</option>
                <option value="syllabus">Syllabus / document</option>
                <option value="ics">Calendar (.ics)</option>
                <option value="email">Email (.eml)</option>
                <option value="gradescope">Saved Gradescope page</option>
              </Select>
            )}
          </Field>
        )}
        <Field label="Course code" hint="Optional — detected if possible">
          {(id) => <Input id={id} value={courseCode} onChange={(e) => setCourseCode(e.target.value)} placeholder="As your school writes it" />}
        </Field>
        <Field label="Written on" hint="For “next Friday”, “in two weeks”">
          {(id) => <Input id={id} type="date" value={refDate} onChange={(e) => setRefDate(e.target.value)} />}
        </Field>
      </div>
      <ErrorText error={err} />
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-meta text-ink-3">
          No file at hand? Try a sample:{" "}
          {SAMPLES.map((s, i) => (
            <span key={s.id}>
              <button type="button" disabled={busy} className="text-accent-text hover:underline disabled:opacity-50" onClick={() => sample(s.id)}>
                {s.label}
              </button>
              {i < SAMPLES.length - 1 ? ", " : ""}
            </span>
          ))}
        </p>
        <Button variant="primary" loading={busy} disabled={mode === "file" ? files.length === 0 : text.trim().length < 5} onClick={() => (mode === "file" ? upload(files) : paste())}>
          Find deadlines
        </Button>
      </div>
    </div>
  );
}
