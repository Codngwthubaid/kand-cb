import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  clearChatsRemote,
  deleteChatRemote,
  fetchSessionChats,
  generateImageRemote,
  registerSession,
  toFriendlyImageError,
  upsertChatRemote,
} from "../services/api";
import { sendGroqMessage, toFriendlyErrorFromUnknown } from "../services/groq";
import type {
  Chat,
  ChatSyncStatus,
  FriendlyError,
  GenerationMode,
  Message,
  ResponseLength,
  SessionInfo,
  StoredChat,
} from "../types/chat";
import { generateChatTitle, createId } from "../utils/chatTitle";
import { LENGTH_STORAGE_KEY, readResponseLength, systemPromptFor } from "../utils/responseLength";
import { getOrCreateSession } from "../utils/session";
import {
  clearAllChats as clearStoredChats,
  loadChats,
  saveChats,
  toStoredChat,
  touchChat,
} from "../utils/storage";

interface UseChatResult {
  chats: StoredChat[];
  activeChat: StoredChat | null;
  activeChatId: string | null;
  isGenerating: boolean;
  generationMode: GenerationMode | null;
  error: FriendlyError | null;
  lastFailedPrompt: string | null;
  responseLength: ResponseLength;
  setResponseLength: (length: ResponseLength) => void;
  session: SessionInfo;
  syncStatus: ChatSyncStatus;
  sendMessage: (text: string) => Promise<void>;
  sendImagePrompt: (text: string) => Promise<void>;
  retry: () => Promise<void>;
  regenerate: () => Promise<void>;
  editUserMessage: (messageId: string, text: string) => void;
  askAgain: (messageId: string) => void;
  renameChat: (id: string, title: string) => void;
  stopGeneration: () => void;
  newChat: () => void;
  selectChat: (id: string) => void;
  deleteChat: (id: string) => void;
  clearAllChats: () => void;
  clearError: () => void;
}

function emptyChat(): Chat {
  const now = Date.now();
  return { id: createId(), title: "New chat", messages: [], createdAt: now, updatedAt: now };
}

