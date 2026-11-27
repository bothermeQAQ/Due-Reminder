"use client";
import { useApi } from "@/lib/api";

export function useMe() {
  return useApi<{ id: string; email: string; timezone: string; isDemo: boolean }>("/api/auth/me");
}

export function useTz(): string {
  const { data } = useMe();
  return data?.timezone ?? "America/Los_Angeles";
}
