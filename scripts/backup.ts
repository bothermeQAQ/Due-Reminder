/**
 * Local database backup / restore (audit C5).
 *
 *   npm run backup                      → .data/backups/due-reminder-<timestamp>.dump (pg_dump custom format)
 *   npm run backup -- --keep 14         → also delete all but the newest 14 backups
 *   npm run restore -- <file.dump>      → restores into DATABASE_URL (asks for --yes; replaces existing data)
 *
 * Backups contain your tasks and *encrypted* integration secrets. They can only be decrypted with the
 * ENCRYPTION_KEY from your .env, so keep a copy of that key somewhere safe as well (not next to
 * the backups if they are synced to a cloud drive).
 */
import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, statSync, renameSync, unlinkSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { loadEnv } from "./env";

loadEnv();
const url = process.env.DATABASE_URL;
if (!url) {
  console.error("DATABASE_URL is not set (see .env).");
  process.exit(1);
}
const args = process.argv.slice(2);
const dir = resolve(".data/backups");

function tool(name: string): string {
  for (const p of [process.env.PG_BIN, "/Applications/Postgres.app/Contents/Versions/latest/bin", "/opt/homebrew/bin", "/usr/local/bin", "/usr/bin"]) {
    if (p && existsSync(join(p, name))) return join(p, name);
  }
  return name; // rely on PATH
}

if (args[0] === "restore") {
  const file = args[1];
  if (!file || !existsSync(file)) {
    console.error("Usage: npm run restore -- <backup.dump> --yes");
    process.exit(1);
  }
  if (!args.includes("--yes")) {
    console.error("Restoring replaces the data in DATABASE_URL. Re-run with --yes to continue.");
    process.exit(1);
  }
  execFileSync(tool("pg_restore"), ["--single-transaction", "--clean", "--if-exists", "--no-owner", "--dbname", url, file], { stdio: "inherit" });
  console.log("✔ restored", file);
} else {
  mkdirSync(dir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:T]/g, "-").slice(0, 19);
  const out = join(dir, `due-reminder-${stamp}-${randomUUID().slice(0, 8)}.dump`);
  const tmp = out + "." + randomUUID() + ".partial";
  process.umask(0o077);
  try {
    execFileSync(tool("pg_dump"), ["--format=custom", "--no-owner", "--file", tmp, url], { stdio: "inherit" });
    renameSync(tmp, out);
  } finally {
    if (existsSync(tmp)) unlinkSync(tmp);
  }
  console.log(`✔ backup written: ${out} (${(statSync(out).size / 1024).toFixed(0)} KB)`);
  const keepIdx = args.indexOf("--keep");
  if (keepIdx >= 0) {
    const keep = Number(args[keepIdx + 1]);
    if (!Number.isSafeInteger(keep) || keep < 1) throw new Error("--keep requires a positive integer");
    const files = readdirSync(dir).filter((f) => /^due-reminder-\d{4}(?:-\d{2}){5}(?:-[0-9a-f]{8})?\.dump$/.test(f) && join(dir, f) !== out).sort().reverse();
    files.unshift(basename(out));
    for (const f of files.slice(keep)) unlinkSync(join(dir, f));
    if (files.length > keep) console.log(`  removed ${files.length - keep} older backup(s)`);
  }
}
