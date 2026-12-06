/** What an import did. The iPhone and iPad app says the same (ImportResult.text). */
export interface ImportCounts {
  found: number;
  added: number;
  updated?: number;
  toReview: number;
}

/** `asSource`: a link was kept as a source, so it was added even with nothing new in it. */
export function importResultText(r: ImportCounts, asSource = false, warning?: string): string {
  const kept = asSource ? "Added. " : "";
  const parts = [r.added && `Added ${r.added} task${r.added === 1 ? "" : "s"}`, r.updated && `${r.updated} updated`, r.toReview && `${r.toReview} to review`].filter(Boolean);
  const text = !r.found ? `${kept}No deadlines found.` : parts.length ? parts.join(" · ") : `${kept}Nothing new.`;
  return warning ? `${text.endsWith(".") ? text : `${text}.`} ${warning}` : text;
}
