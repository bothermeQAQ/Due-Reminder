"use client";
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { POST_PLATFORMS, type FileKind, type ImportKind, type PostPlatform, type TextKind } from "@/lib/import-kinds";
import { api, refreshAll } from "@/lib/api";
import { Button, ErrorText, Field, Input, Segmented, Select, Textarea, cn, useToast } from "@/components/ui";

const SAMPLES = [
  { id: "syllabus.pdf", label: "syllabus PDF" },
  { id: "syllabus-scanned.pdf", label: "scanned syllabus" },
  { id: "canvas-feed.ics", label: "Canvas .ics" },
  { id: "schedule.csv", label: "schedule CSV" },
  { id: "extension.eml", label: "extension email" },
  { id: "gradescope.html", label: "Gradescope page" },
];

const KIND_HELP: Record<FileKind, string> = {
  auto: "Syllabus PDFs (text or scanned), .ics calendars, .eml emails, saved Gradescope pages and CSV/TSV schedules.",
  syllabus: "A syllabus or schedule as PDF, Word-exported PDF, text or Markdown. Scanned PDFs are read with OCR.",
  ics: "A calendar file exported from Canvas or any calendar app.",
  email: "Emails saved as .eml (Gmail: ⋮ → Download message).",
  spreadsheet: "A CSV or TSV export with Title and Due date headers. Course and Time are optional. Use YYYY-MM-DD for numeric dates.",
  gradescope: "Your Gradescope course page saved as HTML (⌘S / Ctrl+S → “Webpage, HTML only”).",
};

/** Upload or paste → extracted items → Review. Nothing becomes a task before the user confirms. */
export function ImportPanel({ defaultKind = "auto", pasteFirst = false, compact, onImported, onBusy }: { defaultKind?: ImportKind; pasteFirst?: boolean; compact?: boolean; onBusy?: (busy: boolean) => void; onImported?: (batchIds: string[]) => void }) {
  const router = useRouter();
  const toast = useToast();
  const [mode, setMode] = useState<"file" | "text">(pasteFirst || defaultKind === "class_post" ? "text" : "file");
  const [kind, setKind] = useState<FileKind>(defaultKind === "class_post" ? "auto" : defaultKind);
  const [textKind, setTextKind] = useState<TextKind>(defaultKind === "auto" || defaultKind === "ics" ? "syllabus" : defaultKind);
  const [platform, setPlatform] = useState<PostPlatform>("Ed Discussion");
  const isPost = mode === "text" && textKind === "class_post";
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

  const upload = async (list: File[], fileKind = kind) => {
    setBusy(true);
    setErr(null);
    try {
      const fd = new FormData();
      list.forEach((f) => fd.append("files", f));
      fd.set("kind", fileKind);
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
      await upload([new File([blob], name, { type: blob.type })], "auto");
    } catch (e) {
      setErr(e);
      setBusy(false);
    }
  };

  const paste = async () => {
    setBusy(true);
    setErr(null);
    try {
      const r = await api<{ batchId: string; warnings: string[] }>("/api/imports/text", { method: "POST", json: { kind: textKind, platform: isPost ? platform : undefined, text, courseCode: courseCode || null, referenceDate: refDate || null } });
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
          <input ref={input} type="file" multiple accept=".pdf,.ics,.ical,.eml,.txt,.md,.html,.htm,.csv,.tsv" className="sr-only" onChange={(e) => setFiles(Array.from(e.target.files ?? []).slice(0, 5))} aria-label="Choose files" />
          {files.length > 0 && <p className="mt-3 text-small text-ink-2">{files.map((f) => f.name).join(", ")}</p>}
          <p className="mt-2 text-meta text-ink-3">Up to 5 files · PDF up to 15 MB, others up to 5 MB</p>
        </div>
      ) : (
        <div className="space-y-2">
          <Select aria-label="What are you pasting?" className="w-auto" value={textKind} onChange={(e) => setTextKind(e.target.value as typeof textKind)}>
            <option value="syllabus">Syllabus or schedule</option>
            <option value="email">Email</option>
            <option value="class_post">Class announcement</option>
            <option value="spreadsheet">Spreadsheet cells</option>
            <option value="gradescope">Gradescope assignments table</option>
          </Select>
          {isPost && <Field label="Posted in">{id => <Select id={id} className="w-auto" value={platform} onChange={e => setPlatform(e.target.value as PostPlatform)}>{POST_PLATFORMS.map(name => <option key={name}>{name}</option>)}</Select>}</Field>}
          {textKind === "spreadsheet" && <p className="text-small text-ink-2">{KIND_HELP.spreadsheet}</p>}
          <Textarea
            rows={8}
            value={text}
            onChange={(e) => setText(e.target.value)}
            aria-label="Text to import"
            placeholder={
              textKind === "class_post" ? "Paste one instructor post, including the assignment name and what changed."
                : textKind === "spreadsheet" ? "Title\tDue date\tCourse\nLab 2\t2027-03-12\tBIO 101"
                : textKind === "email"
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
              <Select id={id} value={kind} onChange={(e) => setKind(e.target.value as FileKind)}>
                <option value="auto">Detect automatically</option>
                <option value="syllabus">Syllabus / document</option>
                <option value="ics">Calendar (.ics)</option>
                <option value="spreadsheet">Spreadsheet (.csv / .tsv)</option>
                <option value="email">Email (.eml)</option>
                <option value="gradescope">Saved Gradescope page</option>
              </Select>
            )}
          </Field>
        )}
        <Field label="Course code" hint="Optional — detected if possible">
          {(id) => <Input id={id} value={courseCode} onChange={(e) => setCourseCode(e.target.value)} placeholder="As your school writes it" />}
        </Field>
        <Field label={isPost ? "Posted on" : "Written on"} hint={isPost ? "Required for the post’s original date" : "For “next Friday”, “in two weeks”"}>
          {(id) => <Input id={id} type="date" required={isPost} value={refDate} onChange={(e) => setRefDate(e.target.value)} />}
        </Field>
      </div>
      <ErrorText error={err} />
      <div className="flex flex-wrap items-center justify-between gap-3">
        {mode === "file" && <p className="text-meta text-ink-3">
          No file at hand? Try a sample:{" "}
          {SAMPLES.map((s, i) => (
            <span key={s.id}>
              <button type="button" disabled={busy} className="text-accent-text hover:underline disabled:opacity-50" onClick={() => sample(s.id)}>
                {s.label}
              </button>
              {i < SAMPLES.length - 1 ? ", " : ""}
            </span>
          ))}
        </p>}
        {mode === "text" && !text && (isPost || textKind === "spreadsheet") && (
          <button type="button" className="text-small text-accent-text hover:underline" onClick={() => {
            if (isPost) {
              setText("Lab 2 is now due tomorrow at 5 PM.");
              setRefDate("2027-03-08");
            } else {
              setText("Title\tDue date\tCourse\nLab 2\t2027-03-08\tBIO 101\nProject proposal\tTBD\tBIO 101");
            }
          }}>Try sample {isPost ? "post" : "cells"}</button>
        )}
        <Button variant="primary" loading={busy} disabled={mode === "file" ? files.length === 0 : text.trim().length < 5 || (isPost && !refDate)} onClick={() => (mode === "file" ? upload(files) : paste())}>
          Find deadlines
        </Button>
      </div>
    </div>
  );
}
