/**
 * Anonymous 24-hour browser session.
 *
 * There are no user accounts, so each browser gets a random session id that
 * is kept in localStorage for 24 hours. Chats are written to MongoDB under
 * this session id so every chat + AI response is durably stored even after
 * the local session expires.
 */

import { SESSION_TTL_MS } from "../config";
import type { SessionInfo } from "../types/chat";
import { createId } from "./chatTitle";
import { clearAllChats as clearStoredChats } from "./storage";

const SESSION_STORAGE_KEY = "ai-chatbot.session.v1";

function isSessionInfo(value: unknown): value is SessionInfo {
  if (typeof value !== "object" || value === null) return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v["id"] === "string" &&
    v["id"].length > 0 &&
    typeof v["createdAt"] === "number" &&
    typeof v["expiresAt"] === "number"
  );
}

function createSession(now: number): SessionInfo {
  const session: SessionInfo = {
    id: createId(),
    createdAt: now,
    expiresAt: now + SESSION_TTL_MS,
  };
  try {
    localStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(session));
  } catch {
    // Storage unavailable — session still works for this page load.
  }
  return session;
}

export interface SessionBoot {
  session: SessionInfo;
  /** True when an older session existed but its 24h lifetime had ended. */
  rotated: boolean;
  /** True when this browser had no stored session before this call. */
  isNew: boolean;
}

/** Return the live session, or start a fresh 24-hour session. */
export function getOrCreateSession(now: number = Date.now()): SessionBoot {
  let raw: string | null = null;
  try {
    raw = localStorage.getItem(SESSION_STORAGE_KEY);
  } catch {
    raw = null;
  }

  if (raw !== null) {
    try {
      const parsed: unknown = JSON.parse(raw);
      if (isSessionInfo(parsed) && parsed.expiresAt > now) {
        return { session: parsed, rotated: false, isNew: false };
      }
    } catch {
      // Corrupt value — treat as expired and rotate below.
    }
    // The previous 24h session ended: start a fresh local session. Historical
    // chats stay in MongoDB under the old session id.
    clearStoredChats();
    return { session: createSession(now), rotated: true, isNew: false };
  }

  return { session: createSession(now), rotated: false, isNew: true };
}
