/**
 * Deadline extraction benchmark. Replays stored snapshots of real course sources (bench/cases) through
 * the rule-based extractor of a checkout and scores the result against hand-labeled ground truth.
 *
 *   npm run bench                                          this checkout
 *   npm run bench -- --root <checkout> --label baseline    another checkout (a worktree of an older commit)
 *   npm run bench -- --case ucsd-dsc190-fa26 --verbose     one case, item by item
 *   npm run bench -- --report baseline,current             markdown comparison of saved results
 *   npm run bench -- --semantic --label <name>             also read each case with the configured AI provider
 *
 * Offline and deterministic by default: no network, no AI provider. Scoring always uses this
 * checkout's code, so two checkouts are compared on the same terms. Results go to
 * bench/results/<label>.json.
 *
 * The one semantic row without --semantic is SIMULATED: a hand-written contract output
 * (semantic-fixture.json) run through validation, materialization and the merge. It measures the code
 * downstream of a provider, never model accuracy.
 *
 * --semantic is MEASURED: each snapshot is sent to the provider configured in the environment
 * (SEMANTIC_*), through the production path, and the rule-based and semantic results are merged as a
 * sync merges them. It sends course material to that provider and costs money: run it only when the
 * owner decides to. The test mock is never measured.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { DateTime } from "luxon";
import { extractNumber, normalizeTitle, tokenContainment, tokenSimilarity } from "../src/server/core/normalize";
import type { Candidate, TermInfo } from "../src/server/core/types";

const HERE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CASES = path.join(HERE, "bench", "cases");
const RESULTS = path.join(HERE, "bench", "results");
/** The default auto-import threshold (user_settings.auto_import_threshold). */
const TRUST_THRESHOLD = 0.8;

// ── input ────────────────────────────────────────────────────────────────────────────────────────

interface TruthItem {
  title: string;
  aliases?: string[];
  /** Local due date (yyyy-mm-dd); null when the source leaves it open. For a window, its last day. */
  date: string | null;
  /** Local due or start time (HH:mm); null when the source gives none. */
  time?: string | null;
  end?: string;
  /** First day of a window whose last day is `date`. */
  start?: string;
  /** A window when no single date is given. */
  window?: { start: string; end: string };
  requirement?: "required" | "optional" | "conditional";
  basis?: string;
  note?: string;
}
interface Truth {
  id: string;
  split: "dev" | "heldout";
  institution: string;
  course: string;
  discipline: string;
  sourceType: "web" | "github" | "pdf";
  difficulty: "easy" | "medium" | "hard";
  term: TermInfo;
  reference: string;
  items: TruthItem[];
  ignore: Array<{ pattern: string; date?: string; why?: string }>;
}
interface Snapshot {
  kind: "web" | "github" | "pdf";
  repoName: string | null;
  docs: Array<{ url: string; viewUrl: string; path: string | null; title: string | null; lastModified: string | null; contentHash: string; blocks: Array<{ text: string; kind: string }> }>;
}

function args() {
  const a = process.argv.slice(2);
  const get = (k: string) => {
    const i = a.indexOf(k);
    return i >= 0 ? a[i + 1] : undefined;
  };
  const maxCost = get("--max-cost");
  return { root: path.resolve(get("--root") ?? HERE), label: get("--label") ?? "current", only: get("--case")?.split(","), verbose: a.includes("--verbose"), report: get("--report"), save: !a.includes("--no-save"), semantic: a.includes("--semantic"), maxCostUsd: maxCost ? Number(maxCost) : null, dump: get("--dump"), replay: get("--replay") };
}

// ── scoring ──────────────────────────────────────────────────────────────────────────────────────

type DateOutcome = "correct" | "wrong" | "missing" | "invented" | "unresolved";
type TimeOutcome = "correct" | "wrong" | "missing" | "invented" | "none";

/** Parenthesised dates and times in a title ("(Oct 2)", "(due 8am on Wed 11/4)") are not its identity. */
const stripDates = (s: string) => s.replace(/\([^)]*(\d{1,2}\/\d{1,2}|\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+\d|\d\s*(am|pm)\b)[^)]*\)/gi, " ");
const digits = (s: string) => (s.match(/\d+/g) ?? []).map(Number).join(",");

function view(c: Candidate, tz: string) {
  const at = (iso?: string | null) => (iso ? DateTime.fromISO(iso, { zone: tz }) : null);
  return { due: at(c.dueAt), start: at(c.startAt), end: at(c.endAt) };
}
const open = (c: Candidate) => c.dateStatus === "tbd" || c.dateStatus === "week_only";
const claimsDate = (c: Candidate) => !!c.dueAt && !open(c);
const statedTime = (c: Candidate) => !!(c.dueAt ?? c.startAt) && !c.allDay && c.dateStatus !== "time_assumed" && !open(c);
/**
 * Would be added without the student looking (routeCandidates at the default threshold): anything but
 * conditional work, structured, or sure enough with a day or a week. A reading's item counts like any other.
 */
const trusted = (c: Candidate) => c.requirement !== "optional" && c.requirement !== "conditional" && (c.extractor === "structured" || (c.confidence >= TRUST_THRESHOLD && c.dateStatus !== "tbd"));

