/**
 * Writes deterministic sample files (fixed reference date 2026-11-26) to tests/fixtures/samples
 * for the automated tests. Demo Mode generates the same files on the fly relative to "now".
 * Usage: npm run samples
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { SAMPLE_FILES, buildSampleFile } from "../src/server/demo/samples";

const REF = new Date("2026-11-26T20:00:00Z");
mkdirSync("tests/fixtures/samples", { recursive: true });
for (const f of SAMPLE_FILES) {
  const out = await buildSampleFile(f.id, REF);
  if (!out) continue;
  writeFileSync(`tests/fixtures/samples/${f.id}`, out.body);
  console.log("wrote", f.id);
}
