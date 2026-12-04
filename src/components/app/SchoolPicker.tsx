"use client";
/**
 * Pick your school from the U.S. college list (the federal IPEDS directory). Picking one offers its
 * term dates and finds its Canvas; a school that isn't listed can still be typed in by name.
 */
import { useEffect, useId, useRef, useState } from "react";
import { api } from "@/lib/api";
import { schoolPlace } from "@/lib/school";
import type { SchoolDTO } from "@/lib/types";
import { Button, ErrorText, Input, Label, Spinner, cn } from "@/components/ui";

export type SchoolPick = { schoolId: number } | { school: string | null };

export function SchoolPicker({ school, name, onPick, className }: { school: SchoolDTO | null; name: string | null; onPick: (pick: SchoolPick) => Promise<unknown>; className?: string }) {
  const id = useId();
  const listId = `${id}-list`;
  const [editing, setEditing] = useState(false);
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<{ q: string; schools: SchoolDTO[] } | null>(null);
  const [loading, setLoading] = useState(false);
  const [active, setActive] = useState(0);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const input = useRef<HTMLInputElement>(null);
  const chosen = school?.name ?? name;
  const showSearch = editing || !chosen;
  const typed = q.trim();
  const results = typed.length >= 2 && hits?.q === typed ? hits.schools : null;
  const searching = loading && typed.length >= 2;
  const options: Array<SchoolDTO | "typed"> = [...(results ?? []), ...(typed.length >= 2 ? (["typed"] as const) : [])];

  useEffect(() => {
    if (typed.length < 2) return;
    const ctrl = new AbortController();
    const t = setTimeout(async () => {
      setLoading(true);
      try {
        const r = await api<{ schools: SchoolDTO[] }>(`/api/schools?q=${encodeURIComponent(typed)}`, { signal: ctrl.signal });
        setHits({ q: typed, schools: r.schools });
        setActive(0);
      } catch {
        if (!ctrl.signal.aborted) setHits({ q: typed, schools: [] });
      } finally {
        if (!ctrl.signal.aborted) setLoading(false);
      }
    }, 180);
    return () => {
      clearTimeout(t);
      ctrl.abort();
    };
  }, [typed]);

  const pick = async (o: SchoolDTO | "typed" | null) => {
    setSaving(true);
    setErr(null);
    try {
      await onPick(o === null ? { school: null } : o === "typed" ? { school: typed } : { schoolId: o.id });
      setEditing(false);
      setQ("");
      setHits(null);
    } catch (e) {
      setErr(e);
    } finally {
      setSaving(false);
    }
  };

  if (!showSearch) {
    return (
      <div className={className}>
        <Label>School</Label>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <div className="min-w-0">
            <p className="text-body font-medium text-ink">{chosen}</p>
            {school && <p className="text-small text-ink-3">{schoolPlace(school)}</p>}
          </div>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              setEditing(true);
              setTimeout(() => input.current?.focus(), 0);
            }}
          >
            Change
          </Button>
          <Button size="sm" variant="ghost" loading={saving} onClick={() => pick(null)}>
            Remove
          </Button>
        </div>
        <ErrorText error={err} />
      </div>
    );
  }

  return (
    <div className={cn("relative", className)}>
      <Label htmlFor={id}>School</Label>
      <div className="relative max-w-md">
        <Input
          ref={input}
          id={id}
          role="combobox"
          aria-expanded={options.length > 0}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={options.length ? `${id}-o${active}` : undefined}
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown") {
              e.preventDefault();
              setActive((a) => Math.min(options.length - 1, a + 1));
            } else if (e.key === "ArrowUp") {
              e.preventDefault();
              setActive((a) => Math.max(0, a - 1));
            } else if (e.key === "Enter" && options[active]) {
              e.preventDefault();
              pick(options[active]);
            } else if (e.key === "Escape" && editing) {
              setEditing(false);
              setQ("");
            }
          }}
          placeholder="Search by name, abbreviation like UCSD, or city"
          autoComplete="off"
          spellCheck={false}
          disabled={saving}
        />
        {(searching || saving) && <Spinner className="absolute right-2.5 top-1/2 -translate-y-1/2" />}
      </div>
      {options.length > 0 && (
        <ul id={listId} role="listbox" aria-label="Schools" className="mt-1 max-h-80 max-w-md overflow-auto rounded-control border border-line bg-surface shadow-sm">
          {options.map((o, i) => (
            <li
              key={o === "typed" ? "typed" : o.id}
              id={`${id}-o${i}`}
              role="option"
              aria-selected={i === active}
              onMouseEnter={() => setActive(i)}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => pick(o)}
              className={cn("cursor-pointer border-b border-line px-3 py-2 last:border-0", i === active && "bg-subtle")}
            >
              {o === "typed" ? (
                <span className="text-small text-accent-text">My school isn’t listed. Use “{typed}”.</span>
              ) : (
                <>
                  <span className="block text-body text-ink">{o.name}</span>
                  <span className="block text-meta text-ink-3">{schoolPlace(o)}</span>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
      <p className="mt-1 text-small text-ink-3">
        {results && results.length === 0 && !searching ? "No U.S. college matches that. Try the full name or the city, or use the name as typed." : "Colleges and universities in the United States, from the U.S. Department of Education."}
        {editing && (
          <>
            {" "}
            <button type="button" className="text-accent-text hover:underline" onClick={() => { setEditing(false); setQ(""); }}>
              Cancel
            </button>
          </>
        )}
      </p>
      <ErrorText error={err} />
    </div>
  );
}
