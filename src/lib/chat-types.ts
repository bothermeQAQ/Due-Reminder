/** Class chat API shapes, shared by the server, the web app and (mirrored in Swift) the iOS app. */

export type ChatPhase = "open" | "ended" | "closed" | "archived";

export type ChatAccessState =
  | "member"
  | "pending"
  | "rejected"
  | "none"
  | "left"
  | "removed"
  | "banned_room"
  | "banned"
  | "reverify"
  | "email_changed"
  | "ineligible"
  | "verify_email"
  | "demo"
  | "archived";

export type ChatIneligible = "demo" | "verify_email" | "no_school" | "banned";

export interface ChatRequestDTO {
  id: string;
  reference: string;
  kind: "join" | "reverify";
  status: "pending" | "approved" | "rejected" | "cancelled" | "expired";
  displayName: string;
  section: string | null;
  createdAt: string;
  decidedAt: string | null;
  /** Why it was declined, as the student sees it. */
  reason: string | null;
  note: string | null;
}

export interface ChatSelfDTO {
  id: string;
  displayName: string;
  role: "member" | "moderator";
  notificationsMuted: boolean;
  lastReadSeq: number;
  silencedUntil: string | null;
}

export interface ChatAccessDTO {
  state: ChatAccessState;
  canRead: boolean;
  canPost: boolean;
  canRequest: boolean;
  canRejoin: boolean;
  canContact: boolean;
  isModerator: boolean;
  reapplyAt: string | null;
  /** Declined requests so far; after the limit only the moderators can help. */
  declines: number;
  silencedUntil: string | null;
  request: ChatRequestDTO | null;
}

export interface ChatRoomDTO {
  section: string | null;
  id: string;
  courseCode: string;
  courseTitle: string | null;
  termLabel: string;
  school: string;
  phase: ChatPhase;
  endsOn: string;
  pinnedNotice: string | null;
  pinnedAt: string | null;
  /** How enrollment is confirmed for this course, shown while a request waits. */
  verificationNote: string | null;
  access: ChatAccessDTO;
  me: ChatSelfDTO | null;
  /** Only for readers. */
  lastEventSeq: number | null;
  rules: string[];
  rulesVersion: string;
}

export interface ChatListItemDTO {
  id: string;
  courseCode: string;
  courseTitle: string | null;
  termLabel: string;
  school: string;
  phase: ChatPhase;
  state: ChatAccessState;
  unread: number;
  muted: boolean;
  lastMessageAt: string | null;
}

export interface ChatHomeDTO {
  rooms: ChatListItemDTO[];
  /** Why the student can't ask to join chats, if they can't. */
  ineligible: ChatIneligible | null;
  /** Schools whose chats this account can find. */
  schools: string[];
  staff: boolean;
}

export interface ChatDirectoryDTO {
  rooms: ChatListItemDTO[];
  ineligible: ChatIneligible | null;
}

export interface CourseChatDTO {
  /** The chat this course is linked to, or the only one that matches it. */
  room: ChatListItemDTO | null;
  /** Other chats that match the course code and term. */
  others: ChatListItemDTO[];
  ineligible: ChatIneligible | null;
}

export type ChatMessageState = "visible" | "held" | "deleted" | "removed";

export interface ChatMessageDTO {
  id: string;
  seq: number;
  changedSeq: number;
  state: ChatMessageState;
  /** Empty once deleted or removed. */
  body: string;
  createdAt: string;
  author: { memberId: string; name: string; role: "member" | "moderator"; self: boolean } | null;
  replyTo: { id: string; name: string | null; excerpt: string | null; available: boolean } | null;
  /** Why it is held, for moderators; "review" for its author. */
  held: string | null;
  /** The sender's key, on the sender's own messages only. */
  clientId: string | null;
}

export interface ChatPageDTO {
  blockVersion: string;
  messages: ChatMessageDTO[];
  hasMore: boolean;
  lastEventSeq: number;
}

export interface ChatUpdatesDTO {
  blockVersion: string;
  messages: ChatMessageDTO[];
  lastEventSeq: number;
  /** Too much changed: reload the latest page instead of merging. */
  reset: boolean;
  room: ChatRoomDTO;
}

