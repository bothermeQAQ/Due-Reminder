import { SOURCE_NAMES } from "@/lib/format";

/** The full evidence for each source is available in the task inspector. */
export function Provenance({ sources }: { sources: string[] }) {
  const names = [...new Set(sources.map(source => SOURCE_NAMES[source] ?? source))];
  if (names.length === 0) return null;
  const label = names[0];
  return (
    <span title={names.join(", ")} className="inline-flex max-w-full items-baseline gap-1 text-ink-3">
      <span className="truncate">{label}</span>
      {names.length > 1 && <span aria-label={`and ${names.length - 1} other sources`}>+{names.length - 1}</span>}
    </span>
  );
}