function candDay(c: Candidate, t: TruthItem | null, tz: string): string | null {
  if (open(c)) return null;
  const v = view(c, tz);
  const d = t?.start ? (v.due ?? v.end) : (v.due ?? v.start);
  return d?.toISODate() ?? null;
}

/** Same first day, and the same last day give or take a weekend: "Week 10" as Monday–Friday or Monday–Sunday. */
function windowMatches(c: Candidate, w: { start: string; end: string }, tz: string): boolean {
  const v = view(c, tz);
  if (!v.start || !v.end) return false;
  const end = v.end.hour === 0 && v.end.minute === 0 ? v.end.minus({ minutes: 1 }) : v.end;
  const late = end.startOf("day").diff(DateTime.fromISO(w.end, { zone: tz }), "days").days;
  return v.start.toISODate() === w.start && late >= 0 && late <= 2;
}

function sameDay(t: TruthItem, c: Candidate, tz: string): boolean {
  if (t.window) return windowMatches(c, t.window, tz);
  return !!t.date && candDay(c, t, tz) === t.date;
}

/** Within `days` of the item's date, or starting inside its window. */
function near(t: TruthItem, c: Candidate, tz: string, days: number): boolean {
  if (sameDay(t, c, tz)) return true;
  const d = candDay(c, t, tz) ?? view(c, tz).start?.toISODate() ?? null;
  if (!d) return false;
  const at = DateTime.fromISO(d, { zone: tz });
  if (t.window) return at >= DateTime.fromISO(t.window.start, { zone: tz }) && at <= DateTime.fromISO(t.window.end, { zone: tz });
  return !!t.date && Math.abs(at.diff(DateTime.fromISO(t.date, { zone: tz }), "days").days) <= days;
}

/** How well a candidate's title names a truth item; 0 when it is a different item. */
function titleScore(t: TruthItem, c: Candidate, tz: string): number {
  let best = 0;
  const nc = normalizeTitle(stripDates(c.title));
  const numC = extractNumber(stripDates(c.title));
  for (const form of [t.title, ...(t.aliases ?? [])]) {
    const nf = normalizeTitle(stripDates(form));
    if (!nf || !nc) continue;
    if (nf === nc) {
      best = Math.max(best, 10);
      continue;
    }
    const numF = extractNumber(stripDates(form));
    if (numF && numC && numF !== numC) continue;
    // Codes without an item word ("P1P2", "P2P1") are told apart by their digits.
    if (!numF && !numC && digits(nf) && digits(nc) && digits(nf) !== digits(nc)) continue;
    const cont = tokenContainment(nf, nc);
    const sim = tokenSimilarity(nf, nc);
    if (!numF !== !numC) {
      // One side numbered, the other not ("Midterm" vs "Midterm 1"): the same item only when its date
      // is within a few days, so an item found on the wrong day counts as found with a wrong date.
      if (cont >= 0.99 && near(t, c, tz, 3)) best = Math.max(best, 3);
      continue;
    }
    if (cont >= 0.99) best = Math.max(best, 5 + sim);
    else if (sim >= 0.5) best = Math.max(best, 2 + sim);
  }
  return best;
}

interface ItemResult {
  title: string;
  date: string | null;
  time: string | null;
  requirement: string;
  found: boolean;
  dateOutcome: DateOutcome | null;
  timeOutcome: TimeOutcome | null;
  requirementMarked: boolean | null;
  confidentError: boolean;
  candidate: CandidateSummary | null;
}
interface CandidateSummary {
  title: string;
  due: string | null;
  status: string;
  confidence: number;
  extractor: string | null;
  requirement: string | null;
  warnings: string[];
}
interface Counts {
  truth: number;
  required: number;
  found: number;
  requiredFound: number;
  produced: number;
  ignored: number;
  falsePositives: number;
  dated: number;
  dateCorrect: number;
  dateWrong: number;
  dateMissing: number;
  openDates: number;
  openHandled: number;
  inventedDates: number;
  timed: number;
  timeCorrect: number;
  timeWrong: number;
  timeMissing: number;
  untimed: number;
  inventedTimes: number;
  nonRequired: number;
  nonRequiredMarked: number;
  confidentErrors: number;
  confidentPhantoms: number;
  /** Produced items the app adds without Review. Missing in results saved before 1.2. */
  trusted?: number;
}
interface CaseResult {
  id: string;
  split: string;
  sourceType: string;
  difficulty: string;
  institution: string;
  course: string;
  counts: Counts;
  items: ItemResult[];
  unmatched: Array<CandidateSummary & { ignored: boolean; trusted: boolean }>;
}

const summary = (c: Candidate, tz: string): CandidateSummary => {
  const v = view(c, tz);
  const when = v.due ?? v.start;
  return {
    title: c.title,
    due: when ? when.toFormat(c.allDay || c.dateStatus === "time_assumed" ? "yyyy-MM-dd" : "yyyy-MM-dd HH:mm") + (v.end && !v.due ? ` → ${v.end.toFormat("yyyy-MM-dd")}` : "") : null,
    status: c.dateStatus,
    confidence: c.confidence,
    extractor: c.extractor ?? null,
    requirement: c.requirement ?? null,
    warnings: c.warnings ?? [],
  };
};

