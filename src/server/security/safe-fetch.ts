/**
 * SSRF-safe HTTP fetching for user-supplied URLs (course websites, ICS feeds, Canvas instances).
 *
 *  - http/https only, default ports only (80/443), no credentials in URL
 *  - DNS resolved here; every resolved address must be public unicast (no loopback, private,
 *    link-local, CGNAT, multicast, reserved, IPv4-mapped private IPv6…)
 *  - the connection is pinned to the vetted address (no DNS-rebinding TOCTOU)
 *  - redirects followed manually (≤ 5), each hop re-validated
 *  - timeout, response-size cap and content-type allow-list
 */
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import ipaddr from "ipaddr.js";
import { Agent, request } from "undici";

export class UnsafeUrlError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UnsafeUrlError";
  }
}

export class FetchError extends Error {
  constructor(
    message: string,
    public status?: number,
  ) {
    super(message);
    this.name = "FetchError";
  }
}

const BLOCKED_HOSTNAMES = [/^localhost$/i, /\.localhost$/i, /\.local$/i, /\.internal$/i, /^metadata\.google\.internal$/i, /\.home\.arpa$/i];

export function isPublicAddress(addr: string): boolean {
  if (!ipaddr.isValid(addr)) return false;
  let parsed = ipaddr.parse(addr);
  if (parsed.kind() === "ipv6" && (parsed as ipaddr.IPv6).isIPv4MappedAddress()) parsed = (parsed as ipaddr.IPv6).toIPv4Address();
  const range = parsed.range();
  return range === "unicast";
}

export interface SafeFetchOptions {
  timeoutMs?: number;
  maxBytes?: number;
  allowedContentTypes?: RegExp;
  headers?: Record<string, string>;
  maxRedirects?: number;
  /** Test hook: allow loopback (used only by tests that run a local mock server). */
  allowPrivateForTests?: boolean;
  /** Return 4xx/5xx responses instead of throwing (callers that interpret API errors). */
  acceptAnyStatus?: boolean;
  method?: "GET" | "POST" | "DELETE";
  body?: string;
}

export interface SafeResponse {
  url: string;
  status: number;
  headers: Record<string, string>;
  contentType: string;
  body: Buffer;
  text(): string;
}

export async function assertSafeUrl(raw: string, opts: { allowPrivateForTests?: boolean } = {}): Promise<{ url: URL; address: string; family: 4 | 6 }> {
  let url: URL;
  try {
    url = new URL(raw.replace(/^webcal:\/\//i, "https://"));
  } catch {
    throw new UnsafeUrlError("Not a valid URL.");
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") throw new UnsafeUrlError("Only http(s) URLs are allowed.");
  if (url.username || url.password) throw new UnsafeUrlError("URLs with embedded credentials are not allowed.");
  const allowTest = (opts.allowPrivateForTests || process.env.DR_TEST_ALLOW_PRIVATE === "1") && process.env.NODE_ENV === "test";
  if (url.port && !["80", "443"].includes(url.port) && !allowTest) throw new UnsafeUrlError("Only standard ports (80/443) are allowed.");
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (!allowTest && BLOCKED_HOSTNAMES.some((r) => r.test(host))) throw new UnsafeUrlError("This host is not allowed.");
  let addresses: Array<{ address: string; family: number }>;
  if (isIP(host)) addresses = [{ address: host, family: isIP(host) }];
  else {
    try {
      addresses = await lookup(host, { all: true, verbatim: true });
    } catch {
      throw new FetchError(`Could not resolve host ${host}.`);
    }
  }
  if (addresses.length === 0) throw new FetchError(`Could not resolve host ${host}.`);
  if (!allowTest) {
    for (const a of addresses) if (!isPublicAddress(a.address)) throw new UnsafeUrlError("This URL points to a private or reserved network address.");
  }
  return { url, address: addresses[0].address, family: addresses[0].family as 4 | 6 };
}

export async function safeFetch(raw: string, opts: SafeFetchOptions = {}): Promise<SafeResponse> {
  const timeoutMs = opts.timeoutMs ?? 10_000;
  const maxBytes = opts.maxBytes ?? 2 * 1024 * 1024;
  const maxRedirects = opts.maxRedirects ?? 5;
  let current = raw;
  let requestHeaders = opts.headers;
  for (let hop = 0; hop <= maxRedirects; hop++) {
    const { url, address, family } = await assertSafeUrl(current, { allowPrivateForTests: opts.allowPrivateForTests });
    const agent = new Agent({
      connect: {
        // Pin the vetted IP; keep SNI/Host as the original hostname.
        lookup: (_hostname, _options, cb) => cb(null, [{ address, family }] as never, family as never),
        timeout: timeoutMs,
      },
      headersTimeout: timeoutMs,
      bodyTimeout: timeoutMs,
    });
    try {
      const res = await request(url.toString(), {
        method: opts.method ?? "GET",
        body: opts.body,
        dispatcher: agent,
        headers: {
          "user-agent": "DueReminder/0.1 (+academic deadline tracker)",
          accept: "text/html,text/plain,text/markdown,text/calendar,application/json;q=0.9,*/*;q=0.5",
          ...(requestHeaders ?? {}),
        },
        signal: AbortSignal.timeout(timeoutMs),
      });
      const headers: Record<string, string> = {};
      for (const [k, v] of Object.entries(res.headers)) headers[k.toLowerCase()] = Array.isArray(v) ? v.join(", ") : String(v ?? "");
      if ([301, 302, 303, 307, 308].includes(res.statusCode)) {
        await res.body.dump();
        const loc = headers["location"];
        if (!loc) throw new FetchError("Redirect without location.", res.statusCode);
        const destination = new URL(loc, url);
        if (destination.origin !== url.origin) requestHeaders = undefined;
        if (opts.body && destination.origin !== url.origin) throw new UnsafeUrlError("Cross-origin redirect with a request body.");
        current = destination.toString();
        continue;
      }
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of res.body) {
        size += chunk.length;
        if (size > maxBytes) {
          res.body.destroy();
          throw new FetchError(`Response larger than ${Math.round(maxBytes / 1024)} KB.`);
        }
        chunks.push(Buffer.from(chunk));
      }
      const body = Buffer.concat(chunks);
      const contentType = (headers["content-type"] ?? "").split(";")[0].trim().toLowerCase();
      if (res.statusCode >= 400 && !opts.acceptAnyStatus) throw new FetchError(`HTTP ${res.statusCode} from ${url.host}`, res.statusCode);
      if (res.statusCode < 400 && opts.allowedContentTypes && contentType && !opts.allowedContentTypes.test(contentType)) {
        throw new FetchError(`Unsupported content type “${contentType}”.`);
      }
      return { url: url.toString(), status: res.statusCode, headers, contentType, body, text: () => body.toString("utf8") };
    } finally {
      agent.close().catch(() => {});
    }
  }
  throw new FetchError("Too many redirects.");
}
