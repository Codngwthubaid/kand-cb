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
 *   images    { imageId, sessionId, chatId, messageId, prompt, mimeType, cloudinary, createdAt, expiresAt }
 *
 * Generated images are uploaded to Cloudinary; MongoDB stores the Cloudinary
 * public id + secure URL and metadata. `data` remains supported only as a
 * fallback for legacy image documents saved before Cloudinary was added.
 */

import "dotenv/config";
import express from "express";
import { MongoClient } from "mongodb";
import { createHash, randomUUID } from "node:crypto";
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
const CLOUDINARY_CLOUD_NAME = (process.env.CLOUDINARY_CLOUD_NAME || "").trim();
const CLOUDINARY_API_KEY = (process.env.CLOUDINARY_API_KEY || "").trim();
const CLOUDINARY_API_SECRET = (process.env.CLOUDINARY_API_SECRET || "").trim();

const SESSION_TTL_MS = 24 * 60 * 60 * 1000;
const CHAT_TTL_MS = 24 * 60 * 60 * 1000;
const IMAGE_GENERATION_TIMEOUT_MS = 120_000;
const CLOUDINARY_UPLOAD_TIMEOUT_MS = 60_000;
const CLOUDINARY_DESTROY_TIMEOUT_MS = 15_000;
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const MAX_IMAGE_PROMPT_LENGTH = 2048;
const CLOUDINARY_FOLDER = "kand-cb/generated";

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

function isCloudinaryConfigured() {
  return Boolean(CLOUDINARY_CLOUD_NAME && CLOUDINARY_API_KEY && CLOUDINARY_API_SECRET);
}

function cloudinarySignature(params) {
  const payload = Object.keys(params)
    .sort()
    .map((key) => `${key}=${params[key]}`)
    .join("&");
  return createHash("sha1").update(`${payload}${CLOUDINARY_API_SECRET}`).digest("hex");
}

function isCloudinaryUrl(value) {
  if (typeof value !== "string" || !value) return false;
  try {
    const url = new URL(value);
    return (
      url.protocol === "https:" &&
      (url.hostname === "res.cloudinary.com" || url.hostname.endsWith(".cloudinary.com"))
    );
  } catch {
    return false;
  }
}

function extensionForMimeType(mimeType) {
  if (mimeType === "image/png") return "png";
  if (mimeType === "image/webp") return "webp";
  if (mimeType === "image/gif") return "gif";
  return "jpg";
}

/** Upload generated image bytes to Cloudinary with a signed request. */
async function uploadImageToCloudinary(bytes, mimeType, imageId) {
  const timestamp = Math.floor(Date.now() / 1000);
  const publicId = `image-${imageId}`;
  const params = {
    folder: CLOUDINARY_FOLDER,
    public_id: publicId,
    timestamp,
  };
  const signature = cloudinarySignature(params);

  const form = new FormData();
  form.append(
    "file",
    new Blob([bytes], { type: mimeType }),
    `${publicId}.${extensionForMimeType(mimeType)}`,
  );
  form.append("api_key", CLOUDINARY_API_KEY);
  form.append("timestamp", String(timestamp));
  form.append("folder", CLOUDINARY_FOLDER);
  form.append("public_id", publicId);
  form.append("signature", signature);

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), CLOUDINARY_UPLOAD_TIMEOUT_MS);
  let response;
  try {
    response = await fetch(
      `https://api.cloudinary.com/v1_1/${encodeURIComponent(CLOUDINARY_CLOUD_NAME)}/image/upload`,
      {
        method: "POST",
        body: form,
        signal: controller.signal,
      },
    );
  } finally {
    clearTimeout(timeoutId);
  }

  let data = null;
  try {
    data = await response.json();
  } catch {
    // Non-JSON response — handled by the status check below.
  }

  if (!response.ok || !data || !data.secure_url || !data.public_id) {
    throw new Error(
      data?.error?.message || `Cloudinary upload failed with status ${response.status}`,
    );
  }
  if (!isCloudinaryUrl(data.secure_url)) {
    throw new Error("Cloudinary returned an unexpected image URL");
  }

  return {
    publicId: data.public_id,
    secureUrl: data.secure_url,
    assetId: typeof data.asset_id === "string" ? data.asset_id : "",
    width: typeof data.width === "number" ? data.width : null,
    height: typeof data.height === "number" ? data.height : null,
    format: typeof data.format === "string" ? data.format : "",
    bytes: typeof data.bytes === "number" ? data.bytes : bytes.length,
    folder: typeof data.folder === "string" ? data.folder : CLOUDINARY_FOLDER,
    version: typeof data.version === "number" ? data.version : null,
    createdAt: typeof data.created_at === "string" ? data.created_at : null,
  };
}

