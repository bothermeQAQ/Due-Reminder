/**
 * Sign-in flows start on APP_URL's host, where the provider calls back, so the state cookie set at the
 * start is present at the callback.
 */
import { afterEach, describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { startOnAppHost } from "../../src/server/auth/flow-http";

const saved = process.env.APP_URL;
afterEach(() => {
  if (saved === undefined) delete process.env.APP_URL;
  else process.env.APP_URL = saved;
});

const request = (url: string, headers: Record<string, string> = {}) => new NextRequest(url, { headers });

describe("startOnAppHost", () => {
  it("moves a start on another host to APP_URL, keeping the path and query", () => {
    process.env.APP_URL = "https://app.example.edu";
    const res = startOnAppHost(request("https://due-reminder.onrender.com/api/auth/google/start?client=ios&challenge=abc", { host: "due-reminder.onrender.com" }));
    expect(res?.status).toBe(307);
    expect(res?.headers.get("location")).toBe("https://app.example.edu/api/auth/google/start?client=ios&challenge=abc");
  });

  it("leaves a start on APP_URL's host alone, including behind a proxy", () => {
    process.env.APP_URL = "https://app.example.edu";
    expect(startOnAppHost(request("https://app.example.edu/api/auth/apple/start", { host: "APP.example.edu" }))).toBeNull();
    expect(startOnAppHost(request("http://10.0.0.5:10000/api/auth/apple/start", { host: "10.0.0.5:10000", "x-forwarded-host": "app.example.edu" }))).toBeNull();
  });

  it("does nothing without APP_URL", () => {
    delete process.env.APP_URL;
    expect(startOnAppHost(request("http://127.0.0.1:3000/api/auth/google/start", { host: "127.0.0.1:3000" }))).toBeNull();
  });
});
