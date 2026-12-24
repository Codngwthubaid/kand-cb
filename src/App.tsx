import { useCallback, useState } from "react";
import { ChatContainer } from "./components/chat/ChatContainer";
import { Header } from "./components/layout/Header";
import { MobileDrawer } from "./components/layout/MobileDrawer";
import { SettingsModal } from "./components/layout/SettingsModal";
import { ChatSidebar } from "./components/sidebar/ChatSidebar";
import { useChat } from "./hooks/useChat";
import { useTheme } from "./hooks/useTheme";

function isMobileViewport(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(max-width: 900px)").matches
  );
}

export default function App() {
  const { preference, resolved, setPreference, toggle } = useTheme();
  const chat = useChat();
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [pendingQuote, setPendingQuote] = useState<{ id: number; text: string } | null>(null);

  const handleSelect = useCallback(
    (id: string) => {
      chat.selectChat(id);
      setDrawerOpen(false);
    },
    [chat],
  );

  const handleNewChat = useCallback(() => {
    chat.newChat();
    setDrawerOpen(false);
  }, [chat]);

  /** Hamburger: opens the drawer on mobile, collapses the sidebar on desktop. */
  const handleMenu = useCallback(() => {
    if (isMobileViewport()) {
      setDrawerOpen(true);
    } else {
      setSidebarCollapsed((prev) => !prev);
    }
  }, []);

  const handleAskAboutSelection = useCallback((text: string) => {
    setPendingQuote({ id: Date.now(), text });
  }, []);

  const handleQuoteConsumed = useCallback(() => {
    setPendingQuote(null);
  }, []);

  const handleChatsCleared = useCallback(() => {
    chat.clearAllChats();
  }, [chat]);

  const sidebar = (
    <ChatSidebar
      chats={chat.chats}
      activeChatId={chat.activeChatId}
      syncStatus={chat.syncStatus}
      onNewChat={handleNewChat}
      onSelect={handleSelect}
      onRename={chat.renameChat}
      onDelete={chat.deleteChat}
    />
  );

  return (
    <div className="app-shell">
      <Header
        resolvedTheme={resolved}
        sidebarExpanded={!sidebarCollapsed}
        onToggleTheme={toggle}
        onNewChat={handleNewChat}
        onOpenSettings={() => setSettingsOpen(true)}
        onOpenMenu={handleMenu}
      />
      <div className="app-body">
        <div className={`sidebar-desktop${sidebarCollapsed ? " hidden" : ""}`}>{sidebar}</div>
        <ChatContainer
          activeChat={chat.activeChat}
          sessionId={chat.session.id}
          isGenerating={chat.isGenerating}
          generationMode={chat.generationMode}
          error={chat.error}
          length={chat.responseLength}
          onLengthChange={chat.setResponseLength}
          pendingQuote={pendingQuote}
          onQuoteConsumed={handleQuoteConsumed}
          onSend={chat.sendMessage}
          onSendImage={chat.sendImagePrompt}
          onStop={chat.stopGeneration}
          onRetry={chat.retry}
          onRegenerate={chat.regenerate}
          onEditMessage={chat.editUserMessage}
          onAskAgain={chat.askAgain}
          onRenameChat={chat.renameChat}
          onDismissError={chat.clearError}
          onAskAboutSelection={handleAskAboutSelection}
        />
      </div>
      <MobileDrawer open={drawerOpen} onClose={() => setDrawerOpen(false)}>
        {sidebar}
      </MobileDrawer>
      <SettingsModal
        open={settingsOpen}
        themePreference={preference}
        sessionId={chat.session.id}
        syncStatus={chat.syncStatus}
        onThemeChange={setPreference}
        onClose={() => setSettingsOpen(false)}
        onChatsCleared={handleChatsCleared}
      />
    </div>
  );
}
