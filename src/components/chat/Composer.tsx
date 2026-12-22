"use client";
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { ArrowUp, X } from "lucide-react";
import type { ChatMessageDTO } from "@/lib/chat-types";
import { IconButton, cn } from "@/components/ui";
import type { ApiClientError } from "@/lib/api";

const MAX = 2000;

/**
 * The message box. Enter sends on a keyboard; on touch screens Enter is a new line and the button
 * sends. Enter while an input method is composing (Chinese, Japanese, Korean) never sends.
 */
export function Composer({
  label,
  replyTo,
  onCancelReply,
  onSend,
  disabled,
}: {
  label: string;
  replyTo: ChatMessageDTO | null;
  onCancelReply: () => void;
  onSend: (body: string, replyTo: ChatMessageDTO | null) => Promise<ApiClientError | null>;
  disabled?: boolean;
}) {
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ref = useRef<HTMLTextAreaElement>(null);
  const composing = useRef(false);
  const remaining = MAX - text.length;

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
  }, [text]);

  useEffect(() => {
    if (replyTo) ref.current?.focus();
  }, [replyTo]);

  const submit = async () => {
    const body = text.trim();
    if (!body || remaining < 0 || disabled || sending) return;
    setError(null);
    setSending(true);
    try {
      const refused = await onSend(body, replyTo);
      if (refused) {
        setError(refused.message);
        return;
      }
      setText("");
      onCancelReply();
    } finally {
      setSending(false);
    }
  };

  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key !== "Enter" || e.shiftKey || e.altKey) return;
    if (composing.current || e.nativeEvent.isComposing || e.keyCode === 229) return;
    if (window.matchMedia("(pointer: coarse)").matches) return;
    e.preventDefault();
    void submit();
  };

  return (
    <form
      className="pb-3 pt-2"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      {replyTo && (
        <div className="mb-1.5 flex min-w-0 items-center gap-2 text-small text-ink-3">
          <span className="shrink-0">Replying to</span>
          <span className="max-w-[40%] shrink-0 truncate font-medium text-ink-2">{replyTo.author?.name}</span>
          <span className="min-w-0 flex-1 truncate">{replyTo.body}</span>
          <IconButton label="Cancel reply" size="sm" className="pointer-coarse:h-11 pointer-coarse:w-11" onClick={onCancelReply}>
            <X className="h-3.5 w-3.5" />
          </IconButton>
        </div>
      )}
      <div className={cn("chat-box flex items-end gap-2 rounded-panel border border-line-strong bg-surface py-1.5 pl-3 pr-1.5 transition-colors", disabled && "opacity-60")}>
        <textarea
          ref={ref}
          value={text}
          rows={1}
          disabled={disabled}
          readOnly={sending}
          aria-label={label}
          placeholder="Message"
          maxLength={MAX + 200}
          onChange={(e) => {
            setText(e.target.value);
            if (error) setError(null);
          }}
          onKeyDown={onKey}
          onCompositionStart={() => (composing.current = true)}
          onCompositionEnd={() => (composing.current = false)}
          className="max-h-[min(160px,25dvh)] min-h-[28px] min-w-0 flex-1 resize-none bg-transparent py-1 text-body-lg text-ink outline-none placeholder:text-ink-3 lg:text-body"
        />
        <IconButton type="submit" label="Send" disabled={disabled || sending || !text.trim() || remaining < 0} className="pointer-coarse:h-11 pointer-coarse:w-11 bg-action-wash text-action-ink hover:bg-action-hover hover:text-action-ink disabled:bg-subtle disabled:text-ink-3">
          <ArrowUp className="h-4 w-4" strokeWidth={2.2} />
        </IconButton>
      </div>
      {(error || remaining < 200) && (
        <div className="mt-1 flex justify-between gap-3 text-meta">
          <span role={error ? "alert" : undefined} className="text-danger">
            {error}
          </span>
          {remaining < 200 && <span className={cn("tnum", remaining < 0 ? "text-danger" : "text-ink-3")}>{remaining}</span>}
        </div>
      )}
    </form>
  );
}