export interface ChatMemberDTO {
  id: string;
  name: string;
  role: "member" | "moderator";
  self: boolean;
  blocked: boolean;
  /** Moderators only. */
  silencedUntil: string | null;
}

export interface ChatBlockDTO {
  id: string;
  name: string;
  room: string | null;
  createdAt: string;
}

export interface ChatRulesDTO {
  rules: string[];
  version: string;
  reportReasons: Array<{ id: string; label: string }>;
}

// ── Staff ──

export interface StaffRoomRef {
  id: string;
  courseCode: string;
  courseTitle: string | null;
  termLabel: string;
  school: string;
}

export interface StaffOverviewDTO {
  admin: boolean;
  counts: { requests: number; reports: number; held: number };
  rooms: StaffRoomRef[];
}

export interface StaffRequestDTO {
  canReview: boolean;
  id: string;
  reference: string;
  kind: "join" | "reverify";
  status: ChatRequestDTO["status"];
  displayName: string;
  section: string | null;
  /** The verified school address the request was made from. */
  schoolEmail: string;
  /** Never expose the account’s replacement address. */
  emailChanged: boolean;
  createdAt: string;
  decidedAt: string | null;
  decidedBy: string | null;
  reason: string | null;
  note: string | null;
  room: StaffRoomRef;
  history: { requests: number; declines: number; removed: boolean; left: boolean; bannedFromRoom: boolean };
  autoCheck: { ok: boolean; detail: string } | null;
}

export interface StaffReportDTO {
  canReview: boolean;
  id: string;
  kind: "message" | "contact";
  reason: string;
  reasonLabel: string;
  note: string | null;
  status: "open" | "actioned" | "dismissed";
  createdAt: string;
  resolvedAt: string | null;
  resolutionNote: string | null;
  room: StaffRoomRef;
  message: { id: string; state: ChatMessageState | "gone"; body: string | null; createdAt: string | null } | null;
  subject: { memberId: string | null; name: string | null; status: string | null; role: string | null } | null;
  /** For a message to moderators, the sender's latest request reference. */
  reporter: { name: string | null; reference?: string | null } | null;
  /** Other open reports of the same message. */
  others: number;
}

export interface StaffHeldDTO {
  canReview: boolean;
  id: string;
  room: StaffRoomRef;
  author: { memberId: string | null; name: string | null };
  body: string;
  reason: string;
  createdAt: string;
}

export interface StaffRoomDTO {
  section: string | null;
  baseTermLabel: string;
  id: string;
  institutionId: string;
  school: string;
  courseCode: string;
  courseTitle: string | null;
  termSeason: string;
  termYear: number;
  termLabel: string;
  startsOn: string | null;
  endsOn: string;
  canvasCourseIds: string[];
  status: "open" | "closed" | "archived";
  phase: ChatPhase;
  verificationNote: string | null;
  pinnedNotice: string | null;
  members: number;
  moderators: number;
  pending: number;
  lastMessageAt: string | null;
  createdAt: string;
}

export interface StaffMemberDTO {
  id: string;
  name: string;
  email: string;
  role: "member" | "moderator";
  status: "active" | "left" | "removed" | "banned";
  verifiedVia: string;
  verifiedAt: string;
  verifiedUntil: string;
  silencedUntil: string | null;
  joinedAt: string;
  endedAt: string | null;
  endedReason: string | null;
}

export interface StaffInstitutionDTO {
  id: string;
  name: string;
  emailDomains: string[];
  schoolId: number | null;
  canvasHost: string | null;
  status: "active" | "archived";
  rooms: number;
  /** The server checks Canvas enrollment for this school. */
  canvasCheck: boolean;
}

export interface StaffBanDTO {
  id: string;
  email: string | null;
  reason: string;
  expiresAt: string | null;
  liftedAt: string | null;
  createdAt: string;
  active: boolean;
}

export interface StaffActionDTO {
  id: string;
  action: string;
  actor: string | null;
  room: string | null;
  target: string | null;
  detail: string | null;
  createdAt: string;
}
