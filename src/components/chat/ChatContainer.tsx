import { useEffect, useRef, useState } from "react";
import { MessageSquareText, Pencil } from "lucide-react";
import type {
  FriendlyError,
  GenerationMode,
  ResponseLength,
  StoredChat,
} from "../../types/chat";
import { ChatInput } from "./ChatInput";
import { EmptyState } from "./EmptyState";
import { MessageList } from "./MessageList";

interface ChatContainerProps {
  activeChat: StoredChat | null;
  sessionId: string;
  isGenerating: boolean;
  generationMode: GenerationMode | null;
  error: FriendlyError | null;
  length: ResponseLength;
  onLengthChange: (length: ResponseLength) => void;
  pendingQuote: { id: number; text: string } | null;
  onQuoteConsumed: () => void;
  onSend: (text: string) => void;
  onSendImage: (text: string) => void;
  onStop: () => void;
  onRetry: () => void;
  onRegenerate: () => void;
  onEditMessage: (messageId: string, text: string) => void;
  onAskAgain: (messageId: string) => void;
  onRenameChat: (id: string, title: string) => void;
  onDismissError: () => void;
  onAskAboutSelection: (text: string) => void;
}

export function ChatContainer({
  activeChat,
  sessionId,
  isGenerating,
  generationMode,
  error,
  length,
  onLengthChange,
  pendingQuote,
  onQuoteConsumed,
  onSend,
  onSendImage,
  onStop,
  onRetry,
  onRegenerate,
  onEditMessage,
  onAskAgain,
  onRenameChat,
  onDismissError,
  onAskAboutSelection,
}: ChatContainerProps) {
  const messages = activeChat?.messages ?? [];
  const isEmpty = messages.length === 0;
  const title = activeChat?.title ?? "New chat";

  const [editingTitleFor, setEditingTitleFor] = useState<string | null>(null);
  const [titleDraft, setTitleDraft] = useState("");
  const titleInputRef = useRef<HTMLInputElement>(null);
  const skipTitleBlurRef = useRef(false);
  const isEditingTitle = Boolean(activeChat && editingTitleFor === activeChat.id);

  useEffect(() => {
    if (!isEditingTitle) return;
    const el = titleInputRef.current;
    if (!el) return;
    el.focus();
    el.select();
  }, [isEditingTitle]);

  const startTitleEdit = (): void => {
    if (!activeChat) return;
    skipTitleBlurRef.current = false;
    setTitleDraft(activeChat.title);
    setEditingTitleFor(activeChat.id);
  };

  const commitTitle = (): void => {
    if (activeChat && editingTitleFor === activeChat.id) {
      onRenameChat(activeChat.id, titleDraft);
    }
    setEditingTitleFor(null);
  };

  const cancelTitle = (): void => {
    skipTitleBlurRef.current = true;
    setEditingTitleFor(null);
  };

  return (
    <main className="chat-main" aria-label="Chat conversation">
      <div className="doc-header">
        <div className="doc-title-group">
          <span className="doc-icon" aria-hidden="true">
            <MessageSquareText size={16} />
          </span>
          {isEditingTitle && activeChat ? (
            <input
              ref={titleInputRef}
              className="doc-title-input"
              value={titleDraft}
              maxLength={80}
              onChange={(e) => setTitleDraft(e.target.value)}
              onBlur={() => {
                if (skipTitleBlurRef.current) {
                  skipTitleBlurRef.current = false;
                  return;
                }
                commitTitle();
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  skipTitleBlurRef.current = true;
                  commitTitle();
                } else if (e.key === "Escape") {
                  e.preventDefault();
                  cancelTitle();
                }
              }}
              aria-label="Chat name"
            />
          ) : (
            <>
              <h2 className="doc-title" title={title}>
                {title}
              </h2>
              {activeChat && (
                <button
                  type="button"
                  className="doc-rename-btn"
                  onClick={startTitleEdit}
                  aria-label="Rename chat"
                  title="Rename chat"
                >
                  <Pencil size={14} aria-hidden="true" />
                </button>
              )}
            </>
          )}
        </div>
        <span className="doc-meta">
          {messages.length > 0
            ? `${messages.length} message${messages.length === 1 ? "" : "s"}`
            : "Untitled"}
        </span>
      </div>

      {isEmpty ? (
        <div className="chat-scroll">
          <EmptyState onSuggestion={onSend} />
        </div>
      ) : (
        <MessageList
          messages={messages}
          sessionId={sessionId}
          isGenerating={isGenerating}
          generationMode={generationMode}
          error={error}
          onRetry={onRetry}
          onRegenerate={onRegenerate}
          onEditMessage={onEditMessage}
          onAskAgain={onAskAgain}
          onDismissError={onDismissError}
          onAskAboutSelection={onAskAboutSelection}
        />
      )}
      <ChatInput
        onSend={onSend}
        onSendImage={onSendImage}
        onStop={onStop}
        isGenerating={isGenerating}
        length={length}
        onLengthChange={onLengthChange}
        pendingQuote={pendingQuote}
        onQuoteConsumed={onQuoteConsumed}
      />
      <p className="privacy-note" role="note">
        Chats, AI replies, and generated images are saved to the database with your session ID ·
        Sessions reset every 24 hours.
      </p>
    </main>
  );
}
