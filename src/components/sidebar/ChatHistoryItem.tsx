import { memo, useEffect, useRef, useState } from "react";
import { MessageSquareText, Pencil, Trash2 } from "lucide-react";
import { relativeTime } from "../../utils/date";

interface ChatHistoryItemProps {
  id: string;
  title: string;
  updatedAt: number;
  active: boolean;
  onSelect: (id: string) => void;
  onRename: (id: string, title: string) => void;
  onDelete: (id: string) => void;
}

export const ChatHistoryItem = memo(function ChatHistoryItem({
  id,
  title,
  updatedAt,
  active,
  onSelect,
  onRename,
  onDelete,
}: ChatHistoryItemProps) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(title);
  const inputRef = useRef<HTMLInputElement>(null);
  const skipBlurRef = useRef(false);

  useEffect(() => {
    if (!editing) return;
    const el = inputRef.current;
    if (!el) return;
    el.focus();
    el.select();
  }, [editing]);

  const startRename = (): void => {
    skipBlurRef.current = false;
    setDraft(title);
    setEditing(true);
  };

  const commitRename = (): void => {
    setEditing(false);
    onRename(id, draft);
  };

  const cancelRename = (): void => {
    skipBlurRef.current = true;
    setEditing(false);
  };

  if (editing) {
    return (
      <li className={`history-item${active ? " active" : ""} editing`}>
        <input
          ref={inputRef}
          className="history-rename-input"
          value={draft}
          maxLength={80}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={() => {
            if (skipBlurRef.current) {
              skipBlurRef.current = false;
              return;
            }
            commitRename();
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              skipBlurRef.current = true;
              commitRename();
            } else if (e.key === "Escape") {
              e.preventDefault();
              cancelRename();
            }
          }}
          aria-label={`Rename chat: ${title}`}
        />
      </li>
    );
  }

  return (
    <li className={`history-item${active ? " active" : ""}`}>
      <button
        type="button"
        className="history-select"
        onClick={() => onSelect(id)}
        aria-label={`Open chat: ${title}`}
        aria-current={active ? "true" : undefined}
      >
        <MessageSquareText size={15} aria-hidden="true" className="history-icon" />
        <span className="history-text">
          <span className="history-title">{title}</span>
          <span className="history-time">{relativeTime(updatedAt)}</span>
        </span>
      </button>
      <button
        type="button"
        className="icon-btn history-edit"
        onClick={startRename}
        aria-label={`Rename chat: ${title}`}
        title="Rename chat"
      >
        <Pencil size={13} aria-hidden="true" />
      </button>
      <button
        type="button"
        className="icon-btn history-delete"
        onClick={() => onDelete(id)}
        aria-label={`Delete chat: ${title}`}
        title="Delete chat"
      >
        <Trash2 size={14} aria-hidden="true" />
      </button>
    </li>
  );
});
