/**
 * Client for the local API server (server/index.js) that persists chats and
 * messages to MongoDB. Every mutation is applied through an ordered queue so
 * a slower older request can never overwrite a newer chat snapshot.
 */

import { API_BASE_URL, CHAT_TTL_MS } from "../config";
import type {
  FriendlyError,
  Message,
  MessageImage,
  SessionInfo,
  StoredChat,
} from "../types/chat";

const API_TIMEOUT_MS = 12_000;
const IMAGE_REQUEST_TIMEOUT_MS = 130_000;

async function request(
  path: string,
  init: RequestInit = {},
  timeoutMs: number = API_TIMEOUT_MS,
): Promise<Response> {
  const controller = new AbortController();
  let timedOut = false;
  const timer = globalThis.setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  const externalSignal = init.signal;
  const onExternalAbort = (): void => controller.abort();

  if (externalSignal) {
    if (externalSignal.aborted) controller.abort();
    else externalSignal.addEventListener("abort", onExternalAbort, { once: true });
  }

  try {
    return await fetch(`${API_BASE_URL}${path}`, {
      ...init,
      headers: {
        ...(init.body ? { "Content-Type": "application/json" } : {}),
        ...(init.headers ?? {}),
      },
      signal: controller.signal,
    });
  } catch (error) {
    if (timedOut && !externalSignal?.aborted) {
      throw new DOMException("Request timed out", "TimeoutError");
    }
    throw error;
  } finally {
    globalThis.clearTimeout(timer);
    externalSignal?.removeEventListener("abort", onExternalAbort);
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function normalizeRemoteImage(value: unknown): MessageImage | null {
  if (!isRecord(value)) return null;
  const id = typeof value["id"] === "string" ? value["id"] : "";
  const prompt = typeof value["prompt"] === "string" ? value["prompt"] : "";
  const mimeType =
    typeof value["mimeType"] === "string" && value["mimeType"].trim()
      ? value["mimeType"]
      : "image/jpeg";
  if (!id) return null;
  return { id, prompt, mimeType };
}

function normalizeRemoteMessage(value: unknown): Message | null {
  if (!isRecord(value)) return null;
  const id = typeof value["id"] === "string" ? value["id"] : "";
  const text = typeof value["text"] === "string" ? value["text"] : "";
  const role = value["role"] === "user" ? "user" : value["role"] === "model" ? "model" : null;
  const createdAt = typeof value["createdAt"] === "number" ? value["createdAt"] : 0;
  const image = normalizeRemoteImage(value["image"]);
  const imagePrompt = value["imagePrompt"] === true;
  if (!id || (!text && !image) || !role || !createdAt) return null;
  return {
    id,
    role,
    text,
    createdAt,
    ...(image ? { image } : {}),
    ...(imagePrompt ? { imagePrompt: true } : {}),
  };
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

export type ImageErrorKind =
  | "config"
  | "auth"
  | "timeout"
  | "network"
  | "aborted"
  | "bad-request"
  | "unknown";

export class ImageGenerationError extends Error {
  kind: ImageErrorKind;

  constructor(kind: ImageErrorKind, message: string) {
    super(message);
    this.name = "ImageGenerationError";
    this.kind = kind;
  }
}

export function toFriendlyImageError(error: unknown): FriendlyError {
  if (error instanceof ImageGenerationError) {
    switch (error.kind) {
      case "config":
        return {
          kind: "unavailable",
          title: "Image generation not configured",
          message:
            error.message ||
            "Add IMAGE_API_KEY to the backend server environment, then restart it.",
          retryable: false,
        };
      case "auth":
        return {
          kind: "unavailable",
          title: "Image service key rejected",
          message:
            "The Cloudflare Worker rejected the backend's IMAGE_API_KEY. Check that it matches the worker's API_KEY secret.",
          retryable: false,
        };
      case "bad-request":
        return {
          kind: "bad-request",
          title: "Could not create image",
          message: error.message || "Please try a different image prompt.",
          retryable: false,
        };
      case "timeout":
        return {
          kind: "timeout",
          title: "Image generation timed out",
          message: "Image generation took too long. Please try again.",
          retryable: true,
        };
      case "network":
        return {
          kind: "network",
          title: "Connection problem",
          message:
            "Could not reach the image generation server. Please check your connection and try again.",
          retryable: true,
        };
      case "aborted":
        return {
          kind: "aborted",
          title: "Request cancelled",
          message: "Image generation was stopped.",
          retryable: false,
        };
      default:
        return {
          kind: "unavailable",
          title: "Image generation failed",
          message: error.message || "Something went wrong while creating the image. Please try again.",
          retryable: true,
        };
    }
  }
  if (error instanceof DOMException && error.name === "AbortError") {
    return {
      kind: "aborted",
      title: "Request cancelled",
      message: "Image generation was stopped.",
      retryable: false,
    };
  }
  if (error instanceof DOMException && error.name === "TimeoutError") {
    return toFriendlyImageError(new ImageGenerationError("timeout", "Image generation took too long."));
  }
  if (error instanceof TypeError) {
    return toFriendlyImageError(new ImageGenerationError("network", "Could not reach the image server."));
  }
  return {
    kind: "unknown",
    title: "Image generation failed",
    message: "Something went wrong while creating the image. Please try again.",
    retryable: true,
  };
}

/** Public URL for a stored image, scoped to the current browser session. */
export function imageUrlFor(sessionId: string, imageId: string): string {
  return `${API_BASE_URL}/api/images/${encodeURIComponent(imageId)}?sessionId=${encodeURIComponent(
    sessionId,
  )}`;
}

/**
 * Ask the backend to generate an image through the Cloudflare Worker and store
 * it in MongoDB. The backend keeps IMAGE_API_KEY server-side.
 */
export async function generateImageRemote(
  sessionId: string,
  chatId: string,
  messageId: string,
  prompt: string,
  options: { sessionExpiresAt?: number; signal?: AbortSignal } = {},
): Promise<MessageImage> {
  let res: Response;
  try {
    res = await request(
      "/api/images/generate",
      {
        method: "POST",
        body: JSON.stringify({
          sessionId,
          chatId,
          messageId,
          prompt,
          sessionExpiresAt: options.sessionExpiresAt,
        }),
        signal: options.signal,
      },
      IMAGE_REQUEST_TIMEOUT_MS,
    );
  } catch (error) {
    if (error instanceof DOMException && error.name === "TimeoutError") {
      throw new ImageGenerationError("timeout", "Image generation took too long.");
    }
    if (error instanceof DOMException && error.name === "AbortError") {
      throw new ImageGenerationError("aborted", "Image generation was stopped.");
    }
    if (error instanceof TypeError) {
      throw new ImageGenerationError("network", "Could not reach the image server.");
    }
    throw new ImageGenerationError("unknown", "Could not reach the image server.");
  }

  if (!res.ok) {
    let message = "";
    try {
      const data: unknown = await res.json();
      if (isRecord(data) && typeof data["error"] === "string") message = data["error"];
    } catch {
      // ignore non-JSON error body
    }
    if (res.status === 503) {
      throw new ImageGenerationError("config", message || "Image generation is not configured on the server.");
    }
    if (res.status === 401 || res.status === 403) {
      throw new ImageGenerationError("auth", message || "Image service authorization failed.");
    }
    if (res.status === 400) {
      throw new ImageGenerationError("bad-request", message || "The image prompt was rejected.");
    }
    throw new ImageGenerationError(
      "unknown",
      message || `Image generation failed (${res.status}).`,
    );
  }

  let data: unknown;
  try {
    data = await res.json();
  } catch {
    throw new ImageGenerationError("unknown", "The image server returned an invalid response.");
  }
  const image = isRecord(data) && isRecord(data["image"]) ? data["image"] : null;
  const id = image && typeof image["id"] === "string" ? image["id"] : "";
  const returnedPrompt = image && typeof image["prompt"] === "string" ? image["prompt"] : prompt;
  const mimeType =
    image && typeof image["mimeType"] === "string" && image["mimeType"].trim()
      ? image["mimeType"]
      : "image/jpeg";
  if (!id) {
    throw new ImageGenerationError("unknown", "The image server did not return an image id.");
  }
  return { id, prompt: returnedPrompt, mimeType };
}
