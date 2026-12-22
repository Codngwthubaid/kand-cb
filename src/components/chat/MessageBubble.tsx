import { memo, useCallback, useEffect, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { Bot, Check, Copy, Pencil, RotateCcw, User } from "lucide-react";
import type { Message } from "../../types/chat";
import { copyText } from "../../utils/clipboard";
import { formatClockTime, formatFullDateTime } from "../../utils/date";

interface MessageBubbleProps {
  message: Message;
  /** True for the latest AI reply — enables the regenerate action. */
  isLastAi?: boolean;
  isGenerating?: boolean;
  /** True while this AI reply is still being streamed/revealed. */
  isStreaming?: boolean;
  onRegenerate?: () => void;
  onEdit?: (messageId: string, text: string) => void;
  onAskAgain?: (messageId: string) => void;
}

function CodeBlock({ language, code }: { language: string; code: string }) {
  const [copied, setCopied] = useState(false);

  const copy = useCallback(async () => {
    const ok = await copyText(code);
    if (!ok) return;
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1600);
  }, [code]);

  return (
    <div className="codeblock">
      <div className="codeblock-header">
        <span className="codeblock-lang">{language || "code"}</span>
        <button
          type="button"
          className="icon-btn codeblock-copy"
          onClick={copy}
          aria-label={copied ? "Code copied" : "Copy code"}
          title={copied ? "Copied" : "Copy code"}
        >
          {copied ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
          <span aria-live="polite">{copied ? "Copied" : "Copy"}</span>
        </button>
      </div>
      <pre className="codeblock-pre" tabIndex={0}>
        <code>{code}</code>
      </pre>
    </div>
  );
}

function AiMarkdown({ text }: { text: string }) {
  return (
    <div className="markdown">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          a(props) {
            const { href, children } = props;
            return (
              <a href={href} target="_blank" rel="noopener noreferrer">
                {children}
              </a>
            );
          },
          // `inline` is not in the current @types; detect via absence of className.
          code(props) {
            const { className, children } = props as {
              className?: string;
              children?: React.ReactNode;
            };
            const raw = String(children ?? "").replace(/\n$/, "");
            const match = /language-(\w+)/.exec(className ?? "");
            if (match) {
              return <CodeBlock language={match[1]} code={raw} />;
            }
            return <code className="inline-code">{children}</code>;
          },
          pre(props) {
            const { children } = props;
            // If the child is already our CodeBlock wrapper, don't double-wrap.
            return <>{children}</>;
          },
        }}
      >
        {text}
      </ReactMarkdown>
    </div>
  );
}

export const MessageBubble = memo(function MessageBubble({
  message,
  isLastAi = false,
  isGenerating = false,
  isStreaming = false,
  onRegenerate,
  onEdit,
  onAskAgain,
}: MessageBubbleProps) {
  const [copied, setCopied] = useState(false);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(message.text);
  const editRef = useRef<HTMLTextAreaElement>(null);
  const isUser = message.role === "user";

  useEffect(() => {
    if (!editing) return;
    const el = editRef.current;
    if (!el) return;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
  }, [editing]);

  useEffect(() => {
    if (!editing) return;
    const el = editRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 220)}px`;
  }, [editing, draft]);

  const copyResponse = useCallback(async () => {
    const ok = await copyText(message.text);
    if (!ok) return;
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1600);
  }, [message.text]);

  const startEdit = useCallback(() => {
    setDraft(message.text);
    setEditing(true);
  }, [message.text]);

  const cancelEdit = useCallback(() => {
    setDraft(message.text);
    setEditing(false);
  }, [message.text]);

  const saveEdit = useCallback(() => {
    const next = draft.trim();
    if (!next) return;
    setEditing(false);
    onEdit?.(message.id, next);
  }, [draft, message.id, onEdit]);

  if (isUser) {
    if (editing && onEdit) {
      return (
        <div className="message-row user">
          <div className="bubble bubble-user bubble-user-editing">
            <textarea
              ref={editRef}
              className="edit-textarea"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  saveEdit();
                } else if (e.key === "Escape") {
                  e.preventDefault();
                  cancelEdit();
                }
              }}
              aria-label="Edit your question"
              rows={1}
            />
            <div className="edit-actions">
              <button type="button" className="btn btn-secondary btn-sm" onClick={cancelEdit}>
                Cancel
              </button>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={saveEdit}
                disabled={!draft.trim() || isGenerating}
              >
                Save &amp; ask
              </button>
            </div>
          </div>
          <div className="avatar avatar-user" aria-hidden="true">
            <User size={18} />
          </div>
        </div>
      );
    }

    return (
      <div className="message-row user">
        <div className="user-message-wrap">
          <div className="bubble bubble-user">
            <p className="message-text">{message.text}</p>
            <time
              className="timestamp"
              dateTime={new Date(message.createdAt).toISOString()}
              title={formatFullDateTime(message.createdAt)}
            >
              {formatClockTime(message.createdAt)}
            </time>
          </div>
          <div className="user-actions">
            <button
              type="button"
              className="action-btn"
              onClick={copyResponse}
              aria-label={copied ? "Question copied" : "Copy question"}
              title={copied ? "Copied" : "Copy question"}
            >
              {copied ? (
                <Check size={14} aria-hidden="true" />
              ) : (
                <Copy size={14} aria-hidden="true" />
              )}
            </button>
            {onEdit && (
              <button
                type="button"
                className="action-btn"
                onClick={startEdit}
                disabled={isGenerating}
                aria-label="Edit question"
                title="Edit question"
              >
                <Pencil size={14} aria-hidden="true" />
              </button>
            )}
            {onAskAgain && (
              <button
                type="button"
                className="action-btn"
                onClick={() => onAskAgain(message.id)}
                disabled={isGenerating}
                aria-label="Ask this question again"
                title="Ask again"
              >
                <RotateCcw size={14} aria-hidden="true" />
              </button>
            )}
            {copied && (
              <span className="copied-hint" aria-hidden="true">
                Copied ✓
              </span>
            )}
          </div>
        </div>
        <div className="avatar avatar-user" aria-hidden="true">
          <User size={18} />
        </div>
      </div>
    );
  }

  return (
    <div className="message-row ai">
      <div className="avatar avatar-ai" aria-hidden="true">
        <Bot size={16} />
      </div>
      <div className={`bubble bubble-ai${isStreaming ? " streaming" : ""}`}>
        <AiMarkdown text={message.text} />
        <div className="ai-actions">
          <button
            type="button"
            className="action-btn"
            onClick={copyResponse}
            aria-label={copied ? "Response copied" : "Copy response"}
            title={copied ? "Copied" : "Copy response"}
          >
            {copied ? (
              <Check size={15} aria-hidden="true" />
            ) : (
              <Copy size={15} aria-hidden="true" />
            )}
            <span className="sr-only" aria-live="polite">
              {copied ? "Copied" : ""}
            </span>
          </button>
          {isLastAi && onRegenerate && (
            <button
              type="button"
              className="action-btn"
              onClick={onRegenerate}
              disabled={isGenerating}
              aria-label="Regenerate response"
              title="Regenerate response"
            >
              <RotateCcw size={15} aria-hidden="true" />
            </button>
          )}
          <time
            className="timestamp timestamp-inline"
            dateTime={new Date(message.createdAt).toISOString()}
            title={formatFullDateTime(message.createdAt)}
          >
            {formatClockTime(message.createdAt)}
          </time>
          {copied && (
            <span className="copied-hint" aria-hidden="true">
              Copied ✓
            </span>
          )}
        </div>
      </div>
    </div>
  );
});
