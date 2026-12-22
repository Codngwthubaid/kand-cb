/**
 * Client for the local API server (server/index.js) that persists chats and
 * messages to MongoDB. Every mutation is applied through an ordered queue so
 * a slower older request can never overwrite a newer chat snapshot.
 */

import { API_BASE_URL, CHAT_TTL_MS } from "../config";
import type { Message, SessionInfo, StoredChat } from "../types/chat";

const API_TIMEOUT_MS = 12_000;

async function request(path: string, init: RequestInit = {}): Promise<Response> {
  const controller = new AbortController();
  const timer = globalThis.setTimeout(() => controller.abort(), API_TIMEOUT_MS);
  try {
    return await fetch(`${API_BASE_URL}${path}`, {
      ...init,
      headers: {
        ...(init.body ? { "Content-Type": "application/json" } : {}),
        ...(init.headers ?? {}),
      },
      signal: controller.signal,
    });
  } finally {
    globalThis.clearTimeout(timer);
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function normalizeRemoteMessage(value: unknown): Message | null {
  if (!isRecord(value)) return null;
  const id = typeof value["id"] === "string" ? value["id"] : "";
  const text = typeof value["text"] === "string" ? value["text"] : "";
  const role = value["role"] === "user" ? "user" : value["role"] === "model" ? "model" : null;
  const createdAt = typeof value["createdAt"] === "number" ? value["createdAt"] : 0;
  if (!id || !text || !role || !createdAt) return null;
  return { id, role, text, createdAt };
}

function normalizeRemoteChat(value: unknown): StoredChat | null {
  if (!isRecord(value)) return null;
  const id = typeof value["id"] === "string" ? value["id"] : "";
  const title = typeof value["title"] === "string" ? value["title"] : "New chat";
  const createdAt = typeof value["createdAt"] === "number" ? value["createdAt"] : 0;
  const updatedAt = typeof value["updatedAt"] === "number" ? value["updatedAt"] : createdAt;
  if (!id || !createdAt) return null;
  const rawMessages = Array.isArray(value["messages"]) ? value["messages"] : [];
  const messages = rawMessages
    .map(normalizeRemoteMessage)
    .filter((m): m is Message => m !== null);
  const expiresAt =
    typeof value["expiresAt"] === "number" ? value["expiresAt"] : updatedAt + CHAT_TTL_MS;
  return { id, title, createdAt, updatedAt, expiresAt, messages };
}

let mutationChain: Promise<void> = Promise.resolve();

function enqueueMutation<T>(task: () => Promise<T>): Promise<T> {
  const run = mutationChain.then(task, task);
  mutationChain = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

/** Register / refresh this browser session on the server. */
export async function registerSession(session: SessionInfo): Promise<void> {
  const res = await request("/api/sessions", {
    method: "POST",
    body: JSON.stringify({
      sessionId: session.id,
      createdAt: session.createdAt,
      expiresAt: session.expiresAt,
      userAgent: typeof navigator !== "undefined" ? navigator.userAgent : undefined,
    }),
  });
  if (!res.ok) throw new Error(`Session sync failed (${res.status})`);
}

/** Load every chat + message stored in MongoDB for this session. */
export async function fetchSessionChats(sessionId: string): Promise<StoredChat[]> {
  const res = await request(`/api/chats?sessionId=${encodeURIComponent(sessionId)}`);
  if (!res.ok) throw new Error(`Chat fetch failed (${res.status})`);
  const data: unknown = await res.json();
  const list = isRecord(data) && Array.isArray(data["chats"]) ? data["chats"] : [];
  return list.map(normalizeRemoteChat).filter((c): c is StoredChat => c !== null);
}

/** Create or update a chat and all of its messages in MongoDB. */
export function upsertChatRemote(
  sessionId: string,
  chat: StoredChat,
  sessionExpiresAt?: number,
): Promise<void> {
  return enqueueMutation(async () => {
    const res = await request(`/api/chats/${encodeURIComponent(chat.id)}`, {
      method: "PUT",
      body: JSON.stringify({
        sessionId,
        sessionExpiresAt,
        title: chat.title,
        createdAt: chat.createdAt,
        updatedAt: chat.updatedAt,
        expiresAt: chat.expiresAt,
        messages: chat.messages,
      }),
    });
    if (!res.ok) throw new Error(`Chat sync failed (${res.status})`);
  });
}

/** Delete one chat and its messages from MongoDB. */
export function deleteChatRemote(sessionId: string, chatId: string): Promise<void> {
  return enqueueMutation(async () => {
    const res = await request(
      `/api/chats/${encodeURIComponent(chatId)}?sessionId=${encodeURIComponent(sessionId)}`,
      { method: "DELETE" },
    );
    if (!res.ok) throw new Error(`Chat delete failed (${res.status})`);
  });
}

/** Delete all chats + messages for this session from MongoDB. */
export function clearChatsRemote(sessionId: string): Promise<void> {
  return enqueueMutation(async () => {
    const res = await request(`/api/chats?sessionId=${encodeURIComponent(sessionId)}`, {
      method: "DELETE",
    });
    if (!res.ok) throw new Error(`Chat clear failed (${res.status})`);
  });
}
