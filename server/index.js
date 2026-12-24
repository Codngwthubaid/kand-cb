/**
 * Kand - CB API server
 *
 * Persists chats + messages into MongoDB, scoped by a browser-generated
 * session id. The frontend still mirrors data in localStorage (so the app
 * keeps working offline), but MongoDB is the durable store.
 *
 * Collections:
 *   sessions  { sessionId, createdAt, updatedAt, expiresAt, lastSeenAt, userAgent }
 *   chats     { sessionId, chatId, title, createdAt, updatedAt, expiresAt, syncedAt }
 *   messages  { sessionId, chatId, messageId, role, text, image?, imagePrompt?, createdAt, position, syncedAt }
 *   images    { imageId, sessionId, chatId, messageId, prompt, mimeType, data, createdAt, expiresAt }
 */

import "dotenv/config";
import express from "express";
import { Binary, MongoClient } from "mongodb";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import fs from "node:fs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, "..");

const PORT = Number(process.env.PORT) || 8787;
const MONGODB_URI = (process.env.MONGODB_URI || "").trim();
const MONGODB_DB_NAME = (process.env.MONGODB_DB_NAME || "kand_cb").trim();
const IMAGE_API_URL = (
  process.env.IMAGE_API_URL || "https://kand-cb.codngwthubaid.workers.dev/"
).trim();
const IMAGE_API_KEY = (process.env.IMAGE_API_KEY || "").trim();

const SESSION_TTL_MS = 24 * 60 * 60 * 1000;
const CHAT_TTL_MS = 24 * 60 * 60 * 1000;
const IMAGE_GENERATION_TIMEOUT_MS = 120_000;
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const MAX_IMAGE_PROMPT_LENGTH = 2048;

if (!MONGODB_URI) {
  console.error("[server] MONGODB_URI is missing. Add it to .env (see .env.example).");
  process.exit(1);
}

const client = new MongoClient(MONGODB_URI, {
  serverSelectionTimeoutMS: 10_000,
});

let db;
let sessions;
let chats;
let messages;
let images;

/** Strip quotes/whitespace and reject values that are too long to be ids. */
function cleanId(value, maxLength = 128) {
  if (typeof value !== "string") return "";
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > maxLength) return "";
  return trimmed;
}

function cleanText(value, maxLength = 200_000) {
  if (typeof value !== "string") return "";
  return value.length > maxLength ? value.slice(0, maxLength) : value;
}

