"use client";
/** Typed client for the Due Reminder REST API. UI code talks to the server only through here. */
import useSWR, { mutate as globalMutate, type SWRConfiguration } from "swr";

export class ApiClientError extends Error {
  constructor(
    message: string,
    public status: number,
    public code?: string,
  ) {
    super(message);
  }
}

export async function api<T = unknown>(path: string, init: RequestInit & { json?: unknown } = {}): Promise<T> {
  const { json, headers, ...rest } = init;
  const request = fetch(path, {
    ...rest,
    headers: { ...(json !== undefined ? { "content-type": "application/json" } : {}), ...(headers ?? {}) },
    body: json !== undefined ? JSON.stringify(json) : rest.body,
    credentials: "same-origin",
  });
  const res = await request.catch((e: unknown) => {
    // An abandoned request isn't a failure. Browsers word the rest differently, none of it for students.
    if (e instanceof DOMException && e.name === "AbortError") throw e;
    throw new ApiClientError("Couldn’t connect. Check your connection.", 0, "offline");
  });
  const text = await res.text();
  const data = text ? (() => { try { return JSON.parse(text); } catch { return text; } })() : null;
  if (!res.ok) {
    if (res.status === 401 && typeof window !== "undefined" && !path.startsWith("/api/auth")) window.location.href = "/login";
    throw new ApiClientError((data && data.error) || "Something went wrong. Try again.", res.status, data?.code);
  }
  return data as T;
}

export function useApi<T>(key: string | null, config?: SWRConfiguration<T>) {
  return useSWR<T>(key, (k: string) => api<T>(k), { revalidateOnFocus: true, ...config });
}

/** Install a complete PATCH response in place so the inspector keeps its menu and focus while other views refresh. */
export async function refreshAll(saved?: { key: string; data: unknown }) {
  if (saved) await globalMutate(saved.key, saved.data, { revalidate: false });
  return globalMutate((key) => typeof key === "string" && key.startsWith("/api/") && key !== saved?.key, undefined, { revalidate: true });
}