/** Best-effort removal of a Cloudinary asset when its chat is deleted. */
async function destroyCloudinaryImage(publicId) {
  if (!publicId || !isCloudinaryConfigured()) return false;
  const timestamp = Math.floor(Date.now() / 1000);
  const signature = cloudinarySignature({ public_id: publicId, timestamp });
  const body = new URLSearchParams({
    public_id: publicId,
    timestamp: String(timestamp),
    api_key: CLOUDINARY_API_KEY,
    signature,
  });

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), CLOUDINARY_DESTROY_TIMEOUT_MS);
  try {
    const response = await fetch(
      `https://api.cloudinary.com/v1_1/${encodeURIComponent(CLOUDINARY_CLOUD_NAME)}/image/destroy`,
      {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body,
        signal: controller.signal,
      },
    );
    let data = null;
    try {
      data = await response.json();
    } catch {
      // handled below
    }
    if (!response.ok || !data || (data.result !== "ok" && data.result !== "not found")) {
      console.warn(
        `[server] Cloudinary destroy failed for ${publicId}: ${data?.error?.message || response.status}`,
      );
      return false;
    }
    return true;
  } catch (err) {
    console.warn(`[server] Cloudinary destroy failed for ${publicId}: ${err?.message || err}`);
    return false;
  } finally {
    clearTimeout(timeoutId);
  }
}

async function destroyCloudinaryImages(imageDocs) {
  const publicIds = imageDocs
    .map((doc) => doc?.cloudinary?.publicId || doc?.cloudinaryPublicId)
    .filter((value) => typeof value === "string" && value);
  if (publicIds.length === 0) return;
  await Promise.allSettled(publicIds.map((publicId) => destroyCloudinaryImage(publicId)));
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
    const imageDocs = await images
      .find(
        { sessionId, chatId },
        { projection: { "cloudinary.publicId": 1, cloudinaryPublicId: 1 } },
      )
      .toArray();
    await Promise.all([
      chats.deleteOne({ sessionId, chatId }),
      messages.deleteMany({ sessionId, chatId }),
      images.deleteMany({ sessionId, chatId }),
    ]);
    await destroyCloudinaryImages(imageDocs);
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
    const imageDocs = await images
      .find(
        { sessionId },
        { projection: { "cloudinary.publicId": 1, cloudinaryPublicId: 1 } },
      )
      .toArray();
    await Promise.all([
      chats.deleteMany({ sessionId }),
      messages.deleteMany({ sessionId }),
      images.deleteMany({ sessionId }),
    ]);
    await destroyCloudinaryImages(imageDocs);
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

/**
 * Generate an image through the Cloudflare Worker, upload it to Cloudinary,
 * then store the Cloudinary reference + metadata in MongoDB. Both the worker
 * key and Cloudinary API secret stay on the server and never reach the browser.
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
    if (!isCloudinaryConfigured()) {
      res.status(503).json({
        error:
          "Image storage is not configured on the server (missing CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY or CLOUDINARY_API_SECRET)",
      });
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

    let cloudinary;
    try {
      cloudinary = await uploadImageToCloudinary(bytes, mimeType, imageId);
    } catch (err) {
      console.error(`[server] Cloudinary upload failed: ${err?.message || err}`);
      if (err?.name === "AbortError") {
        res.status(504).json({ error: "Cloudinary upload timed out" });
        return;
      }
      res.status(502).json({ error: "Could not upload generated image to Cloudinary" });
      return;
    }

    try {
      await images.insertOne({
        imageId,
        sessionId,
        chatId,
        messageId,
        prompt: rawPrompt,
        mimeType,
        storage: "cloudinary",
        cloudinary,
        createdAt: now,
        expiresAt: now + CHAT_TTL_MS,
        syncedAt: now,
      });
    } catch (err) {
      // Avoid leaving an orphaned Cloudinary asset if MongoDB rejects the record.
      await destroyCloudinaryImage(cloudinary.publicId);
      throw err;
    }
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

/** Redirect a session's image request to its Cloudinary asset. */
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

    const cloudinaryUrl = doc.cloudinary?.secureUrl || doc.secureUrl;
    if (isCloudinaryUrl(cloudinaryUrl)) {
      res.setHeader("Cache-Control", "private, max-age=86400, immutable");
      res.redirect(302, cloudinaryUrl);
      return;
    }

    // Legacy fallback for image records saved before Cloudinary storage.
    if (doc.data) {
      const bytes = Buffer.isBuffer(doc.data.buffer)
        ? doc.data.buffer
        : Buffer.from(doc.data.buffer ?? []);
      res.setHeader("Content-Type", doc.mimeType || "image/jpeg");
      res.setHeader("Cache-Control", "private, max-age=86400, immutable");
      res.send(bytes);
      return;
    }

    res.status(404).json({ error: "Image not found" });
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
