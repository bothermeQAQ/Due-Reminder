// Opt in with the running app's loopback URL and its disposable, migrated PostgreSQL database.
// Never infer either from the normal app configuration. In particular, pg query options could
// override the validated host or database.
export function localTargets(baseURL: string | undefined, dbURL: string) {
  const loopback = ["localhost", "127.0.0.1", "[::1]"];
  if (!baseURL || !URL.canParse(baseURL) || !URL.canParse(dbURL)) throw new Error("Set E2E_BASE_URL and E2E_CHAT_DB_URL to local test URLs.");
  const app = new URL(baseURL);
  const pg = new URL(dbURL);
  if (!loopback.includes(app.hostname) || !["http:", "https:"].includes(app.protocol) || app.username || app.password || app.pathname !== "/" || app.search || app.hash) {
    throw new Error("E2E_BASE_URL must be a loopback HTTP(S) origin.");
  }
  if (!loopback.includes(pg.hostname) || !["postgres:", "postgresql:"].includes(pg.protocol) || pg.search || pg.hash || !/^\/[a-z0-9_-]+$/i.test(pg.pathname) || !/(^|[_-])(audit|test|e2e|qa)([_-]|$)/i.test(pg.pathname.slice(1))) {
    throw new Error("E2E_CHAT_DB_URL must name a disposable loopback test, e2e, qa or audit database without query options.");
  }
  return { origin: app.origin, connection: pg.href };
}
