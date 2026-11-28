"use client";
import { useSyncExternalStore } from "react";

const noop = () => () => {};

/** A value that only exists in the browser (time zone, origin…): `server` during SSR and hydration, then the real value. */
export function useClientValue<T>(get: () => T, server: T): T {
  return useSyncExternalStore(noop, get, () => server);
}

export function useMounted(): boolean {
  return useSyncExternalStore(
    noop,
    () => true,
    () => false,
  );
}