function toFiniteNumber(value, fallback) {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function normalizeRole(role) {
  return role === "user" ? "user" : "model";
}

function normalizeImage(raw) {
  if (!raw || typeof raw !== "object") return null;
  const imageId = cleanId(raw.id ?? raw.imageId);
  if (!imageId) return null;
  const prompt = cleanText(typeof raw.prompt === "string" ? raw.prompt : "", MAX_IMAGE_PROMPT_LENGTH);
  const mimeType =
    cleanText(typeof raw.mimeType === "string" ? raw.mimeType : "image/jpeg", 100) || "image/jpeg";
  return { imageId, prompt, mimeType };
}

function normalizeMessages(rawMessages) {
  if (!Array.isArray(rawMessages)) return [];
  const out = [];
  for (let i = 0; i < rawMessages.length; i++) {
    const raw = rawMessages[i];
    if (!raw || typeof raw !== "object") continue;
    const messageId = cleanId(raw.id ?? raw.messageId);
    const text = cleanText(raw.text);
    const image = normalizeImage(raw.image);
    if (!messageId || (!text && !image)) continue;
    out.push({
      messageId,
      role: normalizeRole(raw.role),
      text,
      createdAt: toFiniteNumber(raw.createdAt, Date.now()),
      position: i,
      image,
      imagePrompt: raw.imagePrompt === true,
    });
  }
  return out;
}

function buildMessageUpdate(sessionId, chatId, m, position, now) {
  const set = {
    sessionId,
    chatId,
    messageId: m.messageId,
    role: m.role,
    text: m.text,
    createdAt: m.createdAt,
    position,
    syncedAt: now,
  };
  const unset = {};

  if (m.image) {
    set.image = {
      id: m.image.imageId ?? m.image.id,
      prompt: m.image.prompt ?? "",
      mimeType: m.image.mimeType ?? "image/jpeg",
    };
  } else {
    unset.image = "";
  }

  if (m.imagePrompt) {
    set.imagePrompt = true;
  } else {
    unset.imagePrompt = "";
  }

  return {
    $set: set,
    ...(Object.keys(unset).length > 0 ? { $unset: unset } : {}),
  };
}

function serializeMessage(m) {
  const image = m.image
    ? {
        id: m.image.id ?? m.image.imageId,
        prompt: m.image.prompt ?? "",
        mimeType: m.image.mimeType ?? "image/jpeg",
      }
    : null;
  return {
    id: m.messageId ?? m.id,
    role: normalizeRole(m.role),
    text: m.text ?? "",
    createdAt: m.createdAt,
    ...(image ? { image } : {}),
    ...(m.imagePrompt ? { imagePrompt: true } : {}),
  };
}

async function ensureIndexes() {
  await Promise.all([
    sessions.createIndex({ sessionId: 1 }, { unique: true }),
    sessions.createIndex({ expiresAt: 1 }),
    chats.createIndex({ sessionId: 1, chatId: 1 }, { unique: true }),
    chats.createIndex({ sessionId: 1, updatedAt: -1 }),
    messages.createIndex({ sessionId: 1, chatId: 1, messageId: 1 }, { unique: true }),
    messages.createIndex({ sessionId: 1, createdAt: 1 }),
    images.createIndex({ imageId: 1 }, { unique: true }),
    images.createIndex({ sessionId: 1, chatId: 1 }),
    images.createIndex({ sessionId: 1, createdAt: 1 }),
  ]);
}

async function connectDb() {
  await client.connect();
  db = client.db(MONGODB_DB_NAME);
  sessions = db.collection("sessions");
  chats = db.collection("chats");
  messages = db.collection("messages");
  images = db.collection("images");
  await db.command({ ping: 1 });
  await ensureIndexes();
  console.log(`[server] Connected to MongoDB database "${MONGODB_DB_NAME}"`);
}

async function touchSession(sessionId, requestedExpiresAt, req) {
  const now = Date.now();
  const expiresAt = toFiniteNumber(requestedExpiresAt, now + SESSION_TTL_MS);
  await sessions.updateOne(
    { sessionId },
    {
      $set: {
        updatedAt: now,
        lastSeenAt: now,
        expiresAt,
        ...(req?.headers?.["user-agent"]
          ? { userAgent: cleanText(String(req.headers["user-agent"]), 500) }
          : {}),
      },
      $setOnInsert: {
        sessionId,
        createdAt: now,
      },
    },
    { upsert: true },
  );
}

async function upsertChatDocument(sessionId, chatId, body, req) {
  const now = Date.now();
  const createdAt = toFiniteNumber(body.createdAt, now);
  const updatedAt = toFiniteNumber(body.updatedAt, now);
  const expiresAt = toFiniteNumber(body.expiresAt, updatedAt + CHAT_TTL_MS);
  const title = cleanText(typeof body.title === "string" ? body.title.trim() : "New chat", 300) || "New chat";
  const normalizedMessages = normalizeMessages(body.messages);

  await chats.updateOne(
    { sessionId, chatId },
    {
      $set: {
        sessionId,
        chatId,
        title,
        createdAt,
        updatedAt,
        expiresAt,
        syncedAt: now,
      },
    },
    { upsert: true },
  );

  if (normalizedMessages.length > 0) {
    const ops = normalizedMessages.map((m) => ({
      updateOne: {
        filter: { sessionId, chatId, messageId: m.messageId },
        update: buildMessageUpdate(sessionId, chatId, m, m.position, now),
        upsert: true,
      },
    }));
    await messages.bulkWrite(ops, { ordered: false });

    // Drop messages that were removed client-side (e.g. regenerate trims).
    const keepIds = normalizedMessages.map((m) => m.messageId);
    await messages.deleteMany({
      sessionId,
      chatId,
      messageId: { $nin: keepIds },
    });
  } else {
    await messages.deleteMany({ sessionId, chatId });
  }

  await touchSession(sessionId, body.sessionExpiresAt, req);

  return {
    id: chatId,
    title,
    createdAt,
    updatedAt,
    expiresAt,
    messages: normalizedMessages.map((m) => ({
      ...serializeMessage(m),
      createdAt: m.createdAt,
    })),
  };
}

const app = express();
app.disable("x-powered-by");
app.use(express.json({ limit: "10mb" }));

// Basic CORS for separate-origin deployments (same-origin via Vite proxy needs none).
app.use((req, res, next) => {
  const origin = req.headers.origin;
  if (origin) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Vary", "Origin");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type");
    res.setHeader("Access-Control-Allow-Methods", "GET,POST,PUT,DELETE,OPTIONS");
  }
  if (req.method === "OPTIONS") {
    res.status(204).end();
    return;
  }
  next();
});