export function score(truth: Truth, candidates: Candidate[]): CaseResult {
  const tz = truth.term.timezone;
  const pairs: Array<{ t: number; c: number; s: number }> = [];
  truth.items.forEach((t, ti) =>
    candidates.forEach((c, ci) => {
      const s = titleScore(t, c, tz);
      if (s > 0) pairs.push({ t: ti, c: ci, s: s + (sameDay(t, c, tz) ? 1 : 0) });
    }),
  );
  pairs.sort((a, b) => b.s - a.s || a.t - b.t || a.c - b.c);
  const byTruth = new Map<number, number>();
  const used = new Set<number>();
  for (const p of pairs) {
    if (byTruth.has(p.t) || used.has(p.c)) continue;
    byTruth.set(p.t, p.c);
    used.add(p.c);
  }

  const k: Counts = { truth: 0, required: 0, found: 0, requiredFound: 0, produced: candidates.length, ignored: 0, falsePositives: 0, dated: 0, dateCorrect: 0, dateWrong: 0, dateMissing: 0, openDates: 0, openHandled: 0, inventedDates: 0, timed: 0, timeCorrect: 0, timeWrong: 0, timeMissing: 0, untimed: 0, inventedTimes: 0, nonRequired: 0, nonRequiredMarked: 0, confidentErrors: 0, confidentPhantoms: 0, trusted: candidates.filter(trusted).length };
  const items: ItemResult[] = truth.items.map((t, ti) => {
    const requirement = t.requirement ?? "required";
    const ci = byTruth.get(ti);
    const c = ci === undefined ? null : candidates[ci];
    k.truth++;
    if (requirement === "required") k.required++;
    else k.nonRequired++;
    if (t.date) k.dated++;
    else k.openDates++;
    if (t.date && t.time) k.timed++;
    if (t.date && !t.time) k.untimed++;
    if (!c) return { title: t.title, date: t.date, time: t.time ?? null, requirement, found: false, dateOutcome: null, timeOutcome: null, requirementMarked: null, confidentError: false, candidate: null };

    k.found++;
    if (requirement === "required") k.requiredFound++;
    let dateOutcome: DateOutcome;
    if (t.date) {
      const d = candDay(c, t, tz);
      dateOutcome = !d ? "missing" : d === t.date ? "correct" : "wrong";
      if (dateOutcome === "correct") k.dateCorrect++;
      else if (dateOutcome === "wrong") k.dateWrong++;
      else k.dateMissing++;
    } else if (t.window && windowMatches(c, t.window, tz)) {
      dateOutcome = "correct";
      k.openHandled++;
    } else if (claimsDate(c)) {
      dateOutcome = "invented";
      k.inventedDates++;
    } else {
      dateOutcome = "unresolved";
      k.openHandled++;
    }

    let timeOutcome: TimeOutcome | null = null;
    if (t.date && dateOutcome === "correct") {
      const v = view(c, tz);
      const at = (t.start ? (v.due ?? v.end) : (v.due ?? v.start))!;
      if (t.time) {
        timeOutcome = !statedTime(c) ? "missing" : at.toFormat("HH:mm") === t.time ? "correct" : "wrong";
        if (timeOutcome === "correct") k.timeCorrect++;
        else if (timeOutcome === "wrong") k.timeWrong++;
        else k.timeMissing++;
      } else {
        timeOutcome = statedTime(c) ? "invented" : "none";
        if (timeOutcome === "invented") k.inventedTimes++;
      }
    }

    let requirementMarked: boolean | null = null;
    if (requirement !== "required") {
      requirementMarked = !!c.requirement && c.requirement !== "required";
      if (requirementMarked) k.nonRequiredMarked++;
    }
    // Required work added under an "Optional" label is wrong too: the student sees it as optional.
    const bad = dateOutcome === "wrong" || dateOutcome === "invented" || timeOutcome === "wrong" || timeOutcome === "invented" || (requirement !== "required" && !requirementMarked) || (requirement === "required" && c.requirement === "optional");
    const confidentError = bad && trusted(c);
    if (confidentError) k.confidentErrors++;
    return { title: t.title, date: t.date, time: t.time ?? null, requirement, found: true, dateOutcome, timeOutcome, requirementMarked, confidentError, candidate: summary(c, tz) };
  });

  const unmatched = candidates
    .map((c, ci) => ({ c, ci }))
    .filter(({ ci }) => !used.has(ci))
    .map(({ c }) => {
      const day = candDay(c, null, tz);
      const ignored = truth.ignore.some((g) => {
        const re = new RegExp(g.pattern, "i");
        return (re.test(c.title.trim()) || re.test(normalizeTitle(c.title))) && (!g.date || g.date === day);
      });
      if (ignored) k.ignored++;
      else {
        k.falsePositives++;
        if (trusted(c)) k.confidentPhantoms++;
      }
      return { ...summary(c, tz), ignored, trusted: trusted(c) };
    });
  return { id: truth.id, split: truth.split, sourceType: truth.sourceType, difficulty: truth.difficulty, institution: truth.institution, course: truth.course, counts: k, items, unmatched };
}