export function useChat(): UseChatResult {
  // Resolve the anonymous 24-hour session once per app load. If the previous
  // session expired, getOrCreateSession starts clean locally (old chats remain
  // in MongoDB under the old session id).
  const [session] = useState<SessionInfo>(() => getOrCreateSession().session);

  const [chats, setChats] = useState<StoredChat[]>(() => loadChats());
  const chatsRef = useRef<StoredChat[]>(chats);

  const [activeChatId, setActiveChatId] = useState<string | null>(null);
  const [isGenerating, setIsGenerating] = useState(false);
  const [generationMode, setGenerationMode] = useState<GenerationMode | null>(null);
  const [error, setError] = useState<FriendlyError | null>(null);
  const [lastFailedPrompt, setLastFailedPrompt] = useState<string | null>(null);
  const [responseLength, setResponseLengthState] = useState<ResponseLength>(readResponseLength);
  const [syncStatus, setSyncStatus] = useState<ChatSyncStatus>("saving");
  const pendingSyncsRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);
  /** Length used by the most recent request — retry/regenerate reuse it. */
  const lastLengthRef = useRef<ResponseLength>(readResponseLength());
  const lastFailedModeRef = useRef<GenerationMode>("chat");

  const updateChats = useCallback((updater: (prev: StoredChat[]) => StoredChat[]) => {
    const saved = saveChats(updater(chatsRef.current));
    chatsRef.current = saved;
    setChats(saved);
    return saved;
  }, []);

  const trackSync = useCallback((task: Promise<void>) => {
    pendingSyncsRef.current += 1;
    setSyncStatus("saving");
    task.then(
      () => {
        pendingSyncsRef.current = Math.max(0, pendingSyncsRef.current - 1);
        if (pendingSyncsRef.current === 0) setSyncStatus("saved");
      },
      () => {
        pendingSyncsRef.current = Math.max(0, pendingSyncsRef.current - 1);
        if (pendingSyncsRef.current === 0) setSyncStatus("offline");
      },
    );
  }, []);

  const syncChat = useCallback(
    (chat: StoredChat) => {
      trackSync(upsertChatRemote(session.id, chat, session.expiresAt));
    },
    [session.expiresAt, session.id, trackSync],
  );

  // On load: register the session, pull any remote chats for it, merge with
  // local chats, and upload anything that only exists locally.
  useEffect(() => {
    let cancelled = false;
    let released = false;
    pendingSyncsRef.current += 1;

    // Release this effect's pending slot exactly once. On StrictMode's
    // setup → cleanup → setup cycle the stale run releases in cleanup so a
    // late response can't leave the status stuck on "Saving…".
    const releasePending = (): void => {
      if (released) return;
      released = true;
      pendingSyncsRef.current = Math.max(0, pendingSyncsRef.current - 1);
    };

    (async () => {
      let ok = false;
      try {
        await registerSession(session);
        const remoteChats = await fetchSessionChats(session.id);
        if (cancelled) return;

        const byId = new Map<string, StoredChat>();
        for (const remote of remoteChats) byId.set(remote.id, remote);

        const toUpload: StoredChat[] = [];
        for (const local of chatsRef.current) {
          const remote = byId.get(local.id);
          if (!remote || local.updatedAt > remote.updatedAt) {
            byId.set(local.id, local);
            toUpload.push(local);
          }
        }

        updateChats(() => Array.from(byId.values()));
        for (const chat of toUpload) {
          trackSync(upsertChatRemote(session.id, chat, session.expiresAt));
        }
        ok = true;
      } catch {
        // Offline or API unavailable — local chats keep working.
        ok = false;
      } finally {
        releasePending();
        if (!cancelled && pendingSyncsRef.current === 0) {
          setSyncStatus(ok ? "saved" : "offline");
        }
      }
    })();

    return () => {
      cancelled = true;
      releasePending();
    };
  }, [session, trackSync, updateChats]);

  const activeChat = useMemo(
    () => chats.find((c) => c.id === activeChatId) ?? null,
    [chats, activeChatId],
  );

  const setResponseLength = useCallback((length: ResponseLength) => {
    lastLengthRef.current = length;
    setResponseLengthState(length);
    try {
      localStorage.setItem(LENGTH_STORAGE_KEY, length);
    } catch {
      // ignore
    }
  }, []);

  const runGeneration = useCallback(
    async (chatId: string, promptText: string, historyForApi: Message[], length: ResponseLength) => {
      const controller = new AbortController();
      abortRef.current = controller;
      setIsGenerating(true);
      setGenerationMode("chat");
      setError(null);

      const aiMessageId = createId();
      const aiCreatedAt = Date.now();
      let fullText = "";
      let pending = "";
      let started = false;
      let finalized = false;
      let stoppedByUser = false;
      let networkComplete = false;
      let timer: number | null = null;
      let lastPersistAt = 0;
      let drainResolver: (() => void) | null = null;

      const stopTimer = (): void => {
        if (timer !== null) {
          window.clearInterval(timer);
          timer = null;
        }
      };

      const ensureMessageStarted = (): void => {
        if (started) return;
        const target = chatsRef.current.find((c) => c.id === chatId);
        if (!target) return;
        started = true;
        const placeholder: Message = {
          id: aiMessageId,
          role: "model",
          text: "",
          createdAt: aiCreatedAt,
        };
        const updated: StoredChat = {
          ...target,
          messages: [...target.messages, placeholder],
        };
        updateChats((prev) => prev.map((c) => (c.id === chatId ? updated : c)));
      };

      const applyStreamingText = (text: string): void => {
        const next = chatsRef.current.map((chat) => {
          if (chat.id !== chatId) return chat;
          return {
            ...chat,
            messages: chat.messages.map((m) =>
              m.id === aiMessageId ? { ...m, text } : m,
            ),
          };
        });
        chatsRef.current = next;
        setChats(next);
        const now = Date.now();
        if (now - lastPersistAt > 500) {
          saveChats(next);
          lastPersistAt = now;
        }
      };

      const finalize = (text: string): void => {
        if (finalized) return;
        stopTimer();
        const cleanText = text.trim();
        const target = chatsRef.current.find((c) => c.id === chatId);
        if (!target) {
          finalized = true;
          return;
        }
        const hasMessage = target.messages.some((m) => m.id === aiMessageId);
        if (!hasMessage && !cleanText) {
          finalized = true;
          return;
        }
        finalized = true;
        const messages = hasMessage
          ? target.messages.map((m) => (m.id === aiMessageId ? { ...m, text: cleanText } : m))
          : [
              ...target.messages,
              { id: aiMessageId, role: "model" as const, text: cleanText, createdAt: aiCreatedAt },
            ];
        const updated: StoredChat = touchChat({ ...target, messages });
        updateChats((prev) => prev.map((c) => (c.id === chatId ? updated : c)));
        syncChat(updated);
      };

      const discard = (): void => {
        if (finalized) return;
        stopTimer();
        finalized = true;
        if (!started) return;
        const target = chatsRef.current.find((c) => c.id === chatId);
        if (!target) return;
        if (!target.messages.some((m) => m.id === aiMessageId)) return;
        const updated: StoredChat = {
          ...target,
          messages: target.messages.filter((m) => m.id !== aiMessageId),
        };
        updateChats((prev) => prev.map((c) => (c.id === chatId ? updated : c)));
      };

      const tick = (): void => {
        if (stoppedByUser) return;
        if (pending.length > 0) {
          if (!started) ensureMessageStarted();
          // Adaptive speed: smooth character-by-character when chunks are
          // small, catches up quickly when a long response arrives at once.
          const count = Math.min(12, Math.max(1, Math.ceil(pending.length / 25)));
          pending = pending.slice(count);
          const revealed = fullText.slice(0, fullText.length - pending.length);
          applyStreamingText(revealed);
        }
        if (pending.length === 0) {
          stopTimer();
          if (networkComplete && drainResolver) {
            const resolveDrain = drainResolver;
            drainResolver = null;
            resolveDrain();
          }
        }
      };

      const startTimer = (): void => {
        if (timer === null && !stoppedByUser) {
          timer = window.setInterval(tick, 16);
        }
      };

      const onAbort = (): void => {
        stoppedByUser = true;
        stopTimer();
        if (drainResolver) {
          const resolveDrain = drainResolver;
          drainResolver = null;
          resolveDrain();
        }
      };
      controller.signal.addEventListener("abort", onAbort);

      const pushDelta = (delta: string): void => {
        fullText += delta;
        pending += delta;
        startTimer();
      };

      try {
        await sendGroqMessage(promptText, historyForApi, {
          signal: controller.signal,
          systemPrompt: systemPromptFor(length),
          onDelta: pushDelta,
        });
        networkComplete = true;

        if (!stoppedByUser) {
          if (pending.length > 0) {
            await new Promise<void>((resolve) => {
              drainResolver = resolve;
              startTimer();
            });
          }
          if (!started && fullText) {
            ensureMessageStarted();
          }
          finalize(fullText);
        } else {
          finalize(fullText);
        }
        setLastFailedPrompt(null);
      } catch (err) {
        const friendly = toFriendlyErrorFromUnknown(err);
        if (friendly.kind === "aborted" || stoppedByUser) {
          // Stopped by the user — keep any partial reply, show no error card.
          finalize(fullText);
          setLastFailedPrompt(null);
          return;
        }
        // Error: discard the partial AI message so Retry can resend cleanly.
        discard();
        setError(friendly);
        lastFailedModeRef.current = "chat";
        setLastFailedPrompt(promptText);
      } finally {
        controller.signal.removeEventListener("abort", onAbort);
        stopTimer();
        if (abortRef.current === controller) abortRef.current = null;
        setIsGenerating(false);
        setGenerationMode(null);
      }
    },
    [syncChat, updateChats],
  );

  const runImageGeneration = useCallback(
    async (chatId: string, promptText: string) => {
      const controller = new AbortController();
      abortRef.current = controller;
      setIsGenerating(true);
      setGenerationMode("image");
      setError(null);

      const aiMessageId = createId();
      const aiCreatedAt = Date.now();

      try {
        const image = await generateImageRemote(session.id, chatId, aiMessageId, promptText, {
          sessionExpiresAt: session.expiresAt,
          signal: controller.signal,
        });
        if (controller.signal.aborted) {
          setLastFailedPrompt(null);
          return;
        }

        const target = chatsRef.current.find((c) => c.id === chatId);
        if (!target) return;
        const imageMessage: Message = {
          id: aiMessageId,
          role: "model",
          text: "",
          createdAt: aiCreatedAt,
          image,
        };
        const updated: StoredChat = touchChat({
          ...target,
          messages: [...target.messages, imageMessage],
        });
        updateChats((prev) => prev.map((c) => (c.id === chatId ? updated : c)));
        syncChat(updated);
        setLastFailedPrompt(null);
      } catch (err) {
        if (controller.signal.aborted) {
          setLastFailedPrompt(null);
          return;
        }
        const friendly = toFriendlyImageError(err);
        if (friendly.kind === "aborted") {
          setLastFailedPrompt(null);
          return;
        }
        setError(friendly);
        lastFailedModeRef.current = "image";
        setLastFailedPrompt(promptText);
      } finally {
        if (abortRef.current === controller) abortRef.current = null;
        setIsGenerating(false);
        setGenerationMode(null);
      }
    },
    [session.expiresAt, session.id, syncChat, updateChats],
  );

  const sendMessage = useCallback(
    async (rawText: string) => {
      const text = rawText.trim();
      if (!text || isGenerating) return;
      lastLengthRef.current = responseLength;

      let chatId = activeChatId;
      let historyForApi: Message[] = [];

      if (!chatId) {
        // Lazily create the chat on first send so "New chat" stays empty until used.
        const now = Date.now();
        const base = emptyChat();
        const userMessage: Message = { id: createId(), role: "user", text, createdAt: now };
        const created: StoredChat = toStoredChat({
          ...base,
          title: generateChatTitle(text),
          messages: [userMessage],
          createdAt: now,
          updatedAt: now,
        });
        updateChats((prev) => [created, ...prev]);
        syncChat(created);
        setActiveChatId(created.id);
        chatId = created.id;
        historyForApi = [];
        await runGeneration(chatId, text, historyForApi, responseLength);
        return;
      }

      const current = chatsRef.current.find((c) => c.id === chatId);
      if (!current) return;
      const priorMessages = current.messages;
      const userMessage: Message = { id: createId(), role: "user", text, createdAt: Date.now() };
      const isFirstUserMessage =
        priorMessages.filter((m) => m.role === "user").length === 0;

      const updated: StoredChat = touchChat({
        ...current,
        title: isFirstUserMessage ? generateChatTitle(text) : current.title,
        messages: [...priorMessages, userMessage],
      });
      updateChats((prev) => prev.map((c) => (c.id === chatId ? updated : c)));
      syncChat(updated);

      historyForApi = priorMessages;
      await runGeneration(chatId, text, historyForApi, responseLength);
    },
    [activeChatId, isGenerating, responseLength, runGeneration, syncChat, updateChats],
  );

  const sendImagePrompt = useCallback(
    async (rawText: string) => {
      const text = rawText.trim();
      if (!text || isGenerating) return;

      let chatId = activeChatId;

      if (!chatId) {
        const now = Date.now();
        const base = emptyChat();
        const userMessage: Message = {
          id: createId(),
          role: "user",
          text,
          createdAt: now,
          imagePrompt: true,
        };
        const created: StoredChat = toStoredChat({
          ...base,
          title: generateChatTitle(text),
          messages: [userMessage],
          createdAt: now,
          updatedAt: now,
        });
        updateChats((prev) => [created, ...prev]);
        syncChat(created);
        setActiveChatId(created.id);
        await runImageGeneration(created.id, text);
        return;
      }

      const current = chatsRef.current.find((c) => c.id === chatId);
      if (!current) return;
      const priorMessages = current.messages;
      const userMessage: Message = {
        id: createId(),
        role: "user",
        text,
        createdAt: Date.now(),
        imagePrompt: true,
      };
      const isFirstUserMessage = priorMessages.filter((m) => m.role === "user").length === 0;
      const updated: StoredChat = touchChat({
        ...current,
        title: isFirstUserMessage ? generateChatTitle(text) : current.title,
        messages: [...priorMessages, userMessage],
      });
      updateChats((prev) => prev.map((c) => (c.id === chatId ? updated : c)));
      syncChat(updated);
      await runImageGeneration(chatId, text);
    },
    [activeChatId, isGenerating, runImageGeneration, syncChat, updateChats],
  );

  const retry = useCallback(async () => {
    if (isGenerating || !lastFailedPrompt || !activeChatId) return;
    if (lastFailedModeRef.current === "image") {
      await runImageGeneration(activeChatId, lastFailedPrompt);
      return;
    }
    const current = chatsRef.current.find((c) => c.id === activeChatId);
    const messages = current?.messages ?? [];
    // The failed user prompt is already the trailing message — exclude it
    // from history so it isn't sent twice.
    const history =
      messages.length > 0 &&
      messages[messages.length - 1].role === "user" &&
      messages[messages.length - 1].text === lastFailedPrompt
        ? messages.slice(0, -1)
        : messages;
    await runGeneration(activeChatId, lastFailedPrompt, history, lastLengthRef.current);
  }, [activeChatId, isGenerating, lastFailedPrompt, runGeneration, runImageGeneration]);

  const regenerate = useCallback(async () => {
    if (isGenerating || !activeChatId) return;
    const current = chatsRef.current.find((c) => c.id === activeChatId);
    if (!current) return;
    const messages = current.messages;
    // Re-answer the last user message: drop any trailing model reply.
    let idx = messages.length - 1;
    while (idx >= 0 && messages[idx].role !== "user") idx--;
    if (idx < 0) return;
    const promptMessage = messages[idx];
    const prompt = promptMessage.text;
    const history = messages.slice(0, idx);
    const trimmed: StoredChat = touchChat({
      ...current,
      messages: messages.slice(0, idx + 1),
    });
    updateChats((prev) => prev.map((c) => (c.id === activeChatId ? trimmed : c)));
    syncChat(trimmed);
    if (promptMessage.imagePrompt) {
      await runImageGeneration(activeChatId, prompt);
      return;
    }
    await runGeneration(activeChatId, prompt, history, lastLengthRef.current);
  }, [activeChatId, isGenerating, runGeneration, runImageGeneration, syncChat, updateChats]);

  /** Edit a previous user question and regenerate from that point. */
  const editUserMessage = useCallback(
    (messageId: string, rawText: string) => {
      const text = rawText.trim();
      if (!text || isGenerating || !activeChatId) return;
      const current = chatsRef.current.find((c) => c.id === activeChatId);
      if (!current) return;
      const idx = current.messages.findIndex(
        (m) => m.id === messageId && m.role === "user",
      );
      if (idx < 0) return;

      const original = current.messages[idx];
      const history = current.messages.slice(0, idx);
      const editedMessage: Message = {
        id: messageId,
        role: "user",
        text,
        createdAt: Date.now(),
        ...(original.imagePrompt ? { imagePrompt: true } : {}),
      };
      const updated: StoredChat = touchChat({
        ...current,
        messages: [...history, editedMessage],
      });
      updateChats((prev) => prev.map((c) => (c.id === activeChatId ? updated : c)));
      syncChat(updated);
      if (original.imagePrompt) {
        void runImageGeneration(activeChatId, text);
        return;
      }
      lastLengthRef.current = responseLength;
      void runGeneration(activeChatId, text, history, responseLength);
    },
    [
      activeChatId,
      isGenerating,
      responseLength,
      runGeneration,
      runImageGeneration,
      syncChat,
      updateChats,
    ],
  );

  /** Ask the same previous question again, discarding later replies. */
  const askAgain = useCallback(
    (messageId: string) => {
      if (isGenerating || !activeChatId) return;
      const current = chatsRef.current.find((c) => c.id === activeChatId);
      if (!current) return;
      const idx = current.messages.findIndex(
        (m) => m.id === messageId && m.role === "user",
      );
      if (idx < 0) return;

      const original = current.messages[idx];
      const question = original.text;
      const history = current.messages.slice(0, idx);
      const reasked: Message = {
        id: createId(),
        role: "user",
        text: question,
        createdAt: Date.now(),
        ...(original.imagePrompt ? { imagePrompt: true } : {}),
      };
      const updated: StoredChat = touchChat({
        ...current,
        messages: [...history, reasked],
      });
      updateChats((prev) => prev.map((c) => (c.id === activeChatId ? updated : c)));
      syncChat(updated);
      if (original.imagePrompt) {
        void runImageGeneration(activeChatId, question);
        return;
      }
      lastLengthRef.current = responseLength;
      void runGeneration(activeChatId, question, history, responseLength);
    },
    [
      activeChatId,
      isGenerating,
      responseLength,
      runGeneration,
      runImageGeneration,
      syncChat,
      updateChats,
    ],
  );

  /** Rename a chat title and persist it locally + to MongoDB. */
  const renameChat = useCallback(
    (id: string, rawTitle: string) => {
      const title = rawTitle.replace(/\s+/g, " ").trim().slice(0, 80);
      if (!title) return;
      const current = chatsRef.current.find((c) => c.id === id);
      if (!current || current.title === title) return;
      const updated: StoredChat = touchChat({ ...current, title });
      updateChats((prev) => prev.map((c) => (c.id === id ? updated : c)));
      syncChat(updated);
    },
    [syncChat, updateChats],
  );

  const stopGeneration = useCallback(() => {
    abortRef.current?.abort();
  }, []);

  const newChat = useCallback(() => {
    stopGeneration();
    setActiveChatId(null);
    setError(null);
    setLastFailedPrompt(null);
    setIsGenerating(false);
    setGenerationMode(null);
  }, [stopGeneration]);

  const selectChat = useCallback(
    (id: string) => {
      if (isGenerating) stopGeneration();
      setActiveChatId(id);
      setError(null);
      setLastFailedPrompt(null);
    },
    [isGenerating, stopGeneration],
  );

  const deleteChat = useCallback(
    (id: string) => {
      if (isGenerating && id === activeChatId) stopGeneration();
      updateChats((prev) => prev.filter((c) => c.id !== id));
      trackSync(deleteChatRemote(session.id, id));
      setActiveChatId((prev) => (prev === id ? null : prev));
      setError(null);
      setLastFailedPrompt(null);
    },
    [activeChatId, isGenerating, session.id, stopGeneration, trackSync, updateChats],
  );

  const clearAllChats = useCallback(() => {
    stopGeneration();
    clearStoredChats();
    chatsRef.current = [];
    setChats([]);
    setActiveChatId(null);
    setError(null);
    setLastFailedPrompt(null);
    setIsGenerating(false);
    setGenerationMode(null);
    trackSync(clearChatsRemote(session.id));
  }, [session.id, stopGeneration, trackSync]);

  const clearError = useCallback(() => setError(null), []);

  return {
    chats,
    activeChat,
    activeChatId,
    isGenerating,
    generationMode,
    error,
    lastFailedPrompt,
    responseLength,
    setResponseLength,
    session,
    syncStatus,
    sendMessage,
    sendImagePrompt,
    retry,
    regenerate,
    editUserMessage,
    askAgain,
    renameChat,
    stopGeneration,
    newChat,
    selectChat,
    deleteChat,
    clearAllChats,
    clearError,
  };
}
