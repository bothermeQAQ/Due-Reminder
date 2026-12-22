/**
 * Route-handler plumbing: authentication, CSRF origin checks, JSON parsing with size limits,
 * input validation and uniform error responses. Route handlers stay thin: auth + validate + call a
 * service function.
 */
import { NextResponse, type NextRequest } from "next/server";
import { z, ZodError, type ZodType } from "zod";
import { getDb, type DB } from "./db/client";
import type { User } from "./db/schema";
import { currentUser } from "./auth/session";
import { UnsafeUrlError } from "./security/safe-fetch";

import { ApiError } from "./errors";
export { ApiError };

export interface Ctx {
  db: DB;
  user: User;
  req: NextRequest;
}

const MUTATING = new Set(["POST", "PUT", "PATCH", "DELETE"]);

function checkOrigin(req: NextRequest) {
  if (!MUTATING.has(req.method)) return;
  const origin = req.headers.get("origin");
  const host = req.headers.get("x-forwarded-host") ?? req.headers.get("host");
  const allowed = new Set<string>();
  if (process.env.APP_URL) allowed.add(new URL(process.env.APP_URL).host);
  if (host) allowed.add(host);
  if (!origin) {
    // Browsers always send Origin on cross-site POSTs; same-origin fetch sends it too.
    if (req.headers.get("sec-fetch-site") === "cross-site") throw new ApiError(403, "Cross-site request blocked.");
    return;
  }
  let o: URL;
  try {
    o = new URL(origin);
  } catch {
    throw new ApiError(403, "Bad origin.");
  }
  if (!allowed.has(o.host)) throw new ApiError(403, "Cross-site request blocked.");
}

export function errorResponse(e: unknown): NextResponse {
  if (e instanceof ApiError) return NextResponse.json({ error: e.message, code: e.code }, { status: e.status });
  if (e instanceof ZodError) return NextResponse.json({ error: "Invalid input", issues: e.issues.slice(0, 10).map((i) => ({ path: i.path.join("."), message: i.message })) }, { status: 400 });
  if (e instanceof UnsafeUrlError) return NextResponse.json({ error: e.message, code: "unsafe_url" }, { status: 400 });
  // Database and provider errors can include query parameters, addresses or message bodies.
  console.error("[api] unhandled error", e instanceof Error ? e.name : "UnknownError");
  return NextResponse.json({ error: "Something went wrong. Please try again." }, { status: 500 });
}

type Handler<P> = (ctx: Ctx, params: P) => Promise<unknown>;

/** Authenticated JSON route. */
export function authed<P = Record<string, string>>(handler: Handler<P>) {
  return async (req: NextRequest, context: { params: Promise<P> }) => {
    try {
      checkOrigin(req);
      const db = getDb();
      const user = await currentUser(db);
      if (!user) throw new ApiError(401, "Please sign in.", "unauthenticated");
      const params = (await context?.params) ?? ({} as P);
      // Every id in a link is a UUID (a sign-in provider is a name). Reject a broken one before a PostgreSQL cast.
      const query = req.nextUrl?.searchParams;
      const ids = [...Object.entries(params as Record<string, unknown>).filter(([name]) => name !== "provider").map(([, id]) => id), ...["roomId", "schoolId", "courseId"].map((name) => query?.get(name) || null)];
      if (ids.some((id) => id !== null && id !== "none" && !z.guid().safeParse(id).success)) throw new ApiError(404, "Not found.");
      const result = await handler({ db, user, req }, params);
      if (result instanceof Response) return result;
      return NextResponse.json(result ?? { ok: true });
    } catch (e) {
      return errorResponse(e);
    }
  };
}

/** Public JSON route (login, signup, demo). */
export function publicRoute<P = Record<string, string>>(handler: (ctx: { db: DB; req: NextRequest }, params: P) => Promise<unknown>) {
  return async (req: NextRequest, context: { params: Promise<P> }) => {
    try {
      checkOrigin(req);
      const params = (await context?.params) ?? ({} as P);
      const result = await handler({ db: getDb(), req }, params);
      if (result instanceof Response) return result;
      return NextResponse.json(result ?? { ok: true });
    } catch (e) {
      return errorResponse(e);
    }
  };
}

/** Bound streamed bodies too, including requests without Content-Length. */
export async function readBoundedBody(req: Request, maxBytes: number): Promise<Uint8Array<ArrayBuffer>> {
  if (Number(req.headers.get("content-length")) > maxBytes) throw new ApiError(413, "Request body too large.");
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = req.body?.getReader();
  if (reader) {
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > maxBytes) {
          await reader.cancel();
          throw new ApiError(413, "Request body too large.");
        }
        chunks.push(value);
      }
    } finally {
      reader.releaseLock();
    }
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

export async function readJson<T>(req: NextRequest, schema: ZodType<T>, maxBytes = 256 * 1024): Promise<T> {
  const text = new TextDecoder().decode(await readBoundedBody(req, maxBytes));
  let data: unknown;
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    throw new ApiError(400, "Body must be JSON.");
  }
  return schema.parse(data);
}

export function demoGuard(user: User, what: string) {
  if (user.isDemo) throw new ApiError(403, `The sample workspace can't ${what}. Create a free account to use your own courses.`, "demo_restricted");
}