// ── extraction ───────────────────────────────────────────────────────────────────────────────────

async function load<T>(root: string, rel: string): Promise<T> {
  return (await import(pathToFileURL(path.join(root, rel)).href)) as T;
}

interface Extractors {
  extractFromDocuments: (docs: unknown[], opts: unknown, hint?: unknown) => { candidates: Candidate[]; detected?: { courseCode: string | null } };
  extractSyllabus: (blocks: unknown[], opts: unknown) => { candidates: Candidate[] };
}

async function extractors(root: string): Promise<Extractors> {
  const web = await load<Pick<Extractors, "extractFromDocuments">>(root, "src/server/adapters/web.ts");
  const syl = await load<Pick<Extractors, "extractSyllabus">>(root, "src/server/adapters/syllabus.ts");
  return { extractFromDocuments: web.extractFromDocuments, extractSyllabus: syl.extractSyllabus };
}

function runRules(x: Extractors, truth: Truth, snap: Snapshot): { candidates: Candidate[]; courseCode: string | null } {
  const tz = truth.term.timezone;
  const reference = DateTime.fromISO(truth.reference, { zone: tz }).set({ hour: 12 });
  if (snap.kind === "pdf") {
    const d = snap.docs[0];
    return { candidates: x.extractSyllabus(d.blocks, { reference, timezone: tz, term: truth.term, sourceType: "syllabus_pdf", fileLabel: d.title ?? "syllabus.pdf" }).candidates, courseCode: null };
  }
  const r = x.extractFromDocuments(snap.docs, { timezone: tz, term: truth.term, course: null, sourceType: snap.kind, now: reference.toJSDate() }, { repoName: snap.repoName ?? undefined });
  return { candidates: r.candidates, courseCode: r.detected?.courseCode ?? null };
}

/** Rules plus a SIMULATED provider output, through this checkout's validation, materialization and merge. */
async function runSimulated(root: string, rules: Candidate[], truth: Truth, snap: Snapshot, fixture: unknown): Promise<Candidate[]> {
  const { validateExtraction } = await load<{ validateExtraction: (raw: unknown, docs: unknown[], ctx: unknown) => { obligations: unknown[] } }>(root, "src/server/intelligence/validate.ts");
  const { materialize } = await load<{ materialize: (items: unknown[], ctx: unknown) => Candidate[] }>(root, "src/server/intelligence/materialize.ts");
  const { reconcileSemantic } = await load<{ reconcileSemantic: (rules: Candidate[], semantic: Candidate[]) => { candidates: Candidate[] } }>(root, "src/server/intelligence/merge.ts");
  const { toSourceDocuments } = await load<{ toSourceDocuments: (docs: unknown[]) => unknown[] }>(root, "src/server/intelligence/service.ts");
  const tz = truth.term.timezone;
  // The documents exactly as a sync hands them to the semantic path.
  const docs = toSourceDocuments(snap.docs);
  const v = validateExtraction(fixture, docs, { timezone: tz, term: truth.term, reference: DateTime.fromISO(truth.reference, { zone: tz }) });
  const semantic = materialize(v.obligations, { timezone: tz, term: truth.term, sourceType: snap.kind === "pdf" ? "syllabus_pdf" : snap.kind, externalIdPrefix: "bench", documents: docs });
  return reconcileSemantic(rules, semantic).candidates;
}

interface LiveRun {
  status: "succeeded" | "failed" | "skipped";
  error: string | null;
  model: string | null;
  chunks: number;
  /** As the provider reported it; null when it didn't. Cost only when prices are configured. */
  usage: { requests: number; retries: number; inputTokens: number | null; outputTokens: number | null; reasoningTokens?: number | null; cachedInputTokens?: number | null; costUsd: number | null };
  ms: number;
  /** A recorded reading run again through current code (--replay): no request was made. */
  replayed?: boolean;
  /** What validation received, dropped and why. */
  validation?: { received: number; kept: number; dropped: number; issues: Array<{ code: string; message: string }> };
}

interface Intelligence {
  semanticConfig: () => { provider: string | null; model: string | null };
  semanticStatus: (config: unknown) => { available: boolean; reason: string | null };
  semanticProvider: (config: unknown) => unknown;
}

/** The provider configured in the environment, or why there is none. Never the test mock. */
async function liveProvider(): Promise<{ provider: unknown; config: ReturnType<Intelligence["semanticConfig"]> } | { reason: string }> {
  const intel = await load<Intelligence>(HERE, "src/server/intelligence/index.ts");
  const config = intel.semanticConfig();
  if (config.provider === "mock") return { reason: "the test mock is never measured" };
  const status = intel.semanticStatus(config);
  if (!status.available) return { reason: `no provider is configured (${status.reason})` };
  return { provider: intel.semanticProvider(config), config };
}

