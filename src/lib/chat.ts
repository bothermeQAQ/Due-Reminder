/** Client helpers for class chats: message keys, links, dates and state labels. */
import { DateTime } from "luxon";
import type { ChatAccessState, ChatListItemDTO, ChatMessageDTO } from "./chat-types";

/** A key for one send, reused by its retries so the server stores it once. */
export function newClientId(): string {
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes);
  return `w${Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")}`;
}

export type BodyPart = { text: string; href?: string };

const URL_RE = /\bhttps?:\/\/[^\s<>"'`]+/gi;

/** Plain text with web links marked. Nothing else is interpreted: no markup, no HTML. */
export function linkify(body: string): BodyPart[] {
  const parts: BodyPart[] = [];
  let last = 0;
  for (const m of body.matchAll(URL_RE)) {
    const raw = m[0].replace(/[),.;:!?\]]+$/, "");
    const at = m.index ?? 0;
    if (at > last) parts.push({ text: body.slice(last, at) });
    let href: string | undefined;
    try {
      const u = new URL(raw);
      if (u.protocol === "https:" || u.protocol === "http:") href = u.toString();
    } catch {
      href = undefined;
    }
    parts.push(href ? { text: raw, href } : { text: raw });
    last = at + raw.length;
  }
  if (last < body.length) parts.push({ text: body.slice(last) });
  return parts;
}

export function dayLabel(iso: string, tz: string, now = DateTime.now().setZone(tz)): string {
  const d = DateTime.fromISO(iso, { zone: tz });
  if (d.hasSame(now, "day")) return "Today";
  if (d.hasSame(now.minus({ days: 1 }), "day")) return "Yesterday";
  return d.toFormat(d.year === now.year ? "ccc, LLL d" : "ccc, LLL d, yyyy");
}

export function timeLabel(iso: string, tz: string): string {
  return DateTime.fromISO(iso, { zone: tz }).toFormat("h:mm a");
}

export function untilLabel(iso: string, tz: string): string {
  const d = DateTime.fromISO(iso, { zone: tz });
  const now = DateTime.now().setZone(tz);
  return d.hasSame(now, "day") ? d.toFormat("h:mm a") : d.toFormat("ccc, LLL d, h:mm a");
}

/** Messages from one author within five minutes read as one block. */
export function startsGroup(prev: ChatMessageDTO | undefined, m: ChatMessageDTO, tz: string): boolean {
  if (!prev || !prev.author || !m.author || prev.author.memberId !== m.author.memberId) return true;
  if (m.replyTo) return true;
  const a = DateTime.fromISO(prev.createdAt, { zone: tz });
  const b = DateTime.fromISO(m.createdAt, { zone: tz });
  return !a.hasSame(b, "day") || b.diff(a, "minutes").minutes > 5;
}

export const STATE_LABEL: Partial<Record<ChatAccessState, string>> = {
  pending: "Requested",
  rejected: "Declined",
  reverify: "Confirm enrollment",
  email_changed: "Confirm enrollment",
  removed: "Removed",
};

export function listStatus(item: ChatListItemDTO): string | null {
  if (item.state === "member") return item.phase === "open" ? null : "Read-only";
  return STATE_LABEL[item.state] ?? null;
}
