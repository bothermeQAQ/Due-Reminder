import * as cheerio from "cheerio";
import { expect, it } from "vitest";

// GHSA-wp8c-jm64-5g84: parse5 before 8.1.1 threw on lone low surrogates, so one page could stop a sync.
it("the page parser gets through lone low surrogates", () => {
  const $ = cheerio.load(`<table><tr><td>Homework 1 ${"\udc00\udc00".repeat(20_000)}</td><td>Oct 3</td></tr></table>`);
  expect($("td")).toHaveLength(2);
  expect($("td").last().text()).toBe("Oct 3");
}, 10_000);
