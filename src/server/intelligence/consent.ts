import { AI_NOTICE } from "@/lib/types";

/**
 * Permission to send course material to the AI service. It counts only when the student gave it under the
 * current notice: 1.2 adds what AI finds straight to the student's tasks, so permission given before that
 * is asked for again. Until then nothing goes to the AI service. A student who said no isn't asked again.
 */
export { AI_NOTICE };
/** The notice 1.0 and 1.1 apps send. */
export const EARLIER_AI_NOTICES = ["gemini-v1"] as const;

interface AiSettings {
  allowAiProcessing: boolean;
  allowAiForGmail?: boolean;
  aiNotice: string | null;
  aiDecisionAt: Date | null;
}

export function aiAllowed(s: AiSettings | null | undefined): boolean {
  return !!s && s.allowAiProcessing && s.aiNotice === AI_NOTICE;
}

export function aiAllowedForEmail(s: AiSettings | null | undefined): boolean {
  return aiAllowed(s) && !!s!.allowAiForGmail;
}

/** No answer yet, or a yes to an earlier notice: the student is asked, on whichever device they use next. */
export function aiNeedsAnswer(s: AiSettings): boolean {
  return !s.aiDecisionAt || (s.allowAiProcessing && s.aiNotice !== AI_NOTICE);
}
