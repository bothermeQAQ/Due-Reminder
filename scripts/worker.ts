/**
 * Background worker: runs the idempotent tick every TICK_INTERVAL_SECONDS (default 60) so syncs,
 * reminders, digests and email/push deliveries happen while no browser is open.
 * Usage: npm run worker   (run alongside `npm start`; safe to run more than one)
 */
import { loadEnv } from "./env";
loadEnv();
const { getDb, closeDb } = await import("../src/server/db/client");
const { tick } = await import("../src/server/jobs/tick");

const interval = Number(process.env.TICK_INTERVAL_SECONDS ?? 60) * 1000;
let stopping = false;
const once = process.argv.includes("--once");

async function loop() {
  while (!stopping) {
    const started = Date.now();
    try {
      const r = await tick(getDb());
      if (r.ran) console.log(`[worker] ${new Date().toISOString()} syncs=${r.syncs ?? 0} reminders=${r.reminders ?? 0} overdue=${r.overdue ?? 0} digests=${r.digests ?? 0} sent=${r.deliveries?.sent ?? 0} failed=${r.deliveries?.failed ?? 0} ${r.ms}ms${r.errors?.length ? ` errors=${r.errors.join("; ")}` : ""}`);
      else console.log(`[worker] another tick is running; skipped`);
    } catch (e) {
      console.error("[worker] tick crashed", e instanceof Error ? e.name : "UnknownError");
    }
    if (once) break;
    await new Promise((r) => setTimeout(r, Math.max(1000, interval - (Date.now() - started))));
  }
  await closeDb();
}

for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => (stopping = true));
await loop();
