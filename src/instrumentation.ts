/**
 * Optional in-process scheduler for single-server deployments (ENABLE_INPROCESS_SCHEDULER=true).
 * Serverless hosts should use `POST /api/cron/tick` instead; dedicated hosts can run `npm run worker`.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs" || process.env.ENABLE_INPROCESS_SCHEDULER !== "true") return;
  const { getDb } = await import("./server/db/client");
  const { tick } = await import("./server/jobs/tick");
  const interval = Number(process.env.TICK_INTERVAL_SECONDS ?? 60) * 1000;
  const run = () =>
    tick(getDb())
      .then((r) => r.ran && (r.reminders || r.syncs || r.deliveries?.sent) && console.log("[scheduler]", JSON.stringify(r)))
      .catch((e) => console.error("[scheduler] tick failed", e instanceof Error ? e.name : "UnknownError"));
  setTimeout(run, 5000);
  setInterval(run, interval);
  console.log(`[scheduler] in-process scheduler running every ${interval / 1000}s`);
}
