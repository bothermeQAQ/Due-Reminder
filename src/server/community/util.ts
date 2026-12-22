import type { DB } from "../db/client";
import { chatModerationActions, type ChatInstitution, type ChatRoom } from "../db/schema";
import type { StaffRoomRef } from "@/lib/chat-types";

export const iso = (d: Date | null | undefined): string | null => (d ? d.toISOString() : null);

export function rowsOf<T>(res: unknown): T[] {
  return (res as { rows?: T[] }).rows ?? (res as T[]);
}

export function isUniqueViolation(e: unknown, constraint?: string): boolean {
  const err = e as { code?: string; constraint?: string; cause?: { code?: string; constraint?: string } };
  const code = err?.code ?? err?.cause?.code;
  if (code !== "23505") return false;
  if (!constraint) return true;
  const name = err?.constraint ?? err?.cause?.constraint;
  // Some drivers leave the constraint name out: treat an unnamed violation as a match.
  return !name || name === constraint;
}

export function roomTermLabel(room: Pick<ChatRoom, "termLabel" | "section">) {
  return room.section ? `${room.termLabel} · ${room.section}` : room.termLabel;
}

export function roomRef(room: ChatRoom, institution: Pick<ChatInstitution, "name">): StaffRoomRef {
  return { id: room.id, courseCode: room.courseCode, courseTitle: room.courseTitle, termLabel: roomTermLabel(room), school: institution.name };
}

export const roomLabel = (room: Pick<ChatRoom, "courseCode" | "termLabel" | "section">) => `${room.courseCode} · ${roomTermLabel(room)}`;

export interface ActionRecord {
  actorId: string | null;
  action: string;
  roomId?: string | null;
  targetUserId?: string | null;
  applicationId?: string | null;
  messageId?: string | null;
  reportId?: string | null;
  details?: Record<string, unknown>;
}

export async function logAction(db: DB, a: ActionRecord) {
  await db.insert(chatModerationActions).values({
    actorId: a.actorId,
    action: a.action,
    roomId: a.roomId ?? null,
    targetUserId: a.targetUserId ?? null,
    applicationId: a.applicationId ?? null,
    messageId: a.messageId ?? null,
    reportId: a.reportId ?? null,
    details: a.details ?? {},
  });
}

/** Postgres LIKE pattern for literal text. */
export const likeEscape = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);
