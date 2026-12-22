import { authed } from "@/server/http";
import { CHAT_RULES, CHAT_RULES_VERSION, REPORT_REASONS } from "@/server/community/constants";
import type { ChatRulesDTO } from "@/lib/chat-types";

export const GET = authed(async (): Promise<ChatRulesDTO> => ({
  rules: [...CHAT_RULES],
  version: CHAT_RULES_VERSION,
  reportReasons: Object.entries(REPORT_REASONS).map(([id, label]) => ({ id, label })),
}));