/** Rules plus a reading by the configured provider, through the production path. MEASURED. */
async function runLive(live: { provider: unknown; config: unknown }, rules: Candidate[], courseCode: string | null, truth: Truth, snap: Snapshot, dump?: string): Promise<{ candidates: Candidate[]; alone: Candidate[]; run: LiveRun }> {
  const { runSemanticExtraction } = await load<{ runSemanticExtraction: (input: unknown) => Promise<{ status: LiveRun["status"]; error: string | null; model: string | null; chunks: number; usage: LiveRun["usage"]; extraction: { obligations: unknown[]; meetings: unknown[]; policies: unknown[]; issues: Array<{ code: string; message: string }>; dropped: number; received: number } | null; raw?: unknown; timings: { totalMs: number } }> }>(HERE, "src/server/intelligence/orchestrate.ts");
  const { materialize } = await load<{ materialize: (items: unknown[], ctx: unknown) => Candidate[] }>(HERE, "src/server/intelligence/materialize.ts");
  const { reconcileSemantic } = await load<{ reconcileSemantic: (rules: Candidate[], semantic: Candidate[]) => { candidates: Candidate[] } }>(HERE, "src/server/intelligence/merge.ts");
  const { toSourceDocuments } = await load<{ toSourceDocuments: (docs: unknown[]) => unknown[] }>(HERE, "src/server/intelligence/service.ts");
  const tz = truth.term.timezone;
  const documents = toSourceDocuments(snap.docs);
  const out = await runSemanticExtraction({ runId: `bench-${truth.id}`, documents, context: { timezone: tz, term: truth.term, courseCode, reference: truth.reference }, provider: live.provider, config: live.config });
  const u = out.usage;
  const run: LiveRun = { status: out.status, error: out.error, model: out.model, chunks: out.chunks, usage: { requests: u.requests, retries: u.retries, inputTokens: u.inputTokens, outputTokens: u.outputTokens, reasoningTokens: u.reasoningTokens ?? null, cachedInputTokens: u.cachedInputTokens ?? null, costUsd: u.costUsd }, ms: out.timings.totalMs };
  const x = out.extraction;
  if (x) run.validation = { received: x.received, kept: x.obligations.length, dropped: x.dropped, issues: x.issues.map((i) => ({ code: i.code, message: i.message })) };
  // As in production, a reading that failed adds nothing: the rule-based result stands alone.
  if (out.status !== "succeeded" || !x) return { candidates: rules, alone: [], run };
  const semantic = materialize(x.obligations, { timezone: tz, term: truth.term, sourceType: snap.kind === "pdf" ? "syllabus_pdf" : snap.kind, externalIdPrefix: "bench", documents });
  if (dump) {
    mkdirSync(dump, { recursive: true });
    writeFileSync(path.join(dump, `${truth.id}.json`), JSON.stringify({ run, raw: out.raw, extraction: x, materialized: semantic }, null, 1));
  }
  return { candidates: reconcileSemantic(rules, semantic).candidates, alone: semantic, run };
}

/**
 * A reading recorded earlier with --dump, run again through this checkout's validation,
 * materialization and reconciliation. No request is made: it measures the code after the provider,
 * on the provider's earlier output.
 */
async function runReplay(dir: string, rules: Candidate[], truth: Truth, snap: Snapshot): Promise<{ candidates: Candidate[]; alone: Candidate[]; run: LiveRun } | null> {
  const file = path.join(dir, `${truth.id}.json`);
  if (!existsSync(file)) return null;
  const rec = JSON.parse(readFileSync(file, "utf8")) as { run: LiveRun; raw?: unknown; extraction: { obligations: unknown[]; meetings: unknown[]; policies: unknown[] } };
  const { validateExtraction } = await load<{ validateExtraction: (raw: unknown, docs: unknown[], ctx: unknown) => { ok: boolean; obligations: unknown[]; issues: Array<{ code: string; message: string }>; dropped: number; received: number } }>(HERE, "src/server/intelligence/validate.ts");
  const { materialize } = await load<{ materialize: (items: unknown[], ctx: unknown) => Candidate[] }>(HERE, "src/server/intelligence/materialize.ts");
  const { reconcileSemantic } = await load<{ reconcileSemantic: (rules: Candidate[], semantic: Candidate[]) => { candidates: Candidate[] } }>(HERE, "src/server/intelligence/merge.ts");
  const { toSourceDocuments } = await load<{ toSourceDocuments: (docs: unknown[]) => unknown[] }>(HERE, "src/server/intelligence/service.ts");
  const { CONTRACT_VERSION } = await load<{ CONTRACT_VERSION: string }>(HERE, "src/server/intelligence/versions.ts");
  const tz = truth.term.timezone;
  const documents = toSourceDocuments(snap.docs);
  // The provider's own answer when it was recorded; older recordings hold only the validated reading.
  const input = rec.raw ?? { contractVersion: CONTRACT_VERSION, obligations: rec.extraction.obligations, meetings: rec.extraction.meetings, policies: rec.extraction.policies };
  const x = validateExtraction(input, documents, { timezone: tz, term: truth.term, reference: DateTime.fromISO(truth.reference, { zone: tz }) });
  const run: LiveRun = { ...rec.run, replayed: true, validation: { received: x.received, kept: x.obligations.length, dropped: x.dropped, issues: x.issues.map((i) => ({ code: i.code, message: i.message })) } };
  const semantic = materialize(x.obligations, { timezone: tz, term: truth.term, sourceType: snap.kind === "pdf" ? "syllabus_pdf" : snap.kind, externalIdPrefix: "bench", documents });
  return { candidates: reconcileSemantic(rules, semantic).candidates, alone: semantic, run };
}

