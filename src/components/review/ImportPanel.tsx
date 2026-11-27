"use client";
import { useRouter } from "next/navigation";
import { Download, Upload } from "lucide-react";
import { useRef, useState } from "react";
import { api, refreshAll } from "@/lib/api";
import { Button, Card, ErrorText, Input, Label, Select, Tabs, Textarea, useToast } from "@/components/ui";

const SAMPLES = [
  { id: "syllabus.pdf", label: "Syllabus (text PDF)" },
  { id: "syllabus-scanned.pdf", label: "Syllabus (scanned PDF)" },
  { id: "canvas-feed.ics", label: "Canvas feed (.ics)" },
  { id: "extension.eml", label: "Extension email (.eml)" },
  { id: "gradescope.html", label: "Gradescope page (.html)" },
];

export function ImportPanel({ defaultKind = "auto" }: { defaultKind?: string }) {
  const router = useRouter();
  const toast = useToast();
  const [mode, setMode] = useState<"file" | "text">("file");
  const [kind, setKind] = useState(defaultKind);
  const [textKind, setTextKind] = useState<"email" | "syllabus" | "gradescope">("email");
  const [text, setText] = useState("");
  const [courseCode, setCourseCode] = useState("");
  const [refDate, setRefDate] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const input = useRef<HTMLInputElement>(null);

  const go = (batchIds: string[], warnings: string[]) => {
    refreshAll();
    if (warnings.length) toast("info", warnings[0]);
    if (batchIds.length === 1) router.push(`/review/${batchIds[0]}`);
    else toast("ok", `${batchIds.length} imports ready for review`);
  };

  const uploadFiles = async (list: File[]) => {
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
      go(r.results.map((x) => x.batchId), r.results.flatMap((x) => x.warnings));
    } catch (e) {
      setErr(e);
    } finally {
      setBusy(false);
    }
  };

  const trySample = async (id: string) => {
    setBusy(true);
    setErr(null);
    try {
      const res = await fetch(`/api/samples/${id}`);
      const blob = await res.blob();
      const name = /filename="([^"]+)"/.exec(res.headers.get("content-disposition") ?? "")?.[1] ?? id;
      await uploadFiles([new File([blob], name, { type: blob.type })]);
    } catch (e) {
      setErr(e);
      setBusy(false);
    }
  };

  const submitText = async () => {
    setBusy(true);
    setErr(null);
    try {
      const r = await api<{ batchId: string; warnings: string[] }>("/api/imports/text", { method: "POST", json: { kind: textKind, text, courseCode: courseCode || null, referenceDate: refDate || null } });
      setText("");
      go([r.batchId], r.warnings);
    } catch (e) {
      setErr(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card title="Import" subtitle="Everything you import is shown for review before it becomes a task." actions={<Tabs value={mode} onChange={setMode} options={[{ value: "file", label: "Upload files" }, { value: "text", label: "Paste text" }]} />}>
      <div className="space-y-3">
        {mode === "file" ? (
          <>
            <div
              className="rounded-xl border-2 border-dashed border-slate-300 bg-slate-50/60 p-6 text-center transition-colors hover:border-brand-400 hover:bg-brand-50/40"
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault();
                setFiles(Array.from(e.dataTransfer.files).slice(0, 5));
              }}
            >
              <span className="mx-auto grid h-11 w-11 place-items-center rounded-full bg-white text-brand-600 shadow-card ring-1 ring-slate-200">
                <Upload className="h-5 w-5" />
              </span>
              <p className="mt-3 text-[14px] font-medium text-slate-800">Drop files here</p>
              <p className="mt-0.5 text-[13px] text-slate-500">Syllabus PDFs (text or scanned) · .ics calendars · .eml emails · saved Gradescope pages</p>
              <input ref={input} type="file" multiple accept=".pdf,.ics,.ical,.eml,.txt,.md,.html,.htm" className="mt-2 text-sm" onChange={(e) => setFiles(Array.from(e.target.files ?? []).slice(0, 5))} aria-label="Choose files" />
              <p className="mt-1 text-xs text-slate-500">Up to 5 files · PDF ≤ 15 MB, others ≤ 5 MB</p>
            </div>
            {files.length > 0 && <p className="text-sm text-slate-700">Selected: {files.map((f) => f.name).join(", ")}</p>}
          </>
        ) : (
          <>
            <div className="flex flex-wrap gap-2">
              <Select value={textKind} onChange={(e) => setTextKind(e.target.value as typeof textKind)} className="w-auto" aria-label="Text type">
                <option value="email">Email / announcement</option>
                <option value="syllabus">Syllabus / schedule text</option>
                <option value="gradescope">Gradescope assignments table</option>
              </Select>
            </div>
            <Textarea
              value={text}
              onChange={(e) => setText(e.target.value)}
              rows={8}
              placeholder={textKind === "email" ? "From: Prof <prof@ucsd.edu>\nDate: Wed, 25 Nov 2026 10:15:00 -0800\nSubject: Assignment 08 extended\n\nAssignment 08 has been extended from Friday to Sunday…" : textKind === "gradescope" ? "Paste the table copied from your Gradescope course page" : "Paste syllabus or schedule text"}
            />
          </>
        )}
        <div className="grid gap-3 sm:grid-cols-3">
          {mode === "file" && (
            <div>
              <Label htmlFor="imp-kind">File type</Label>
              <Select id="imp-kind" value={kind} onChange={(e) => setKind(e.target.value)}>
                <option value="auto">Detect automatically</option>
                <option value="syllabus">Syllabus / document</option>
                <option value="ics">Calendar (.ics)</option>
                <option value="email">Email (.eml)</option>
                <option value="gradescope">Saved Gradescope page</option>
              </Select>
            </div>
          )}
          <div>
            <Label htmlFor="imp-course" hint="(optional)">
              Course code
            </Label>
            <Input id="imp-course" value={courseCode} onChange={(e) => setCourseCode(e.target.value)} placeholder="Auto-detected, e.g. DSC 190" />
          </div>
          <div>
            <Label htmlFor="imp-ref" hint="(for “next Friday”)">
              Reference date
            </Label>
            <Input id="imp-ref" type="date" value={refDate} onChange={(e) => setRefDate(e.target.value)} />
          </div>
        </div>
        <ErrorText error={err} />
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-1.5 text-xs text-slate-500">
            <span>Try a sample:</span>
            {SAMPLES.map((s) => (
              <span key={s.id} className="inline-flex items-center">
                <button type="button" className="rounded-full bg-white px-2.5 py-1 text-[12px] font-medium text-slate-700 ring-1 ring-inset ring-slate-300 hover:bg-slate-50 disabled:opacity-50" disabled={busy} onClick={() => trySample(s.id)}>
                  {s.label}
                </button>
                <a href={`/api/samples/${s.id}`} className="ml-0.5 p-1 text-slate-400 hover:text-slate-700" title="Download sample" aria-label={`Download ${s.label}`}>
                  <Download className="h-3.5 w-3.5" />
                </a>
              </span>
            ))}
          </div>
          <Button variant="primary" loading={busy} disabled={mode === "file" ? files.length === 0 : text.trim().length < 5} onClick={() => (mode === "file" ? uploadFiles(files) : submitText())}>
            Extract deadlines
          </Button>
        </div>
      </div>
    </Card>
  );
}
