"use client";

import { useState, type ReactNode } from "react";
import { Button, ErrorText } from "@/components/ui";
import { api } from "@/lib/api";
import { AI_NOTICE, type SettingsDTO } from "@/lib/types";

/**
 * Asked before any AI processing, and again of anyone who said yes to an earlier notice (the server reports
 * them as undecided). One answer counts on every device. The provider is named in the privacy policy, not here.
 */
export function GeminiConsent({ settings, children }: { settings: SettingsDTO; children: ReactNode }) {
  const [answered, setAnswered] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  if (answered || settings.aiDecisionAt || settings.allowAiProcessing || settings.user.isDemo || !settings.capabilities.aiConfigured) return children;
  async function choose(allow: boolean) {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await api("/api/settings", { method: "PATCH", json: { allowAiProcessing: allow, aiConsentNotice: AI_NOTICE } });
      setAnswered(true);
    } catch (e) {
      setError(e);
    } finally { setBusy(false); }
  }
  return <main className="mx-auto max-w-lg space-y-5 px-6 py-12">
    <h1 className="text-[30px] font-semibold">Use AI to find deadlines?</h1>
    <p>With your permission, Due Reminder sends syllabus and public course page text, course and term details, and your time zone to a third-party AI service, and adds the deadlines it finds to your tasks.</p>
    <p className="text-small text-ink-2">Email requires separate permission. You can change your choice in Settings. <a className="underline" href="/privacy">Privacy policy</a></p>
    <ErrorText error={error} />
    <div className="flex flex-wrap gap-3">
      <Button variant="primary" disabled={busy} onClick={() => choose(true)}>Allow AI</Button>
      <Button disabled={busy} onClick={() => choose(false)}>Continue without AI</Button>
    </div>
  </main>;
}