// ── reporting ────────────────────────────────────────────────────────────────────────────────────

const pct = (n: number, d: number) => (d ? `${Math.round((100 * n) / d)}%` : "–");
const frac = (n: number, d: number) => (d ? `${n}/${d}` : "–");

function add(a: Counts, b: Counts): Counts {
  const out = { ...a };
  for (const key of Object.keys(b) as Array<keyof Counts>) out[key] = (a[key] ?? 0) + (b[key] ?? 0);
  return out;
}
const zero = (): Counts => ({ truth: 0, required: 0, found: 0, requiredFound: 0, produced: 0, ignored: 0, falsePositives: 0, dated: 0, dateCorrect: 0, dateWrong: 0, dateMissing: 0, openDates: 0, openHandled: 0, inventedDates: 0, timed: 0, timeCorrect: 0, timeWrong: 0, timeMissing: 0, untimed: 0, inventedTimes: 0, nonRequired: 0, nonRequiredMarked: 0, confidentErrors: 0, confidentPhantoms: 0 });

export const COLUMNS: Array<[string, (k: Counts) => string]> = [
  ["Found", (k) => pct(k.found, k.truth)],
  ["Required found", (k) => pct(k.requiredFound, k.required)],
  ["Precision", (k) => pct(k.found, k.found + k.falsePositives)],
  ["Right date", (k) => pct(k.dateCorrect, k.dated)],
  ["Right time", (k) => pct(k.timeCorrect, k.timed)],
  ["Wrong date", (k) => String(k.dateWrong)],
  ["Invented time", (k) => String(k.inventedTimes)],
  ["Invented date", (k) => String(k.inventedDates)],
  ["Optional/conditional marked", (k) => frac(k.nonRequiredMarked, k.nonRequired)],
  ["Confident errors", (k) => String(k.confidentErrors + k.confidentPhantoms)],
  ["Added without Review", (k) => (k.trusted == null ? "–" : pct(k.trusted, k.produced))],
];

function table(rows: Array<[string, Counts]>): string {
  const head = `| | ${COLUMNS.map(([h]) => h).join(" | ")} |\n|---|${COLUMNS.map(() => "---:").join("|")}|`;
  return [head, ...rows.map(([name, k]) => `| ${name} | ${COLUMNS.map(([, f]) => f(k)).join(" | ")} |`)].join("\n");
}

function groups(cases: CaseResult[]): Array<[string, Counts]> {
  const sum = (f: (c: CaseResult) => boolean) => cases.filter(f).reduce((acc, c) => add(acc, c.counts), zero());
  const out: Array<[string, Counts]> = [];
  for (const split of ["dev", "heldout"]) if (cases.some((c) => c.split === split)) out.push([split === "dev" ? "**Dev**" : "**Held-out**", sum((c) => c.split === split)]);
  for (const t of ["web", "github", "pdf"]) if (cases.some((c) => c.sourceType === t)) out.push([`Source: ${t}`, sum((c) => c.sourceType === t)]);
  for (const d of ["easy", "medium", "hard"]) if (cases.some((c) => c.difficulty === d)) out.push([`Difficulty: ${d}`, sum((c) => c.difficulty === d)]);
  out.push(["**All**", sum(() => true)]);
  return out;
}

interface SavedRun {
  label: string;
  root: string;
  commit: string;
  ranAt: string;
  kind: "measured";
  cases: CaseResult[];
  simulated: Array<CaseResult & { kind: "simulated"; note: string }>;
  /** Rules plus the configured provider (--semantic), measured. */
  semantic?: { provider: string; model: string | null; cases: Array<CaseResult & { run: LiveRun; alone?: CaseResult }> };
}

const sumOrNull = (xs: Array<number | null>) => (xs.some((x) => x == null) ? null : xs.reduce<number>((a, b) => a + (b ?? 0), 0));

