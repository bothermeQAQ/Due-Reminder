"use client";
/**
 * Term dates, used by setup and Settings. A school's published calendar is offered only when the
 * student names that school. Other U.S. schools get typical dates for their calendar system
 * (semesters, quarters…) to check and adjust; anyone can enter their own, and all of it is optional.
 */
import { DateTime } from "luxon";
import { useState } from "react";
import { api } from "@/lib/api";
import { matchesSchool } from "@/lib/school";
import type { TermDTO, TermPresetDTO, TermTemplateDTO } from "@/lib/types";
import { Button, ErrorText, Field, Input, cn } from "@/components/ui";

const span = (from: string, to: string) => `${DateTime.fromISO(from).toFormat("LLL d")} – ${DateTime.fromISO(to).toFormat("LLL d, yyyy")}`;

/** The named school's published terms that the student hasn't added yet. */
export function presetsFor(presets: TermPresetDTO[] | undefined, school: string | null | undefined, existing: TermDTO[] | undefined): TermPresetDTO[] {
  return (presets ?? []).filter((p) => matchesSchool(p.schools, school) && !(existing ?? []).some((t) => t.name === p.name && t.startDate === p.startDate));
}

/** Typical terms the student hasn't added yet (by name). */
export function templatesFor(templates: TermTemplateDTO[] | undefined, existing: TermDTO[] | undefined): TermTemplateDTO[] {
  return (templates ?? []).filter((t) => !(existing ?? []).some((e) => e.name === t.name));
}

const CAL_NOUN: Record<string, string> = { semester: "semester", quarter: "quarter" };

/**
 * Typical dates for the school's calendar system. These are estimates, so each opens in the form
 * to be checked against the school's own calendar before it's saved.
 */
export function TypicalTerms({ templates, school, timezone, onAdded }: { templates: TermTemplateDTO[]; school: string; timezone: string; onAdded: () => void }) {
  const [open, setOpen] = useState<string | null>(null);
  if (!templates.length) return null;
  const both = new Set(templates.map((t) => t.calendar)).size > 1;
  const picked = templates.find((t) => t.id === open);
  return (
    <div>
      <p className="mb-2 text-small text-ink-2">
        {both
          ? `Typical semester and quarter dates. Pick the one ${school} uses and check the dates against its academic calendar.`
          : `Typical ${CAL_NOUN[templates[0].calendar] ?? ""} dates. Check them against ${school}’s academic calendar before adding.`}
      </p>
      <div className="flex flex-wrap gap-2">
        {templates.map((t) => (
          <Button key={t.id} size="sm" aria-pressed={open === t.id} className={cn(open === t.id && "border-accent")} onClick={() => setOpen(open === t.id ? null : t.id)}>
            {t.name}
            {both && <span className="text-ink-3"> · {CAL_NOUN[t.calendar]}</span>} <span className="text-ink-3">· {span(t.startDate, t.endDate)}</span>
          </Button>
        ))}
      </div>
      {picked && (
        <div className="mt-3">
          <TermForm key={picked.id} timezone={timezone} initial={picked} onAdded={() => { setOpen(null); onAdded(); }} onCancel={() => setOpen(null)} />
        </div>
      )}
    </div>
  );
}

export function SchoolPresets({ presets, onAdded }: { presets: TermPresetDTO[]; onAdded: () => void }) {
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState<string | null>(null);
  if (!presets.length) return null;
  return (
    <div>
      <p className="mb-2 text-small text-ink-2">{presets[0].school} publishes its term dates. Add one with a click:</p>
      <div className="flex flex-wrap gap-2">
        {presets.map((p) => (
          <Button
            key={p.id}
            size="sm"
            loading={busy === p.id}
            disabled={!!busy}
            onClick={async () => {
              setBusy(p.id);
              setErr(null);
              try {
                await api("/api/terms", { method: "POST", json: { presetId: p.id, makeCurrent: true } });
                onAdded();
              } catch (e) {
                setErr(e);
              } finally {
                setBusy(null);
              }
            }}
          >
            {p.name} <span className="text-ink-3">· {span(p.startDate, p.endDate)}</span>
          </Button>
        ))}
      </div>
      <ErrorText error={err} />
    </div>
  );
}

const FIELDS = [
  ["startDate", "Term starts", true],
  ["endDate", "Term ends", true],
  ["week1Start", "Week 1 begins", false],
  ["finalsStart", "Finals start", false],
  ["finalsEnd", "Finals end", false],
] as const;

type TermFields = { name: string; startDate: string; endDate: string; week1Start: string | null; finalsStart: string | null; finalsEnd: string | null };

export function TermForm({ timezone, onAdded, onCancel, initial }: { timezone: string; onAdded: () => void; onCancel?: () => void; initial?: TermFields }) {
  const [form, setForm] = useState({
    name: initial?.name ?? "",
    startDate: initial?.startDate ?? "",
    endDate: initial?.endDate ?? "",
    week1Start: initial?.week1Start ?? "",
    finalsStart: initial?.finalsStart ?? "",
    finalsEnd: initial?.finalsEnd ?? "",
  });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  return (
    <form
      className="grid max-w-lg gap-3 sm:grid-cols-2"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        setErr(null);
        try {
          await api("/api/terms", { method: "POST", json: { ...form, week1Start: form.week1Start || null, finalsStart: form.finalsStart || null, finalsEnd: form.finalsEnd || null, timezone, makeCurrent: true } });
          onAdded();
        } catch (e2) {
          setErr(e2);
        } finally {
          setBusy(false);
        }
      }}
    >
      <Field label="Term name" className="sm:col-span-2">
        {(id) => <Input id={id} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="What your school calls it" />}
      </Field>
      {FIELDS.map(([k, l, required]) => (
        <Field key={k} label={l} hint={required ? undefined : "Optional"}>
          {(id) => <Input id={id} type="date" value={form[k]} onChange={(e) => setForm({ ...form, [k]: e.target.value })} />}
        </Field>
      ))}
      <p className="text-meta text-ink-3 sm:col-span-2">“Week 1 begins” lets a syllabus’s “Week 5” become dates; leave it empty if your syllabi use real dates. The finals window is only for “during finals week”.</p>
      <ErrorText error={err} className="sm:col-span-2" />
      <div className="flex gap-2 sm:col-span-2">
        <Button type="submit" variant="primary" loading={busy} disabled={!form.name.trim() || !form.startDate || !form.endDate}>
          Add term
        </Button>
        {onCancel && (
          <Button variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
        )}
      </div>
    </form>
  );
}
