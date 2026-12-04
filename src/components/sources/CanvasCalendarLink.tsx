"use client";
/**
 * Step one of connecting Canvas: a direct link to the student's Canvas Calendar, where the private
 * Calendar Feed link is. The Canvas address is found from the school (Instructure's public school
 * directory) or typed in, and remembered. Opens in a new tab; signing in stays with the school.
 */
import { useState } from "react";
import { api, useApi } from "@/lib/api";
import type { CanvasSchoolDTO, SettingsDTO } from "@/lib/types";
import { Button, ErrorText, Input, Spinner, buttonClass, cn } from "@/components/ui";

const calendarUrl = (host: string) => `https://${host}/calendar`;

export function CanvasCalendarLink({ className }: { className?: string }) {
  const { data: s, mutate } = useApi<SettingsDTO>("/api/settings");
  const [choosing, setChoosing] = useState(false);
  const [searched, setSearched] = useState<CanvasSchoolDTO[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [q, setQ] = useState("");
  const [manual, setManual] = useState("");
  const [err, setErr] = useState<unknown>(null);
  const domain = s?.canvasDomain ?? null;
  const show = !domain || choosing;
  // With a school saved, its Canvas is looked up straight away; a typed search replaces that.
  const auto = useApi<{ results: CanvasSchoolDTO[] }>(show && s?.schoolId && !searched ? "/api/integrations/canvas/find?q=" : null, { revalidateOnFocus: false });
  const found = searched ?? auto.data?.results ?? null;
  const finding = searching || auto.isLoading;
  const lookupFailed = "Couldn’t look up Canvas schools right now. Type your Canvas address instead.";

  const find = async (term: string) => {
    setSearching(true);
    setErr(null);
    try {
      setSearched((await api<{ results: CanvasSchoolDTO[] }>(`/api/integrations/canvas/find?q=${encodeURIComponent(term.trim())}`)).results);
    } catch {
      setErr(lookupFailed);
    } finally {
      setSearching(false);
    }
  };

  const save = async (host: string) => {
    setErr(null);
    try {
      await api("/api/settings", { method: "PATCH", json: { canvasDomain: host } });
      await mutate();
      setChoosing(false);
      setManual("");
      return true;
    } catch (e) {
      setErr(e);
      return false;
    }
  };

  if (!s) return null;
  if (!show) {
    return (
      <div className={className}>
        <a href={calendarUrl(domain!)} target="_blank" rel="noopener noreferrer" className={buttonClass("primary", "md")}>
          Open your Canvas calendar ↗
        </a>
        <p className="mt-1.5 text-small text-ink-3">
          {domain} · Opens in a new tab; sign in the way you usually do.{" "}
          <button type="button" className="text-accent-text hover:underline" onClick={() => { setChoosing(true); setSearched(null); }}>
            Use a different address
          </button>
        </p>
      </div>
    );
  }

  return (
    <div className={cn("space-y-2", className)}>
      {finding && (
        <p className="flex items-center gap-2 text-small text-ink-2">
          <Spinner /> Looking up your school’s Canvas…
        </p>
      )}
      {found && found.length > 0 && (
        <ul className="divide-y divide-line rounded-control border border-line" aria-label="Canvas schools">
          {found.map((r) => (
            <li key={r.domain}>
              {/* A real link, so the new tab isn't blocked; the address is saved alongside. */}
              <a href={calendarUrl(r.domain)} target="_blank" rel="noopener noreferrer" onClick={() => void save(r.domain)} className="flex items-center justify-between gap-3 px-3 py-2 hover:bg-subtle">
                <span className="min-w-0">
                  <span className="block truncate text-body text-ink">{r.name}</span>
                  <span className="block truncate text-meta text-ink-3">{r.domain}</span>
                </span>
                <span className="shrink-0 text-small text-accent-text">Open calendar ↗</span>
              </a>
            </li>
          ))}
        </ul>
      )}
      {found && found.length === 0 && !finding && <p className="text-small text-ink-2">No Canvas found for that name. Search another name or type your Canvas address.</p>}
      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (q.trim()) find(q);
        }}
      >
        <Input aria-label="Search for your school’s Canvas" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search for your school" autoComplete="off" className="max-w-xs" />
        <Button type="submit" size="sm" disabled={!q.trim() || finding}>
          Search
        </Button>
      </form>
      <form
        className="flex gap-2"
        onSubmit={async (e) => {
          e.preventDefault();
          const host = manual.trim();
          if (!host) return;
          // Open the tab first (still inside the click), then save the address.
          const tab = window.open("about:blank", "_blank");
          if (tab) tab.opener = null;
          if (await save(host)) {
            const saved = (await api<SettingsDTO>("/api/settings")).canvasDomain;
            if (tab && saved) tab.location.href = calendarUrl(saved);
          } else tab?.close();
        }}
      >
        <Input aria-label="Canvas address" value={manual} onChange={(e) => setManual(e.target.value)} placeholder="Or your Canvas address, like canvas.school.edu" autoComplete="off" spellCheck={false} className="max-w-xs" />
        <Button type="submit" size="sm" disabled={!manual.trim()}>
          Open
        </Button>
      </form>
      {choosing && (
        <button type="button" className="text-small text-ink-3 hover:text-ink" onClick={() => setChoosing(false)}>
          Cancel
        </button>
      )}
      <ErrorText error={err ?? (auto.error ? lookupFailed : null)} />
    </div>
  );
}
