"use client";
import { Fragment, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { ArrowDown, MoreHorizontal } from "lucide-react";
import type { ChatMessageDTO } from "@/lib/chat-types";
import { dayLabel, linkify, startsGroup, timeLabel } from "@/lib/chat";
import { Button, ErrorText, IconButton, Menu, Spinner, cn, type MenuItem } from "@/components/ui";
import type { ChatRoomState, LocalMessage } from "./useChatRoom";

export interface MessageActions {
  reply: (m: ChatMessageDTO) => void;
  copy: (m: ChatMessageDTO) => void;
  report: (m: ChatMessageDTO) => void;
  block: (m: ChatMessageDTO) => void;
  remove: (m: ChatMessageDTO) => void;
  release: (m: ChatMessageDTO) => void;
}

function Body({ text }: { text: string }) {
  return (
    <p className="whitespace-pre-wrap text-body-lg text-ink [overflow-wrap:anywhere] lg:text-body">
      {linkify(text).map((p, i) =>
        p.href ? (
          <a key={i} href={p.href} target="_blank" rel="noopener noreferrer nofollow ugc" className="text-accent-text underline decoration-1 underline-offset-2 hover:decoration-2">
            {p.text}
          </a>
        ) : (
          <Fragment key={i}>{p.text}</Fragment>
        ),
      )}
    </p>
  );
}

function Quote({ m }: { m: ChatMessageDTO }) {
  if (!m.replyTo) return null;
  return (
    <p className="mb-0.5 flex min-w-0 items-baseline gap-1.5 border-l-2 border-line-strong pl-2 text-small text-ink-3">
      {m.replyTo.available ? (
        <>
          <span className="max-w-[50%] shrink-0 truncate font-medium text-ink-2">{m.replyTo.name}</span>
          <span className="truncate">{m.replyTo.excerpt}</span>
        </>
      ) : (
        <span>Message unavailable</span>
      )}
    </p>
  );
}

function Row({ m, first, tz, moderator, canPost, actions }: { m: ChatMessageDTO; first: boolean; tz: string; moderator: boolean; canPost: boolean; actions: MessageActions }) {
  const own = !!m.author?.self;
  const items: Array<MenuItem | "divider"> = [];
  if (canPost && m.state === "visible") items.push({ label: "Reply", onSelect: () => actions.reply(m) });
  items.push({ label: "Copy text", onSelect: () => actions.copy(m) });
  if (!own && m.state === "visible") {
    items.push("divider", { label: "Report…", onSelect: () => actions.report(m) });
    if (m.author) items.push({ label: `Block ${m.author.name}`, onSelect: () => actions.block(m) });
  }
  if (own || moderator) items.push("divider", { label: own ? "Delete" : "Remove", danger: true, onSelect: () => actions.remove(m) });
  return (
    <li className={cn("group relative -mx-2 pointer-coarse:min-h-11 rounded-control px-2 hover:bg-subtle/60 focus-within:bg-subtle/60", first ? "mt-3 pt-1.5" : "")} aria-label={first ? undefined : `${m.author?.name ?? ""}, ${timeLabel(m.createdAt, tz)}`}>
      {first && (
        <p className="flex items-baseline gap-2 pr-8 pointer-coarse:pr-11">
          <span className="truncate text-small font-semibold text-ink">{m.author?.name}</span>
          {m.author?.role === "moderator" && <span className="text-meta font-medium text-accent-text">Moderator</span>}
          <time dateTime={m.createdAt} className="shrink-0 text-meta text-ink-3 tnum">
            {timeLabel(m.createdAt, tz)}
          </time>
        </p>
      )}
      <div className="py-0.5 pr-8 pointer-coarse:pr-11">
        <Quote m={m} />
        <Body text={m.body} />
        {m.state === "held" && (
          <div className="mt-1 flex flex-wrap items-center gap-2 text-meta">
            <span className="font-medium text-warn">{m.held === "review" ? "Waiting for review" : `Held · ${m.held}`}</span>
            {moderator && !own && (
              <>
                <Button size="sm" variant="ghost" onClick={() => actions.release(m)}>
                  Release
                </Button>
                <Button size="sm" variant="ghost" className="text-danger" onClick={() => actions.remove(m)}>
                  Remove
                </Button>
              </>
            )}
          </div>
        )}
      </div>
      <div className={cn("absolute right-1 pointer-coarse:top-0 opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100 pointer-coarse:opacity-100", first ? "top-1.5" : "top-0")}>
        <Menu
          label="Message actions"
          items={items}
          trigger={(p) => (
            <IconButton className="pointer-coarse:h-11 pointer-coarse:w-11" label={own ? "Actions for your message" : `Actions for ${m.author?.name ?? "this"}’s message`} size="sm" {...p}>
              <MoreHorizontal className="h-4 w-4" />
            </IconButton>
          )}
        />
      </div>
    </li>
  );
}

function Pending({ l, replyTo, onRetry, onDiscard }: { l: LocalMessage; replyTo?: ChatMessageDTO; onRetry?: () => void; onDiscard: () => void }) {
  return (
    <li className="-mx-2 px-2 py-0.5">
      {replyTo && (
        <p className="mb-0.5 flex min-w-0 items-baseline gap-1.5 border-l-2 border-line-strong pl-2 text-small text-ink-3">
          <span className="max-w-[50%] shrink-0 truncate font-medium text-ink-2">{replyTo.author?.name}</span>
          <span className="truncate">{replyTo.body}</span>
        </p>
      )}
      <p className={cn("whitespace-pre-wrap text-body-lg [overflow-wrap:anywhere] lg:text-body", l.status === "failed" ? "text-ink-2" : "text-ink-3")}>{l.body}</p>
      {l.status === "sending" ? (
        <p className="text-meta text-ink-3">Sending…</p>
      ) : (
        <p className="flex flex-wrap items-center gap-2 text-meta text-danger [overflow-wrap:anywhere]" role="alert">
          {l.error || "Not sent"}
          {onRetry && <button type="button" className="font-semibold hover:underline pointer-coarse:h-11 pointer-coarse:px-2" onClick={onRetry}>
            Retry
          </button>}
          <button type="button" className="text-ink-3 hover:underline pointer-coarse:h-11 pointer-coarse:px-2" onClick={onDiscard}>
            Delete
          </button>
        </p>
      )}
    </li>
  );
}

/** Messages, newest at the bottom. Keeps the reader's place when older messages load or new ones arrive. */
export function MessageList({ chat, tz, actions }: { chat: ChatRoomState; tz: string; actions: MessageActions }) {
  const { messages, local, hasMore, loadingOlder, olderError, loaded, dividerSeq, room, loadOlder: fetchOlder } = chat;
  const box = useRef<HTMLDivElement>(null);
  const top = useRef<HTMLDivElement>(null);
  const [atBottom, setAtBottom] = useState(true);
  const [unseen, setUnseen] = useState(0);
  const anchor = useRef<{ height: number; top: number; first: number } | null>(null);
  const placed = useRef(false);
  const newest = useRef(0);
  const lastSeq = messages[messages.length - 1]?.seq ?? 0;
  const firstSeq = messages[0]?.seq ?? 0;
  const moderator = !!room?.access.isModerator;
  const canPost = !!room?.access.canPost;
  const firstNew = dividerSeq === null ? undefined : messages.find((m) => m.seq > dividerSeq && !m.author?.self);

  const toBottom = useCallback((smooth = false) => {
    const el = box.current;
    if (!el) return;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    el.scrollTo({ top: el.scrollHeight, behavior: smooth && !reduce ? "smooth" : "auto" });
  }, []);

  const loadOlder = useCallback(() => {
    const el = box.current;
    if (el) anchor.current = { height: el.scrollHeight, top: el.scrollTop, first: firstSeq };
    void fetchOlder();
  }, [fetchOlder, firstSeq]);

  // First paint: open at the first unread message, or at the end.
  useLayoutEffect(() => {
    if (!loaded || placed.current) return;
    placed.current = true;
    const el = box.current;
    const target = firstNew ? el?.querySelector<HTMLElement>("[data-new-divider]") : null;
    if (el && target) el.scrollTop = Math.max(0, target.offsetTop - 48);
    else toBottom();
    newest.current = lastSeq;
  }, [loaded, firstNew, lastSeq, toBottom]);

  // Older messages above: keep what the reader was looking at in place.
  useLayoutEffect(() => {
    const a = anchor.current;
    const el = box.current;
    if (!a || !el || loadingOlder) return;
    if (firstSeq < a.first) el.scrollTop = el.scrollHeight - a.height + a.top;
    anchor.current = null;
  }, [firstSeq, loadingOlder]);

  // New messages below: follow them only if the reader is already at the end.
  useLayoutEffect(() => {
    if (!placed.current) return;
    const previous = newest.current;
    newest.current = Math.max(lastSeq, previous);
    if (local.some((l) => l.status === "sending") || (lastSeq > previous && (atBottom || messages.at(-1)?.author?.self))) toBottom(true);
    else if (lastSeq > previous) {
      const count = messages.filter((m) => m.seq > previous).length;
      setUnseen((n) => n + count);
    }
  }, [lastSeq, local, messages, atBottom, toBottom]);

  useEffect(() => {
    const el = box.current;
    if (!el || !loaded) return;
    // Opening at the first unread message is not the same as reaching the bottom.
    const bottom = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
    if (bottom !== atBottom) setAtBottom(bottom);
    if (bottom && !document.hidden && document.hasFocus()) void chat.markRead();
  }, [atBottom, loaded, chat]);

  useEffect(() => {
    const el = box.current;
    if (!el || !loaded || !atBottom) return;
    const resize = new ResizeObserver(() => toBottom());
    resize.observe(el);
    return () => resize.disconnect();
  }, [loaded, atBottom, toBottom]);

  useEffect(() => {
    const el = top.current;
    if (!el || !box.current || olderError || loadingOlder || !hasMore) return;
    const io = new IntersectionObserver((entries) => entries[0]?.isIntersecting && loadOlder(), { root: box.current, rootMargin: "200px 0px 0px 0px" });
    io.observe(el);
    return () => io.disconnect();
  }, [hasMore, olderError, loadingOlder, loadOlder]);

  const onScroll = () => {
    const el = box.current;
    if (!el) return;
    const bottom = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
    if (bottom !== atBottom) setAtBottom(bottom);
    if (bottom && unseen) setUnseen(0);
  };

  return (
    <div className="relative min-h-0 flex-1">
      <div ref={box} onScroll={onScroll} className="scroll-quiet -mx-2 h-full overflow-y-auto overflow-x-hidden overscroll-contain px-2" tabIndex={-1}>
        <div ref={top} aria-hidden className="h-px" />
        <ErrorText error={olderError} className="text-center" />
        {hasMore && (
          <div className="flex justify-center py-2">
            <Button size="sm" variant="ghost" onClick={loadOlder} loading={loadingOlder} className="pointer-coarse:h-11">
              Earlier messages
            </Button>
          </div>
        )}
        {!loaded && chat.error != null && (
          <div className="py-12 text-center">
            <ErrorText error={chat.error} />
            <Button variant="ghost" onClick={chat.reload}>Retry</Button>
          </div>
        )}
        {!loaded && !chat.error && (
          <div className="flex h-full items-center justify-center text-ink-3" aria-busy aria-label="Loading">
            <Spinner />
          </div>
        )}
        {loaded && !messages.length && !local.length && <p className="py-16 text-center text-body text-ink-3">No messages yet</p>}
        <ol role="log" aria-label="Messages" aria-live="polite" className="pb-3">
          {messages.map((m, i) => {
            const day = dayLabel(m.createdAt, tz);
            const newDay = i === 0 || day !== dayLabel(messages[i - 1].createdAt, tz);
            const first = newDay || m === firstNew || startsGroup(messages[i - 1], m, tz);
            return (
              <Fragment key={m.id}>
                {newDay && (
                  <li aria-hidden={false} className="flex items-center gap-3 pb-1 pt-4">
                    <span className="h-px flex-1 bg-line" />
                    <span className="text-meta font-medium text-ink-3">{day}</span>
                    <span className="h-px flex-1 bg-line" />
                  </li>
                )}
                {m === firstNew && (
                  <li data-new-divider className="flex items-center gap-3 pt-3">
                    <span className="h-px flex-1 bg-accent/40" />
                    <span className="text-meta font-semibold text-accent-text">New</span>
                    <span className="h-px flex-1 bg-accent/40" />
                  </li>
                )}
                <Row m={m} first={first} tz={tz} moderator={moderator} canPost={canPost} actions={actions} />
              </Fragment>
            );
          })}
          {local.map((l) => (
            <Pending
              key={l.clientId}
              l={l}
              replyTo={messages.find((m) => m.id === l.replyToId && m.state === "visible")}
              onRetry={canPost ? () => chat.retry(l.clientId) : undefined}
              onDiscard={() => chat.discard(l.clientId)}
            />
          ))}
        </ol>
      </div>
      {!atBottom && (
        <button
          type="button"
          onClick={() => {
            setUnseen(0);
            toBottom(true);
          }}
          className="anim-fade absolute pointer-coarse:h-11 bottom-3 left-1/2 inline-flex h-8 -translate-x-1/2 items-center gap-1.5 rounded-full border border-line bg-surface px-3 text-small font-medium text-ink shadow-pop"
        >
          <ArrowDown className="h-3.5 w-3.5" aria-hidden />
          {unseen ? `${unseen} new` : "Latest"}
        </button>
      )}
    </div>
  );
}
