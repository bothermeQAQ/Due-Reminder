"use client";
/** One foreground reader. History has its own cursor, independent of live releases and removals. */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { mutate } from "swr";
import { api, ApiClientError } from "@/lib/api";
import type { ChatMessageDTO, ChatPageDTO, ChatRoomDTO, ChatUpdatesDTO } from "@/lib/chat-types";
import { newClientId } from "@/lib/chat";
import { forgetRoomUnsent, readUnsent, saveUnsent } from "@/lib/chat-unsent";

export interface LocalMessage {
  clientId: string;
  body: string;
  replyToId: string | null;
  status: "sending" | "failed";
  error?: string;
}

const FAST = 3_000;
const SLOW = 10_000;
const WAITING = 20_000;
const IDLE_AFTER = 120_000;
const MAX_BACKOFF = 30_000;
const accessError = (e: unknown) => e instanceof ApiClientError && [401, 403, 404].includes(e.status);

function refreshCounts() {
  void mutate("/api/summary");
  void mutate("/api/chats");
}

export function useChatRoom(roomId: string, userId: string) {
  const base = `/api/chats/${roomId}`;
  const [room, setRoomState] = useState<ChatRoomDTO | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [byId, setById] = useState<Map<string, ChatMessageDTO>>(() => new Map());
  const [hasMore, setHasMore] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [olderError, setOlderError] = useState<unknown>(null);
  const [local, setLocal] = useState<LocalMessage[]>([]);
  const [offline, setOffline] = useState(false);
  const [dividerSeq, setDividerSeq] = useState<number | null>(null);
  const [revision, setRevision] = useState(0);
  const [view, setView] = useState(0);
  const current = useRef<ChatRoomDTO | null>(null);
  const lastSeq = useRef<number | null>(null);
  const before = useRef<number | null>(null);
  const blockVersion = useRef<string | null>(null);
  const generation = useRef(0);
  const poll = useRef<AbortController | null>(null);
  const history = useRef<AbortController | null>(null);
  const lastActivity = useRef(0);
  const readSent = useRef(0);

  // Unsent messages, on the page and in this tab's storage together.
  const unsent = useRef<LocalMessage[]>([]);
  const updateLocal = useCallback((change: (prev: LocalMessage[]) => LocalMessage[]) => {
    unsent.current = change(unsent.current);
    setLocal(unsent.current);
    const memberId = current.current?.me?.id;
    if (memberId) saveUnsent(userId, roomId, memberId, unsent.current);
  }, [roomId, userId]);

  const clearHistory = useCallback(() => {
    history.current?.abort();
    history.current = null;
    generation.current++;
    lastSeq.current = before.current = blockVersion.current = null;
    readSent.current = 0;
    setById(new Map());
    setLoaded(false);
    setHasMore(false);
    setLoadingOlder(false);
    setOlderError(null);
    setDividerSeq(null);
    setView((v) => v + 1);
  }, []);

  // A membership or role change invalidates visible messages, queued sends and modal content.
  const acceptRoom = useCallback((next: ChatRoomDTO | null) => {
    const prev = current.current;
    if (prev?.me?.id !== next?.me?.id || prev?.access.isModerator !== next?.access.isModerator || prev?.access.canRead !== next?.access.canRead) {
      clearHistory();
      const memberId = next?.access.canRead ? next.me?.id : undefined;
      if (!memberId) forgetRoomUnsent(userId, roomId);
      // Left over from before a refresh, or a send the refresh cut short: only the student sends it again.
      unsent.current = memberId ? readUnsent(userId, roomId, memberId).map((m) => ({ ...m, status: "failed", error: "Not sent" })) : [];
      setLocal(unsent.current);
    }
    if (prev && (prev.access.state !== next?.access.state || prev.me?.notificationsMuted !== next?.me?.notificationsMuted)) refreshCounts();
    current.current = next;
    setRoomState(next);
    setError(null);
  }, [clearHistory, roomId, userId]);

  // An action wins over an older GET, even when it finishes after a leave, block or cancellation.
  const setRoom = useCallback((next: ChatRoomDTO) => {
    poll.current?.abort();
    acceptRoom(next);
    setRevision((n) => n + 1);
  }, [acceptRoom]);

  const reload = useCallback(() => {
    poll.current?.abort();
    clearHistory();
    refreshCounts();
    setRevision((n) => n + 1);
  }, [clearHistory]);

  const denyAccess = useCallback((e: unknown) => {
    poll.current?.abort();
    acceptRoom(null);
    setError(e);
    setRevision((n) => n + 1);
  }, [acceptRoom]);

  const merge = useCallback((list: ChatMessageDTO[]) => {
    if (!list.length) return;
    setById((prev) => {
      const next = new Map(prev);
      for (const m of list) {
        // Keep tombstones: a delayed page or send receipt must not resurrect deleted text.
        const known = next.get(m.id);
        if (!known || known.changedSeq <= m.changedSeq) next.set(m.id, m);
      }
      return next;
    });
    const mine = new Set(list.map((m) => m.clientId).filter(Boolean));
    if (mine.size) updateLocal((prev) => prev.filter((l) => !mine.has(l.clientId)));
  }, [updateLocal]);

  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    let failures = 0;
    const schedule = (delay: number) => {
      clearTimeout(timer);
      if (!stopped && !document.hidden) timer = setTimeout(tick, delay);
    };
    const tick = async () => {
      if (stopped || document.hidden || poll.current) return;
      const controller = new AbortController();
      const { signal } = controller;
      poll.current = controller;
      let delay = FAST;
      try {
        // One serial chain: never ask for updates before the first snapshot has succeeded.
        if (!current.current?.access.canRead) {
          const next = await api<ChatRoomDTO>(base, { signal });
          if (signal.aborted) return;
          acceptRoom(next);
        } else if (lastSeq.current !== null) {
          const data = await api<ChatUpdatesDTO>(`${base}/updates?since=${lastSeq.current}`, { signal });
          if (signal.aborted) return;
          acceptRoom(data.room);
          if (data.room.access.canRead && lastSeq.current !== null) {
            if (data.reset || data.blockVersion !== blockVersion.current) clearHistory();
            else {
              merge(data.messages);
              lastSeq.current = data.lastEventSeq;
            }
          }
        }
        if (current.current?.access.canRead && lastSeq.current === null) {
          const page = await api<ChatPageDTO>(`${base}/messages`, { signal });
          if (signal.aborted) return;
          setDividerSeq(current.current.me?.lastReadSeq ?? 0);
          merge(page.messages);
          before.current = page.messages[0]?.seq ?? null;
          setHasMore(page.hasMore && before.current !== null);
          lastSeq.current = page.lastEventSeq;
          blockVersion.current = page.blockVersion;
          setLoaded(true);
        }
        failures = 0;
        setOffline(false);
        setError(null);
        if (!current.current?.access.canRead) delay = WAITING;
        else if (Date.now() - lastActivity.current > IDLE_AFTER) delay = SLOW;
      } catch (e) {
        if (signal.aborted) return;
        failures++;
        if (accessError(e)) {
          forgetRoomUnsent(userId, roomId);
          acceptRoom(null);
          setError(e);
        } else {
          setOffline(true);
          if (lastSeq.current === null) setError(e);
        }
        delay = Math.min(MAX_BACKOFF, FAST * 2 ** failures);
      } finally {
        if (poll.current === controller) poll.current = null;
        if (!signal.aborted) schedule(delay);
      }
    };
    const wake = () => {
      if (document.hidden) {
        poll.current?.abort();
        poll.current = null;
        clearTimeout(timer);
      } else {
        lastActivity.current = Date.now();
        schedule(0);
      }
    };
    const active = () => {
      const idle = Date.now() - lastActivity.current > IDLE_AFTER;
      lastActivity.current = Date.now();
      if (idle) schedule(0);
    };
    document.addEventListener("visibilitychange", wake);
    window.addEventListener("online", wake);
    window.addEventListener("focus", wake);
    window.addEventListener("pointerdown", active);
    window.addEventListener("keydown", active);
    wake();
    return () => {
      stopped = true;
      clearTimeout(timer);
      poll.current?.abort();
      poll.current = null;
      document.removeEventListener("visibilitychange", wake);
      window.removeEventListener("online", wake);
      window.removeEventListener("focus", wake);
      window.removeEventListener("pointerdown", active);
      window.removeEventListener("keydown", active);
    };
  }, [base, revision, acceptRoom, merge, clearHistory, roomId, userId]);

  useEffect(() => () => {
    history.current?.abort();
    generation.current++;
  }, []);

  const messages = useMemo(() => {
    const visible: ChatMessageDTO[] = [];
    for (const m of byId.values()) {
      if (m.state === "deleted" || m.state === "removed") continue;
      const target = m.replyTo && byId.get(m.replyTo.id);
      if (m.replyTo && target && target.state !== "visible") {
        visible.push({ ...m, replyTo: { id: m.replyTo.id, available: false, name: null, excerpt: null } });
      } else visible.push(m);
    }
    return visible.sort((a, b) => a.seq - b.seq);
  }, [byId]);

  const loadOlder = useCallback(async () => {
    if (history.current || !hasMore || before.current === null || !current.current?.access.canRead) return;
    const controller = new AbortController();
    history.current = controller;
    setLoadingOlder(true);
    setOlderError(null);
    try {
      const page = await api<ChatPageDTO>(`${base}/messages?before=${before.current}`, { signal: controller.signal });
      if (controller.signal.aborted) return;
      if (page.blockVersion !== blockVersion.current) return reload();
      merge(page.messages);
      before.current = page.messages[0]?.seq ?? null;
      setHasMore(page.hasMore && before.current !== null);
    } catch (e) {
      if (controller.signal.aborted) return;
      if (accessError(e)) denyAccess(e);
      else setOlderError(e);
    } finally {
      if (history.current === controller) {
        history.current = null;
        setLoadingOlder(false);
      }
    }
  }, [base, hasMore, merge, denyAccess, reload]);

  const post = useCallback(async (item: LocalMessage, retry = false) => {
    if (!current.current?.access.canPost) return new ApiClientError("This chat is read-only.", 403);
    const owner = current.current.me?.id;
    const epoch = generation.current;
    lastActivity.current = Date.now();
    try {
      const m = await api<ChatMessageDTO>(`${base}/messages`, { method: "POST", json: { body: item.body, clientId: item.clientId, replyToId: item.replyToId } });
      if (owner !== current.current?.me?.id) return null;
      if (epoch === generation.current) merge([m]);
      updateLocal((prev) => prev.filter((l) => l.clientId !== item.clientId));
      return null;
    } catch (e) {
      if (owner !== current.current?.me?.id) return null;
      if (accessError(e)) denyAccess(e);
      const rejected = e instanceof ApiClientError && e.status >= 400 && e.status < 500 && e.status !== 408 && e.status !== 429;
      if (rejected && !retry) {
        updateLocal((prev) => prev.filter((l) => l.clientId !== item.clientId));
        return e;
      }
      updateLocal((prev) => prev.map((l) => l.clientId === item.clientId ? { ...l, status: "failed", error: e instanceof ApiClientError ? e.message : "Not sent" } : l));
      return null;
    }
  }, [base, merge, denyAccess, updateLocal]);

  const send = useCallback((body: string, replyTo: ChatMessageDTO | null) => {
    const item: LocalMessage = { clientId: newClientId(), body, replyToId: replyTo?.id ?? null, status: "sending" };
    updateLocal((prev) => [...prev, item]);
    return post(item);
  }, [post, updateLocal]);

  const retry = useCallback((clientId: string) => {
    const item = local.find((l) => l.clientId === clientId);
    if (!item || item.status !== "failed" || !current.current?.access.canPost) return;
    updateLocal((prev) => prev.map((l) => l.clientId === clientId ? { ...l, status: "sending", error: undefined } : l));
    void post(item, true);
  }, [local, post, updateLocal]);

  const discard = useCallback((clientId: string) => updateLocal((prev) => prev.filter((l) => l.clientId !== clientId)), [updateLocal]);

  const markRead = useCallback(async () => {
    const upTo = lastSeq.current;
    const me = current.current?.me;
    if (!me || upTo === null || upTo <= Math.max(me.lastReadSeq, readSent.current)) return;
    const epoch = generation.current;
    readSent.current = upTo;
    try {
      await api(`${base}/read`, { method: "POST", json: { seq: upTo } });
      refreshCounts();
    } catch (e) {
      if (epoch !== generation.current) return;
      if (readSent.current === upTo) readSent.current = 0;
      if (accessError(e)) denyAccess(e);
    }
  }, [base, denyAccess]);

  const removeMessage = useCallback(async (id: string) => {
    const epoch = generation.current;
    await api(`${base}/messages/${id}`, { method: "DELETE" });
    if (epoch !== generation.current) return;
    setById((prev) => {
      const m = prev.get(id);
      if (!m) return prev;
      const next = new Map(prev);
      next.set(id, { ...m, state: "removed", body: "", replyTo: null, author: null, changedSeq: Number.MAX_SAFE_INTEGER });
      return next;
    });
  }, [base]);

  return { room, setRoom, error, messages, local, hasMore, loaded, loadingOlder, olderError, offline, dividerSeq, loadOlder, send, retry, discard, markRead, removeMessage, reload, view };
}

export type ChatRoomState = ReturnType<typeof useChatRoom>;