function report(labels: string[]): string {
  const runs = labels.map((l) => JSON.parse(readFileSync(path.join(RESULTS, `${l}.json`), "utf8")) as SavedRun);
  const out: string[] = [];
  for (const r of runs) {
    out.push(`### ${r.label} (${r.commit}) — measured\n`);
    out.push(table([...r.cases.map((c) => [`${c.id} (${c.split}, ${c.sourceType}, ${c.difficulty})`, c.counts] as [string, Counts]), ...groups(r.cases)]));
    out.push("");
    for (const s of r.simulated) {
      out.push(`${s.id}, rules + semantic — SIMULATED (${s.note})\n`);
      out.push(table([[`${s.id} (simulated)`, s.counts]]));
      out.push("");
    }
    if (r.semantic) {
      const cs = r.semantic.cases;
      const runs = cs.map((c) => c.run);
      const failed = runs.filter((x) => x.status !== "succeeded").length;
      const tokens = (k: "inputTokens" | "outputTokens") => sumOrNull(runs.map((x) => x.usage[k]));
      const cost = sumOrNull(runs.map((x) => x.usage.costUsd));
      out.push(`### ${r.label}: rules + semantic (${r.semantic.provider}, ${r.semantic.model ?? "model not reported"}) — measured\n`);
      out.push(table([...cs.map((c) => [`${c.id} (${c.split})${c.run.status === "succeeded" ? "" : ` — reading ${c.run.status}`}`, c.counts] as [string, Counts]), ...groups(cs)]));
      out.push(`\nReadings: ${runs.length - failed} of ${runs.length} succeeded. Requests ${runs.reduce((n, x) => n + x.usage.requests, 0)}, retries ${runs.reduce((n, x) => n + x.usage.retries, 0)}. Tokens as reported: ${tokens("inputTokens") ?? "not reported"} in, ${tokens("outputTokens") ?? "not reported"} out. Cost: ${cost == null ? "unknown (prices not configured or usage not reported)" : `$${cost.toFixed(4)}`}. Thinking tokens (part of output): ${sumOrNull(runs.map((x) => x.usage.reasoningTokens ?? null)) ?? "not reported"}.\n`);
      const alone = cs.filter((c) => c.alone).map((c) => ({ ...c.alone!, split: c.split, sourceType: c.sourceType, difficulty: c.difficulty }));
      if (alone.length) {
        out.push(`### ${r.label}: semantic alone (${r.semantic.provider}) — measured\n`);
        out.push(table([...alone.map((c) => [`${c.id} (${c.split})`, c.counts] as [string, Counts]), ...groups(alone)]));
        out.push("");
      }
      out.push(`| Case | Chunks | Requests | Input tokens | Output tokens | of which thinking | Cost (USD) | Seconds |\n|---|---:|---:|---:|---:|---:|---:|---:|`);
      for (const c of cs) out.push(`| ${c.id} | ${c.run.chunks} | ${c.run.usage.requests} | ${c.run.usage.inputTokens ?? "–"} | ${c.run.usage.outputTokens ?? "–"} | ${c.run.usage.reasoningTokens ?? "–"} | ${c.run.usage.costUsd == null ? "–" : c.run.usage.costUsd.toFixed(4)} | ${(c.run.ms / 1000).toFixed(1)} |`);
      out.push("");
    }
  }
  if (runs.length === 2) {
    const [a, b] = runs;
    out.push(`### ${a.label} → ${b.label}, by case\n`);
    const rows: Array<[string, Counts]> = [];
    for (const c of b.cases) {
      const before = a.cases.find((x) => x.id === c.id);
      if (before) rows.push([`${c.id} · ${a.label}`, before.counts], [`${c.id} · ${b.label}`, c.counts]);
    }
    out.push(table(rows));
  }
  return out.join("\n");
}

function printCase(r: CaseResult, verbose: boolean) {
  const k = r.counts;
  console.log(`\n${r.id} [${r.split}, ${r.sourceType}, ${r.difficulty}]  found ${k.found}/${k.truth}, precision ${pct(k.found, k.found + k.falsePositives)}, right date ${k.dateCorrect}/${k.dated}, right time ${k.timeCorrect}/${k.timed}, confident errors ${k.confidentErrors + k.confidentPhantoms}, added without Review ${k.trusted ?? "–"}/${k.produced}`);
  if (!verbose) return;
  for (const i of r.items) {
    const mark = !i.found ? "MISS" : i.dateOutcome === "correct" && (i.timeOutcome === null || i.timeOutcome === "correct" || i.timeOutcome === "none") ? "ok  " : "ERR ";
    const want = `${i.date ?? "open"}${i.time ? ` ${i.time}` : ""}`;
    const got = i.candidate ? `${i.candidate.title} @ ${i.candidate.due ?? "–"} [${i.candidate.status} ${i.candidate.confidence}${i.candidate.requirement ? ` ${i.candidate.requirement}` : ""}]` : "";
    console.log(`  ${mark} ${i.title.padEnd(34)} ${want.padEnd(17)} ${i.found ? `date:${i.dateOutcome} time:${i.timeOutcome ?? "-"}` : ""}${i.confidentError ? " CONFIDENT" : ""}  ← ${got}`);
  }
  for (const u of r.unmatched) console.log(`  ${u.ignored ? "ign " : "FP  "} ${u.title.slice(0, 60).padEnd(34)} ${String(u.due ?? "–").padEnd(17)} [${u.status} ${u.confidence}]${u.trusted && !u.ignored ? " CONFIDENT" : ""}`);
}

// ── main ─────────────────────────────────────────────────────────────────────────────────────────