function requireDb(_req, res, next) {
  if (!db) {
    res.status(503).json({ error: "Database not connected" });
    return;
  }
  next();
}

app.get("/api/health", (_req, res) => {
  res.json({ ok: true, db: db ? "connected" : "disconnected" });
});

/** Register / refresh a browser session. */
app.post("/api/sessions", requireDb, async (req, res, next) => {
  try {
    const sessionId = cleanId(req.body?.sessionId);
    if (!sessionId) {
      res.status(400).json({ error: "sessionId is required" });
      return;
    }
    const now = Date.now();
    const clientCreatedAt = toFiniteNumber(req.body?.createdAt, now);
    const clientExpiresAt = toFiniteNumber(req.body?.expiresAt, clientCreatedAt + SESSION_TTL_MS);
    await sessions.updateOne(
      { sessionId },
      {
        $set: {
          updatedAt: now,
          lastSeenAt: now,
          expiresAt: clientExpiresAt,
          ...(req.body?.userAgent
            ? { userAgent: cleanText(String(req.body.userAgent), 500) }
            : {}),
        },
        $setOnInsert: {
          sessionId,
          createdAt: clientCreatedAt,
        },
      },
      { upsert: true },
    );
    res.json({ ok: true, sessionId, expiresAt: clientExpiresAt });
  } catch (err) {
    next(err);
  }
});

/** All chats (with messages) for one session, newest first. */
app.get("/api/chats", requireDb, async (req, res, next) => {
  try {
    const sessionId = cleanId(req.query?.sessionId);
    if (!sessionId) {
      res.status(400).json({ error: "sessionId is required" });
      return;
    }

    const chatDocs = await chats
      .find({ sessionId })
      .sort({ updatedAt: -1 })
      .toArray();
    const chatIds = chatDocs.map((c) => c.chatId);
    const messageDocs = chatIds.length
      ? await messages
          .find({ sessionId, chatId: { $in: chatIds } })
          .sort({ chatId: 1, position: 1, createdAt: 1 })
          .toArray()
      : [];

    const byChat = new Map();
    for (const m of messageDocs) {
      let list = byChat.get(m.chatId);
      if (!list) {
        list = [];
        byChat.set(m.chatId, list);
      }
      list.push(serializeMessage(m));
    }

    res.json({
      chats: chatDocs.map((c) => ({
        id: c.chatId,
        title: c.title,
        createdAt: c.createdAt,
        updatedAt: c.updatedAt,
        expiresAt: c.expiresAt,
        messages: byChat.get(c.chatId) || [],
      })),
    });
  } catch (err) {
    next(err);
  }
});

/** Create or update a chat and sync its messages. */
app.put("/api/chats/:chatId", requireDb, async (req, res, next) => {
  try {
    const chatId = cleanId(req.params.chatId);
    const sessionId = cleanId(req.body?.sessionId);
    if (!chatId || !sessionId) {
      res.status(400).json({ error: "chatId and sessionId are required" });
      return;
    }
    const chat = await upsertChatDocument(sessionId, chatId, req.body, req);
    res.json({ ok: true, chat });
  } catch (err) {
    next(err);
  }
});

