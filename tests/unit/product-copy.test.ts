import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOTS = ["src/app", "src/components", "src/lib", "ios/DueReminder", "ios/AppStore", "public"];

const NAMES = /\b(google\s+gemini|gemini|gpt-?\d|chatgpt|openai|claude|anthropic|llama|mistral)\b/i;
function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = path.join(dir, name);
    return statSync(p).isDirectory() ? files(p) : /\.(tsx?|swift|json|html|js|webmanifest)$/.test(name) ? [p] : [];
  });
}

describe("product copy", () => {
  it("names no AI provider or model in web, iOS or store copy", () => {
    const found = ROOTS.flatMap(files)
      .flatMap((f) => readFileSync(f, "utf8").split("\n").flatMap((line, i) => (NAMES.test(line) ? [`${f}:${i + 1}`] : [])));
    expect(found).toEqual([]);
  });
});
