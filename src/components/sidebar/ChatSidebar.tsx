import { CloudCheck, CloudOff, CloudUpload, Plus } from "lucide-react";
import type { ChatSyncStatus, StoredChat } from "../../types/chat";
import { ChatHistoryItem } from "./ChatHistoryItem";

interface ChatSidebarProps {
  chats: StoredChat[];
  activeChatId: string | null;
  syncStatus?: ChatSyncStatus;
  onNewChat: () => void;
  onSelect: (id: string) => void;
  onRename: (id: string, title: string) => void;
  onDelete: (id: string) => void;
}

function SyncLabel({ status }: { status: ChatSyncStatus }) {
  if (status === "saving") {
    return (
      <>
        <CloudUpload size={15} aria-hidden="true" className="sync-icon sync-icon-saving" />
        <span>Saving to database…</span>
      </>
    );
  }
  if (status === "offline") {
    return (
      <>
        <CloudOff size={15} aria-hidden="true" className="sync-icon sync-icon-offline" />
        <span>Offline · saved locally</span>
      </>
    );
  }
  return (
    <>
      <CloudCheck size={15} aria-hidden="true" className="sync-icon sync-icon-saved" />
      <span>Saved to database</span>
    </>
  );
}

export function ChatSidebar({
  chats,
  activeChatId,
  syncStatus = "saved",
  onNewChat,
  onSelect,
  onRename,
  onDelete,
}: ChatSidebarProps) {
  return (
    <aside className="sidebar" aria-label="Chat history">
      <button type="button" className="btn btn-primary new-chat-btn" onClick={onNewChat}>
        <Plus size={17} aria-hidden="true" />
        New chat
      </button>

      {chats.length === 0 ? (
        <p className="history-empty">No chats yet. Start a new conversation and it will appear here.</p>
      ) : (
        <nav className="history-nav" aria-label="Previous conversations">
          <p className="history-heading">Recent chats</p>
          <ul className="history-list">
            {chats.map((chat) => (
              <ChatHistoryItem
                key={chat.id}
                id={chat.id}
                title={chat.title}
                updatedAt={chat.updatedAt}
                active={chat.id === activeChatId}
                onSelect={onSelect}
                onRename={onRename}
                onDelete={onDelete}
              />
            ))}
          </ul>
        </nav>
      )}

      <div className="sidebar-footer" title="Every chat and AI reply is stored in MongoDB under your session ID">
        <SyncLabel status={syncStatus} />
        <span className="sidebar-footer-sub">Session · 24h</span>
      </div>
    </aside>
  );
}