/** Append/update a single message (used for incremental writes). */
app.post("/api/chats/:chatId/messages", requireDb, async (req, res, next) => {
  try {
    const chatId = cleanId(req.params.chatId);
    const sessionId = cleanId(req.body?.sessionId);
    const message = req.body?.message;
    if (!chatId || !sessionId || !message || typeof message !== "object") {
      res.status(400).json({ error: "chatId, sessionId and message are required" });
      return;
    }
    const normalized = normalizeMessages([message]);
    if (normalized.length === 0) {
      res.status(400).json({ error: "message.id, message.text or message.image is required" });
      return;
    }
    const m = normalized[0];
    const now = Date.now();
    const count = await messages.countDocuments({ sessionId, chatId });
    await messages.updateOne(
      { sessionId, chatId, messageId: m.messageId },
      buildMessageUpdate(sessionId, chatId, m, count, now),
      { upsert: true },
    );
    await chats.updateOne(
      { sessionId, chatId },
      {
        $set: { updatedAt: m.createdAt, syncedAt: now },
        $setOnInsert: {
          sessionId,
          chatId,
          title: "New chat",
          createdAt: m.createdAt,
          expiresAt: m.createdAt + CHAT_TTL_MS,
        },
      },
      { upsert: true },
    );
    await touchSession(sessionId, req.body?.sessionExpiresAt, req);
    res.status(201).json({ ok: true });
  } catch (err) {
    next(err);
  }
});

