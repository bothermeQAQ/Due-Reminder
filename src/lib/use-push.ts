"use client";
import { useEffect, useRef, useState } from "react";
import { mutate } from "swr";
import { api } from "./api";
import { forgetUnsent } from "./chat-unsent";

export type PushState = "unknown" | "unsupported" | "denied" | "off" | "on" | "unavailable";

function b64ToBytes(base64: string) {
  const pad = "=".repeat((4 - (base64.length % 4)) % 4);
  const raw = atob((base64 + pad).replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from([...raw].map((c) => c.charCodeAt(0)));
}

const registration = () => navigator.serviceWorker?.getRegistration("/sw.js");

async function status(sub: PushSubscription, accountId: string) {
  return api<{ registered: boolean; enabled: boolean }>("/api/push/status", {
    method: "POST", json: { subscription: sub.toJSON(), accountId }, cache: "no-store",
  });
}

/** Permission and subscriptions belong to the browser profile, not the signed-in account. */
export async function browserPushState(accountId: string): Promise<PushState> {
  if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) return "unsupported";
  if (Notification.permission === "denied") return "denied";
  if (Notification.permission !== "granted") return "off";
  const sub = await (await registration())?.pushManager.getSubscription();
  return sub && (await status(sub, accountId)).enabled ? "on" : "off";
}

async function clearBrowserPush(reg?: ServiceWorkerRegistration, sub?: PushSubscription | null) {
  if (!reg) return;
  await Promise.allSettled([
    Promise.resolve().then(() => sub?.unsubscribe()),
    Promise.resolve().then(async () => {
      for (const item of await reg.getNotifications()) item.close();
    }),
  ]);
}

/** A browser API failure must never prevent sign-out. The server can also use its binding cookie. */
export async function signOutBrowser() {
  const timer = () => new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), 1500));
  const current = await Promise.race([
    (async () => {
      const reg = await registration();
      return { reg, sub: await reg?.pushManager.getSubscription().catch(() => null) };
    })().catch(() => undefined),
    timer(),
  ]);
  await api("/api/auth/logout", { method: "POST", json: { pushEndpoint: current?.sub?.endpoint } });
  forgetUnsent();
  await Promise.race([clearBrowserPush(current?.reg, current?.sub), timer()]);
}

/** This browser's push subscription for reminders. */
export function useBrowserPush(vapidPublicKey: string | null, accountId?: string) {
  const [state, setState] = useState<PushState>("unknown");
  const [busy, setBusy] = useState(false);
  const version = useRef(0);
  useEffect(() => {
    if (!accountId || !vapidPublicKey || busy) return;
    const refresh = async () => {
      const request = ++version.current;
      const next = await browserPushState(accountId).catch(() => "unavailable" as const);
      if (version.current === request) setState(next);
    };
    void refresh();
    window.addEventListener("focus", refresh);
    return () => {
      version.current++;
      window.removeEventListener("focus", refresh);
    };
  }, [accountId, vapidPublicKey, busy]);
  /** Asks the browser, subscribes and registers the subscription; throws when the browser says no. */
  const enable = async () => {
    if (!vapidPublicKey || !accountId) throw new Error("Browser notifications aren’t available.");
    setBusy(true);
    try {
      const perm = await Notification.requestPermission();
      if (perm !== "granted") {
        setState(perm === "denied" ? "denied" : "off");
        throw new Error("Notifications weren’t allowed for this site.");
      }
      const reg = await navigator.serviceWorker.register("/sw.js");
      await navigator.serviceWorker.ready;
      const previous = await reg.pushManager.getSubscription();
      if (previous && !(await status(previous, accountId)).registered) {
        // Never transfer a previous user's endpoint to this account.
        await clearBrowserPush(reg, previous);
      }
      const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(vapidPublicKey) });
      await api("/api/push", { method: "POST", json: { ...sub.toJSON(), accountId } });
      setState("on");
      void mutate("/api/settings");
    } finally {
      setBusy(false);
    }
  };
  const disable = async () => {
    setBusy(true);
    try {
      const reg = await registration();
      const sub = await reg?.pushManager.getSubscription();
      if (sub) {
        await api("/api/push", { method: "DELETE", json: { endpoint: sub.endpoint, accountId } });
        await clearBrowserPush(reg, sub);
      }
      setState("off");
      void mutate("/api/settings");
    } finally {
      setBusy(false);
    }
  };
  return { state, busy, enable, disable };
}
