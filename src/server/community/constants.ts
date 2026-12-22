/**
 * Class chat policy in one place: rules, limits and the reasons staff and students choose from.
 * Web and iOS read the rules from the server, so both show the same text.
 */

/** Bump when the rules change: students accept the current version with every request. */
export const CHAT_RULES_VERSION = "class-chat-rules-v1";

export const CHAT_RULES = [
  "For students taking this course.",
  "No paid help, answer selling or exam content.",
  "No harassment, threats or hate.",
  "Keep passwords, calendar links, ID numbers and grades private.",
  "Confirm date changes in official course sources.",
  "Moderators may remove messages and members.",
] as const;

export const LIMITS = {
  messageMax: 2000,
  displayNameMin: 2,
  displayNameMax: 32,
  sectionMax: 24,
  noteMax: 500,
  reasonNoteMax: 300,
  pinnedMax: 280,
  verificationNoteMax: 300,
  historyPage: 50,
  updatesMax: 200,
  searchMax: 30,
} as const;

/** A room turns read-only this many days after its last day of term. */
export const READ_ONLY_AFTER_DAYS = 7;
/** After a declined request, a new one can be sent after this long; after this many, only staff can help. */
export const REAPPLY_AFTER_HOURS = 24;
export const MAX_DECLINES = 3;
/** Distinct open reports that hide a message until a moderator looks at it. */
export const REPORT_HOLD_THRESHOLD = 3;
/** Moderation evidence (reported text, removed text) is wiped this long after it was handled. */
export const EVIDENCE_RETENTION_DAYS = 180;
/** Messages are deleted this long after the room's term ended. */
export const MESSAGE_RETENTION_DAYS = 365;

export { TERM_SEASONS, SEASON_LABELS, DECLINE_REASONS, type TermSeason, type DeclineReason } from "@/lib/chat-policy";

export const REPORT_REASONS = {
  cheating: "Paid help or cheating",
  harassment: "Harassment or hate",
  spam: "Spam, scam or phishing",
  impersonation: "Impersonation",
  private_info: "Private information",
  other: "Something else",
} as const;
export type ReportReason = keyof typeof REPORT_REASONS;

/** Why the filter held a message, as staff see it. */
export const HOLD_REASONS: Record<string, string> = {
  possible_cheating: "Mentions payment for coursework",
  payment_link: "Payment link",
  group_invite: "Invite to another group",
  contact_details: "Phone number",
  threat: "Possible threat",
  cross_posting: "Same text in several chats",
  reports: `Reported by ${REPORT_HOLD_THRESHOLD} members`,
};
