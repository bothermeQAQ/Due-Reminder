/**
 * Redirect plumbing for browser sign-in flows. The state is bound to the browser that started the flow
 * by a short-lived HttpOnly cookie, so a callback carrying someone else's state is refused (login CSRF).
 * Apple posts its callback cross-site (form_post), which only SameSite=None cookies survive.
 */
import { NextResponse, type NextRequest } from "next/server";
import { cookies } from "next/headers";
import type { SignInProvider } from "./providers";
import { safeEqual } from "../security/crypto";

const cookieName = (p: SignInProvider) => `dr_signin_${p}`;

function secure(): boolean {
  return (process.env.APP_URL ?? "").startsWith("https://");
}

export async function bindFlowToBrowser(provider: SignInProvider, state: string) {
  const jar = await cookies();
  const crossSite = provider === "apple" && secure();
  jar.set(cookieName(provider), state, { httpOnly: true, secure: secure(), sameSite: crossSite ? "none" : "lax", path: "/api/auth", maxAge: 600 });
}

/** Whether this browser started the flow with this state. Clears the cookie either way. */
export async function browserStartedFlow(req: NextRequest, provider: SignInProvider, state: string | null): Promise<boolean> {
  const bound = req.cookies.get(cookieName(provider))?.value;
  const jar = await cookies();
  jar.delete({ name: cookieName(provider), path: "/api/auth" });
  return !!state && !!bound && safeEqual(bound, state);
}

export function appBase(req: NextRequest): string {
  return (process.env.APP_URL ?? req.nextUrl.origin).replace(/\/$/, "");
}

/**
 * Providers call back on APP_URL, so a flow has to start there too or its state cookie is on the wrong
 * host. Returns the redirect to the same start URL on APP_URL's host, or null when already there.
 */
export function startOnAppHost(req: NextRequest): NextResponse | null {
  const app = process.env.APP_URL;
  if (!app) return null;
  const target = new URL(app);
  const host = req.headers.get("x-forwarded-host") ?? req.headers.get("host");
  if (!host || host.toLowerCase() === target.host.toLowerCase()) return null;
  return NextResponse.redirect(new URL(req.nextUrl.pathname + req.nextUrl.search, target), 307);
}

/** 303 so a form_post callback turns into a GET. */
export function redirectTo(req: NextRequest, path: string): NextResponse {
  return NextResponse.redirect(new URL(path, appBase(req)), 303);
}

/** Back to the iOS app, which is waiting in ASWebAuthenticationSession for this scheme. */
export const APP_CALLBACK_SCHEME = "duereminder";
export function redirectToApp(params: Record<string, string>): NextResponse {
  return NextResponse.redirect(`${APP_CALLBACK_SCHEME}://auth?${new URLSearchParams(params)}`, 303);
}

export const loginError = (code: string) => `/login?error=${encodeURIComponent(code)}`;
export const settingsResult = (params: Record<string, string>) => `/settings?${new URLSearchParams(params)}#sign-in`;