async function main() {
  const a = args();
  if (a.report) {
    console.log(report(a.report.split(",")));
    return;
  }
  const x = await extractors(a.root);
  const ids = readdirSync(CASES).filter((d) => existsSync(path.join(CASES, d, "truth.json")) && (!a.only || a.only.includes(d))).sort();
  let spentUsd = 0;
  const cases: CaseResult[] = [];
  const simulated: SavedRun["simulated"] = [];
  const hasSemantic = existsSync(path.join(a.root, "src/server/intelligence/merge.ts"));
  let live: { provider: unknown; config: { provider: string | null; model: string | null } } | null = null;
  const measured: NonNullable<SavedRun["semantic"]>["cases"] = [];
  if (a.semantic) {
    if (a.root !== HERE) throw new Error("--semantic runs on this checkout only.");
    const p = await liveProvider();
    if ("reason" in p) console.log(`Semantic: pending, ${p.reason}. Rule-based results only.`);
    else {
      live = p;
      console.log(`Semantic: sending each snapshot to ${p.config.provider} (${p.config.model}).`);
    }
  }
  for (const id of ids) {
    const truth = JSON.parse(readFileSync(path.join(CASES, id, "truth.json"), "utf8")) as Truth;
    const snap = JSON.parse(readFileSync(path.join(CASES, id, "source.json"), "utf8")) as Snapshot;
    const { candidates: rules, courseCode } = runRules(x, truth, snap);
    const r = score(truth, rules);
    cases.push(r);
    printCase(r, a.verbose);
    const fixturePath = path.join(CASES, id, "semantic-fixture.json");
    // The hand-written reading is left out of a run that has a real one, so the two are never mixed up.
    if (hasSemantic && !live && !a.replay && existsSync(fixturePath)) {
      const fixture = JSON.parse(readFileSync(fixturePath, "utf8"));
      const s = score(truth, await runSimulated(a.root, rules, truth, snap, fixture));
      simulated.push({ ...s, kind: "simulated", note: "hand-written provider output; not model accuracy" });
      console.log("  ↳ with the SIMULATED semantic fixture:");
      printCase(s, a.verbose);
    }
    if (a.replay) {
      const rep = await runReplay(a.replay, rules, truth, snap);
      if (!rep) console.log("  ↳ no recorded reading to replay.");
      else {
        const m = score(truth, rep.candidates);
        const s = score(truth, rep.alone);
        measured.push({ ...m, run: rep.run, alone: s });
        console.log(`  ↳ REPLAYED recorded reading (no request); validation kept ${rep.run.validation?.kept} of ${rep.run.validation?.received}`);
        console.log("  ↳ semantic alone, replayed:");
        printCase(s, a.verbose);
        console.log("  ↳ AI-first with rules, replayed:");
        printCase(m, a.verbose);
      }
    } else if (live && a.maxCostUsd != null && spentUsd >= a.maxCostUsd) console.log(`  ↳ semantic reading not started: $${spentUsd.toFixed(4)} spent, cap $${a.maxCostUsd}.`);
    else if (live) {
      const { candidates, alone, run } = await runLive(live, rules, courseCode, truth, snap, a.dump);
      spentUsd += run.usage.costUsd ?? 0;
      const m = score(truth, candidates);
      const s = run.status === "succeeded" ? score(truth, alone) : undefined;
      measured.push({ ...m, run, ...(s ? { alone: s } : {}) });
      const t = run.usage;
      console.log(`  ↳ reading ${run.status}${run.error ? `: ${run.error}` : ""}; ${run.chunks} chunks, ${t.requests} requests, ${(run.ms / 1000).toFixed(1)} s; tokens in ${t.inputTokens ?? "?"}, out ${t.outputTokens ?? "?"} (thinking ${t.reasoningTokens ?? "?"}); cost ${t.costUsd == null ? "unknown" : `$${t.costUsd.toFixed(4)}`}; total $${spentUsd.toFixed(4)}${run.validation ? `; validation kept ${run.validation.kept} of ${run.validation.received}` : ""}`);
      if (s) {
        console.log("  ↳ semantic alone, MEASURED:");
        printCase(s, a.verbose);
      }
      console.log("  ↳ AI-first with rules, MEASURED:");
      printCase(m, a.verbose);
    }
  }
  if (measured.length) console.log(`\n${a.label}, AI-first with rules: ${table(groups(measured))}`);
  const total = cases.reduce((acc, c) => add(acc, c.counts), zero());
  console.log(`\n${a.label}: ${table(groups(cases))}\n\nall: ${total.found}/${total.truth} found, ${total.falsePositives} false positives`);
  if (!a.save) return;
  let commit = "unknown";
  try {
    commit = execFileSync("git", ["-C", a.root, "rev-parse", "--short", "HEAD"], { encoding: "utf8" }).trim();
    if (execFileSync("git", ["-C", a.root, "status", "--porcelain", "--", "src"], { encoding: "utf8" }).trim()) commit += " + uncommitted changes";
  } catch {
    /* not a git checkout */
  }
  mkdirSync(RESULTS, { recursive: true });
  const saved: SavedRun = { label: a.label, root: a.root === HERE ? "." : "another checkout", commit, ranAt: new Date().toISOString(), kind: "measured", cases, simulated };
  if (live) saved.semantic = { provider: live.config.provider ?? "unknown", model: measured.find((c) => c.run.model)?.run.model ?? live.config.model, cases: measured };
  else if (a.replay && measured.length) saved.semantic = { provider: "replayed recorded readings", model: measured.find((c) => c.run.model)?.run.model ?? null, cases: measured };
  writeFileSync(path.join(RESULTS, `${a.label}.json`), JSON.stringify(saved, null, 1) + "\n");
}

await main();
