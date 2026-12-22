/** Room and request shapes for students. */
import type { ChatApplication } from "../db/schema";
import type { ChatAccessDTO, ChatRequestDTO, ChatRoomDTO } from "@/lib/chat-types";
import type { Access, RoomAccess } from "./access";
import { CHAT_RULES, CHAT_RULES_VERSION, DECLINE_REASONS, type DeclineReason } from "./constants";
import { iso, roomTermLabel } from "./util";

export function requestDTO(r: ChatApplication): ChatRequestDTO {
  const declined = r.status === "rejected";
  return {
    id: r.id,
    reference: r.reference,
    kind: r.kind === "reverify" ? "reverify" : "join",
    status: r.status as ChatRequestDTO["status"],
    displayName: r.displayName,
    section: r.section,
    createdAt: r.createdAt.toISOString(),
    decidedAt: iso(r.decidedAt),
    reason: declined ? DECLINE_REASONS[(r.rejectionReason ?? "other") as DeclineReason] ?? DECLINE_REASONS.other : null,
    note: declined ? r.rejectionNote : null,
  };
}

function accessDTO(a: Access): ChatAccessDTO {
  return {
    state: a.state,
    canRead: a.canRead,
    canPost: a.canPost,
    canRequest: a.canRequest,
    canRejoin: a.canRejoin,
    canContact: a.canContact,
    isModerator: a.isModerator,
    reapplyAt: iso(a.reapplyAt),
    declines: a.declines,
    silencedUntil: iso(a.silencedUntil),
    request: a.pending ? requestDTO(a.pending) : a.request ? requestDTO(a.request) : null,
  };
}

export function roomDTO(a: RoomAccess): ChatRoomDTO {
  const { room, institution, member } = a;
  const reader = a.canRead && !!member;
  return {
    id: room.id,
    courseCode: room.courseCode,
    courseTitle: room.courseTitle,
    termLabel: roomTermLabel(room),
    section: room.section,
    school: institution.name,
    phase: a.phase,
    endsOn: room.endsOn,
    pinnedNotice: reader ? room.pinnedNotice : null,
    pinnedAt: reader ? iso(room.pinnedAt) : null,
    verificationNote: room.verificationNote,
    access: accessDTO(a),
    me: reader
      ? {
          id: member.id,
          displayName: member.displayName,
          role: member.role === "moderator" ? "moderator" : "member",
          notificationsMuted: member.notificationsMuted,
          lastReadSeq: member.lastReadSeq,
          silencedUntil: iso(a.silencedUntil),
        }
      : null,
    lastEventSeq: reader ? room.lastEventSeq : null,
    rules: [...CHAT_RULES],
    rulesVersion: CHAT_RULES_VERSION,
  };
}

