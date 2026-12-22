/**
 * Chat messages that weren't delivered, kept for this browser tab so a refresh doesn't lose them.
 * Nothing is sent from here: a restored message waits as "Not sent" until the student retries it, with
 * the key it first had, so one that did arrive isn't posted twice. The key names the account, the chat
 * and the membership: another account, or the same student after leaving, never sees it.
 */
export interface UnsentMessage {
  clientId: string;
  body: string;
  replyToId: string | null;
}

const PREFIX = "dr-unsent:";
const MAX = 20;

const roomPrefix = (userId: string, roomId: string) => `${PREFIX}${userId}:${roomId}:`;

function store(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.sessionStorage;
  } catch {
    // Blocked storage: messages only last as long as the page.
    return null;
  }
}

function removeWhere(match: (key: string) => boolean) {
  const s = store();
  if (!s) return;
  for (const key of Array.from({ length: s.length }, (_, i) => s.key(i))) if (key?.startsWith(PREFIX) && match(key)) s.removeItem(key);
}

export function readUnsent(userId: string, roomId: string, memberId: string): UnsentMessage[] {
  try {
    const list: unknown = JSON.parse(store()?.getItem(roomPrefix(userId, roomId) + memberId) ?? "[]");
    if (!Array.isArray(list)) return [];
    return list
      .filter((m): m is UnsentMessage => !!m && typeof m.clientId === "string" && typeof m.body === "string" && (m.replyToId === null || typeof m.replyToId === "string"))
      .map(({ clientId, body, replyToId }) => ({ clientId, body, replyToId }));
  } catch {
    return [];
  }
}

export function saveUnsent(userId: string, roomId: string, memberId: string, list: UnsentMessage[]) {
  const key = roomPrefix(userId, roomId) + memberId;
  try {
    if (!list.length) store()?.removeItem(key);
    else store()?.setItem(key, JSON.stringify(list.slice(-MAX).map(({ clientId, body, replyToId }) => ({ clientId, body, replyToId }))));
  } catch {
    // Full storage: the message stays on the page.
  }
}

/** The student left, was removed or lost access. */
export const forgetRoomUnsent = (userId: string, roomId: string) => removeWhere((k) => k.startsWith(roomPrefix(userId, roomId)));

/** Everyone's on sign-out; everyone else's when `keepUserId` is signed in. */
export const forgetUnsent = (keepUserId?: string) => removeWhere((k) => !keepUserId || !k.startsWith(`${PREFIX}${keepUserId}:`));
