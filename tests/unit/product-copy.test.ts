/**
 * The product says "AI", never the provider or model: they are an internal detail. The privacy policy
 * is the one place that names the provider, as a disclosure the law and the App Store require.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOTS = ["src/app", "src/components", "src/lib", "ios/DueReminder"];
const DISCLOSURE = new Set(["src/app/privacy/page.tsx"]);
const NAMES = /\b(google\s+gemini|gemini(?![-_]v\d)|gpt-?\d|chatgpt|openai|claude|anthropic|llama|mistral)\b/i;
// Internal identifiers a person never sees: the consent's version id and its view's name.
const INTERNAL = /gemini-v\d|GeminiConsent/g;

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = path.join(dir, name);
    return statSync(p).isDirectory() ? files(p) : /\.(tsx?|swift)$/.test(name) ? [p] : [];
  });
}

describe("product copy", () => {
  it("names no AI provider or model outside the privacy policy", () => {
    const found = ROOTS.flatMap(files)
      .filter((f) => !DISCLOSURE.has(f))
      .flatMap((f) => readFileSync(f, "utf8").split("\n").flatMap((line, i) => (NAMES.test(line.replace(INTERNAL, "")) ? [`${f}:${i + 1}`] : [])));
    expect(found).toEqual([]);
  });
});
