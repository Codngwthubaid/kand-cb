import { useEffect, useRef, useState } from "react";
import { Image as ImageIcon, MessageSquare, Send, Sparkles, Square } from "lucide-react";
import type { GenerationMode, ResponseLength } from "../../types/chat";
import { LENGTH_OPTIONS } from "../../utils/responseLength";

interface ChatInputProps {
  onSend: (text: string) => void;
  onSendImage: (text: string) => void;
  onStop: () => void;
  isGenerating: boolean;
  disabled?: boolean;
  length: ResponseLength;
  onLengthChange: (length: ResponseLength) => void;
  /** Quoted text to insert (from "ask about selection"). Consumed once. */
  pendingQuote: { id: number; text: string } | null;
  onQuoteConsumed: () => void;
}

function toBlockquote(text: string): string {
  return text
    .trim()
    .split("\n")
    .map((line) => `> ${line}`)
    .join("\n");
}

export function ChatInput({
  onSend,
  onSendImage,
  onStop,
  isGenerating,
  disabled = false,
  length,
  onLengthChange,
  pendingQuote,
  onQuoteConsumed,
}: ChatInputProps) {
  const [value, setValue] = useState("");
  const [mode, setMode] = useState<GenerationMode>("chat");
  const [appliedQuoteId, setAppliedQuoteId] = useState<number | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  // Insert quoted selection text when a new quote arrives (adjusting state
  // when props change — no effect needed for this). The append is idempotent
  // so StrictMode double-rendering can't insert the quote twice.
  if ((pendingQuote?.id ?? null) !== appliedQuoteId) {
    setAppliedQuoteId(pendingQuote?.id ?? null);
    if (pendingQuote) {
      const quoted = toBlockquote(pendingQuote.text);
      setValue((prev) => {
        const clean = prev.replace(/\s+$/, "");
        if (clean.endsWith(quoted)) return prev;
        return clean ? `${clean}\n\n${quoted}\n\n` : `${quoted}\n\n`;
      });
    }
  }

  // Consume the quote (notify parent) and focus the composer.
  useEffect(() => {
    if (!pendingQuote) return;
    onQuoteConsumed();
    textareaRef.current?.focus();
  }, [pendingQuote, onQuoteConsumed]);

  const trimmed = value.trim();
  const canSend = trimmed.length > 0 && !isGenerating && !disabled;
  const isImageMode = mode === "image";

  // Auto-grow (cap via CSS max-height).
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
  }, [value]);

  const submit = (): void => {
    if (!canSend) return;
    if (isImageMode) onSendImage(trimmed);
    else onSend(trimmed);
    setValue("");
    requestAnimationFrame(() => textareaRef.current?.focus());
  };

  return (
    <div className="composer-wrap">
      <form
        className="composer"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <label htmlFor="chat-input" className="sr-only">
          {isImageMode
            ? "Describe the image you want to create. Press Enter to generate, Shift plus Enter for a new line."
            : "Type your message. Press Enter to send, Shift plus Enter for a new line."}
        </label>
        <textarea
          id="chat-input"
          ref={textareaRef}
          className="composer-textarea"
          placeholder={isImageMode ? "Describe the image you want to create…" : "Ask anything…"}
          rows={1}
          value={value}
          disabled={disabled}
          maxLength={isImageMode ? 2048 : undefined}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              submit();
            }
          }}
        />
        {isGenerating ? (
          <button
            type="button"
            className="btn btn-danger send-btn"
            onClick={onStop}
            aria-label="Stop generating"
            title="Stop generating"
          >
            <Square size={15} aria-hidden="true" />
            <span>Stop</span>
          </button>
        ) : (
          <button
            type="submit"
            className={`btn btn-primary send-btn${isImageMode ? " image-send-btn" : ""}`}
            disabled={!canSend}
            aria-label={isImageMode ? "Create image" : "Send message"}
            title={isImageMode ? "Create image" : "Send message"}
          >
            {isImageMode ? (
              <Sparkles size={15} aria-hidden="true" />
            ) : (
              <Send size={15} aria-hidden="true" />
            )}
            <span>{isImageMode ? "Create" : "Send"}</span>
          </button>
        )}
        <div className="composer-footer">
          <div className="composer-tools">
            <div className="segmented mode-seg" role="radiogroup" aria-label="Creation mode">
              <button
                type="button"
                role="radio"
                aria-checked={!isImageMode}
                className={`segmented-btn${!isImageMode ? " active" : ""}`}
                onClick={() => setMode("chat")}
                disabled={isGenerating}
                title="Chat with AI"
              >
                <MessageSquare size={13} aria-hidden="true" />
                <span>Chat</span>
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={isImageMode}
                className={`segmented-btn${isImageMode ? " active" : ""}`}
                onClick={() => setMode("image")}
                disabled={isGenerating}
                title="Create an AI image"
              >
                <ImageIcon size={13} aria-hidden="true" />
                <span>Image</span>
              </button>
            </div>
            {!isImageMode && (
              <div className="segmented length-seg" role="radiogroup" aria-label="Answer length">
                {LENGTH_OPTIONS.map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    role="radio"
                    aria-checked={length === opt.value}
                    className={`segmented-btn${length === opt.value ? " active" : ""}`}
                    onClick={() => onLengthChange(opt.value)}
                    disabled={isGenerating}
                    title={opt.hint}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            )}
          </div>
          <span className="composer-hint">
            {isImageMode
              ? "Creates a 1024×1024 image · saved to this chat"
              : "Enter to send · Shift+Enter for a new line"}
          </span>
        </div>
      </form>
    </div>
  );
}
