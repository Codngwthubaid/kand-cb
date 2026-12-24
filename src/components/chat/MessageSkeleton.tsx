import { Bot, Image as ImageIcon } from "lucide-react";
import type { GenerationMode } from "../../types/chat";

/** Animated AI placeholder shown while a text response or image generates. */
export function MessageSkeleton({ mode = "chat" }: { mode?: GenerationMode }) {
  const isImage = mode === "image";

  return (
    <div
      className="message-row ai"
      role="status"
      aria-live="polite"
      aria-label={isImage ? "AI is creating an image" : "AI is generating a response"}
    >
      <div className="avatar avatar-ai" aria-hidden="true">
        <Bot size={18} />
      </div>
      <div
        className={`bubble bubble-ai skeleton-bubble${isImage ? " skeleton-image-bubble" : ""}`}
        aria-hidden="true"
      >
        {isImage ? (
          <div className="skeleton-image-placeholder">
            <ImageIcon size={26} aria-hidden="true" />
            <span>Creating your image…</span>
          </div>
        ) : (
          <>
            <div className="skeleton-line" style={{ width: "92%" }} />
            <div className="skeleton-line" style={{ width: "68%" }} />
            <div className="skeleton-line" style={{ width: "82%" }} />
            <div className="skeleton-line short" style={{ width: "38%" }} />
          </>
        )}
        <span className="sr-only">{isImage ? "Creating image…" : "Generating response…"}</span>
      </div>
    </div>
  );
}
