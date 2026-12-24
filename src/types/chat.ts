/** Core domain types for the chatbot. */

export type MessageRole = "user" | "model";

export type ThemePreference = "light" | "dark" | "system";
export type ResolvedTheme = "light" | "dark";

/** Metadata for an AI-generated image stored in MongoDB. */
export interface MessageImage {
  id: string;
  prompt: string;
  mimeType: string;
}

export interface Message {
  id: string;
  role: MessageRole;
  text: string;
  createdAt: number;
  /** Present on AI image messages. */
  image?: MessageImage;
  /** Marks a user message that asked for an image instead of a text reply. */
  imagePrompt?: boolean;
}

/** Composer / generation mode. */
export type GenerationMode = "chat" | "image";

export interface Chat {
  id: string;
  title: string;
  messages: Message[];
  createdAt: number;
  updatedAt: number;
}

/** Shape persisted to localStorage (includes expiry). */
export interface StoredChat extends Chat {
  expiresAt: number;
}

/** Anonymous browser session id used to scope chats in MongoDB. */
export interface SessionInfo {
  id: string;
  createdAt: number;
  expiresAt: number;
}

export type ChatSyncStatus = "saving" | "saved" | "offline";

export type ApiErrorKind =
  | "missing-key"
  | "invalid-key"
  | "quota"
  | "rate-limit"
  | "network"
  | "timeout"
  | "empty"
  | "bad-request"
  | "unavailable"
  | "aborted"
  | "unknown";

export interface FriendlyError {
  kind: ApiErrorKind;
  /** Short heading shown in the UI. */
  title: string;
  /** Longer helpful explanation shown in the UI. */
  message: string;
  /** Whether showing a Retry button makes sense. */
  retryable: boolean;
}

export interface SendMessageOptions {
  signal?: AbortSignal;
  /** Optional system instruction prepended to the API request (not stored). */
  systemPrompt?: string;
  /** Called for each streamed text delta as it arrives from the API. */
  onDelta?: (delta: string) => void;
}

export type ResponseLength = "short" | "moderate" | "detail";