/** Delete one chat and all its messages for a session. */
app.delete("/api/chats/:chatId", requireDb, async (req, res, next) => {
  try {
    const chatId = cleanId(req.params.chatId);
    const sessionId = cleanId(req.query?.sessionId ?? req.body?.sessionId);
    if (!chatId || !sessionId) {
      res.status(400).json({ error: "chatId and sessionId are required" });
      return;
    }
    await Promise.all([
      chats.deleteOne({ sessionId, chatId }),
      messages.deleteMany({ sessionId, chatId }),
      images.deleteMany({ sessionId, chatId }),
    ]);
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

/** Delete all chats and messages for one session. */
app.delete("/api/chats", requireDb, async (req, res, next) => {
  try {
    const sessionId = cleanId(req.query?.sessionId ?? req.body?.sessionId);
    if (!sessionId) {
      res.status(400).json({ error: "sessionId is required" });
      return;
    }
    await Promise.all([
      chats.deleteMany({ sessionId }),
      messages.deleteMany({ sessionId }),
      images.deleteMany({ sessionId }),
    ]);
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

/**
 * Generate an image through the Cloudflare Worker, then store the JPEG bytes
 * in MongoDB so it can be reloaded with the chat. The worker API key stays on
 * the server and is never sent to the browser.
 */
app.post("/api/images/generate", requireDb, async (req, res, next) => {
  try {
    const sessionId = cleanId(req.body?.sessionId);
    const chatId = cleanId(req.body?.chatId);
    const messageId = cleanId(req.body?.messageId);
    const rawPrompt = typeof req.body?.prompt === "string" ? req.body.prompt.trim() : "";

    if (!sessionId || !chatId || !messageId || !rawPrompt) {
      res.status(400).json({ error: "sessionId, chatId, messageId and prompt are required" });
      return;
    }
    if (rawPrompt.length > MAX_IMAGE_PROMPT_LENGTH) {
      res.status(400).json({
        error: `Prompt is too long (max ${MAX_IMAGE_PROMPT_LENGTH} characters)`,
      });
      return;
    }
    if (!IMAGE_API_KEY) {
      res
        .status(503)
        .json({ error: "Image generation is not configured on the server (missing IMAGE_API_KEY)" });
      return;
    }

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), IMAGE_GENERATION_TIMEOUT_MS);
    let upstream;
    try {
      upstream = await fetch(IMAGE_API_URL, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${IMAGE_API_KEY}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ prompt: rawPrompt }),
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timeoutId);
    }

    if (!upstream.ok) {
      let details = "";
      try {
        const data = await upstream.json();
        if (data && typeof data === "object" && typeof data.error === "string") {
          details = data.error;
        }
      } catch {
        // Upstream did not return JSON — keep the status-only message.
      }
      console.error(
        `[server] Image API failed (${upstream.status})${details ? `: ${details}` : ""}`,
      );
      const unauthorized = upstream.status === 401 || upstream.status === 403;
      res.status(502).json({
        error: unauthorized
          ? "The image service rejected the server's API key"
          : details || `Image service returned status ${upstream.status}`,
      });
      return;
    }

    const contentType = (upstream.headers.get("content-type") || "image/jpeg")
      .split(";")[0]
      .trim()
      .toLowerCase();
    const mimeType = contentType.startsWith("image/") ? contentType : "";
    if (!mimeType) {
      res.status(502).json({ error: "Image service returned a non-image response" });
      return;
    }

    const bytes = Buffer.from(await upstream.arrayBuffer());
    if (bytes.length === 0) {
      res.status(502).json({ error: "Image service returned an empty image" });
      return;
    }
    if (bytes.length > MAX_IMAGE_BYTES) {
      res.status(413).json({ error: "Generated image is too large to store" });
      return;
    }

    const imageId = randomUUID();
    const now = Date.now();
    await images.insertOne({
      imageId,
      sessionId,
      chatId,
      messageId,
      prompt: rawPrompt,
      mimeType,
      data: new Binary(bytes),
      createdAt: now,
      expiresAt: now + CHAT_TTL_MS,
      syncedAt: now,
    });
    await touchSession(sessionId, req.body?.sessionExpiresAt, req);

    res.status(201).json({
      ok: true,
      image: { id: imageId, prompt: rawPrompt, mimeType },
    });
  } catch (err) {
    if (err?.name === "AbortError") {
      res.status(504).json({ error: "Image generation timed out" });
      return;
    }
    next(err);
  }
});

/** Serve a stored generated image to its owning session. */
app.get("/api/images/:imageId", requireDb, async (req, res, next) => {
  try {
    const imageId = cleanId(req.params.imageId);
    const sessionId = cleanId(req.query?.sessionId);
    if (!imageId || !sessionId) {
      res.status(400).json({ error: "imageId and sessionId are required" });
      return;
    }

    const doc = await images.findOne({ imageId, sessionId });
    if (!doc) {
      res.status(404).json({ error: "Image not found" });
      return;
    }

    const bytes = Buffer.isBuffer(doc.data?.buffer)
      ? doc.data.buffer
      : Buffer.from(doc.data?.buffer ?? []);
    res.setHeader("Content-Type", doc.mimeType || "image/jpeg");
    res.setHeader("Cache-Control", "private, max-age=86400, immutable");
    res.send(bytes);
  } catch (err) {
    next(err);
  }
});

// Serve the built frontend when available (production: `npm run build && npm start`).
const distDir = path.join(ROOT_DIR, "dist");
if (fs.existsSync(distDir)) {
  app.use(express.static(distDir));
  app.get(/^(?!\/api(?:\/|$)).*/, (_req, res) => {
    res.sendFile(path.join(distDir, "index.html"));
  });
}

// JSON error handler.
app.use((err, _req, res, _next) => {
  console.error("[server] Request failed:", err?.message || err);
  if (res.headersSent) return;
  res.status(500).json({ error: "Internal server error" });
});

async function start() {
  try {
    await connectDb();
  } catch (err) {
    console.error("[server] MongoDB connection failed:", err?.message || err);
    process.exit(1);
  }
  const server = app.listen(PORT, () => {
    console.log(`[server] API listening on http://localhost:${PORT}`);
  });

  const shutdown = async () => {
    server.close();
    try {
      await client.close();
    } catch {
      // ignore
    }
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

start();
