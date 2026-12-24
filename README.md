# Kand - CB — Document-style AI Chat Workspace

A clean, Google Docs-inspired AI chat and image workspace built with **React + TypeScript + Vite**, the **Groq API** (OpenAI-compatible Chat Completions), a **Cloudflare Worker** image generator, and a small **Express + MongoDB** API that stores every chat, reply, and generated image for each browser session.

## Features

- Chat with AI or switch the composer to **Image** mode to create a 1024×1024 AI image with FLUX.1 [schnell]
- Generated images are stored in MongoDB and reload with their chat; includes copy-prompt, download, edit-prompt, and regenerate actions
- Groq responses via the OpenAI-compatible Chat Completions API (`https://api.groq.com/openai/v1/chat/completions`)
- Markdown responses: headings, lists, tables, bold/italic, links, inline code + code blocks with copy button + language label
- Animated AI skeleton while generating; duplicate submits blocked
- Stop-generation (request cancellation)
- Friendly error cards with Retry (invalid key, quota, rate limit, network, timeout, empty/blocked response)
- Empty state with clickable suggestion prompts
- Auto-growing composer: `Enter` sends, `Shift+Enter` newline, answer-length chips (Short / Moderate / Detail)
- Copy response button with "Copied ✓" feedback
- Smart auto-scroll (doesn't yank you if you scrolled up)
- Chat history sidebar → drawer on mobile; open / delete / new chat
- Local auto-titles from the first user message (no extra API call)
- Relative timestamps ("Just now", "5 min ago", "Today")
- **Light blue + black UI** inspired by Google Docs, with **light / dark / system** themes
- **Responsive** for phones, tablets, laptops, desktops, and large screens
- Accessible: semantic HTML, ARIA labels, focus states, screen-reader loading states, keyboard navigation
- **MongoDB persistence** keyed by an anonymous 24-hour browser session id

## Tech stack

- React 19 + TypeScript (strict) + Vite
- `react-markdown` + `remark-gfm` for Markdown
- `lucide-react` for icons
- Express 4 + official `mongodb` driver + `dotenv` (API server)
- Browser `localStorage` as an offline-friendly cache
- Plain modern CSS (CSS variables for light/dark theming, no framework)

## Project structure

```text
server/
└── index.js               # Express API + MongoDB persistence (serves dist in production)
src/
├── components/
│   ├── chat/
│   │   ├── ChatContainer.tsx
│   │   ├── MessageList.tsx
│   │   ├── MessageBubble.tsx
│   │   ├── MessageSkeleton.tsx
│   │   ├── ChatInput.tsx
│   │   └── EmptyState.tsx
│   ├── sidebar/
│   │   ├── ChatSidebar.tsx
│   │   └── ChatHistoryItem.tsx
│   └── layout/
│       ├── Header.tsx
│       ├── MobileDrawer.tsx
│       └── SettingsModal.tsx
├── services/
│   ├── groq.ts            # Groq API logic only (no UI)
│   └── api.ts             # MongoDB API client (sessions, chats, messages, images)
├── hooks/
│   ├── useChat.ts
│   ├── useLocalStorage.ts
│   └── useTheme.ts
├── types/
│   └── chat.ts
├── utils/
│   ├── storage.ts         # localStorage cache + 24h expiry
│   ├── session.ts         # anonymous 24h browser session id
│   ├── chatTitle.ts
│   ├── responseLength.ts
│   └── date.ts
├── config.ts              # GROQ_MODEL lives here (single place)
├── App.tsx
├── main.tsx
└── index.css
```

The model name is defined once in `src/config.ts` as `GROQ_MODEL` (currently `openai/gpt-oss-20b`). To switch models, edit only that value.

## Installation

```bash
npm install
```

## Environment setup

Copy the example file and add your keys:

```bash
# Windows (PowerShell)
copy .env.example .env
# macOS/Linux
cp .env.example .env
```

```env
# Client (bundled into the browser)
VITE_GROQ_API_KEY=your_groq_api_key_here
# Optional: public API origin when frontend and API are deployed separately
VITE_API_BASE_URL=

# Server only (never exposed to the browser)
MONGODB_URI=mongodb://user:password@host1:27017,host2:27017,host3:27017/?ssl=true&replicaSet=atlas-xxxxxx-shard-0&authSource=admin
MONGODB_DB_NAME=kand_cb
PORT=8787

# Image generation (server only)
IMAGE_API_URL=https://kand-cb.codngwthubaid.workers.dev/
IMAGE_API_KEY=your_cloudflare_worker_api_key_here
```

`.env` is git-ignored (never commit it).

## Run locally

```bash
npm run dev
```

This starts both the Express API (`http://localhost:8787`) and the Vite dev server (which proxies `/api` to the API).

You can also run them separately:

```bash
npm run dev:server
npm run dev:web
```

## Build & production

```bash
npm run build
npm start
```

`npm start` runs the Express server, which serves the built `dist/` frontend and the `/api` routes on the same origin.

## Deploy frontend and API separately

Vercel can host the Vite frontend, but **it does not run `server/index.js`**. The API server must be deployed to a Node host such as Render, Railway, Fly.io, or a VPS.

### 1. Deploy the API server

- Build command: `npm ci` (or `npm install`)
- Start command: `npm start`
- Health check: `/api/health`
- Environment variables:
  - `MONGODB_URI` — your MongoDB connection string
  - `MONGODB_DB_NAME` — usually `kand_cb`
  - `IMAGE_API_URL` — `https://kand-cb.codngwthubaid.workers.dev/`
  - `IMAGE_API_KEY` — the Cloudflare Worker's `API_KEY` secret (sent only from the backend)
  - `PORT` — only if the host requires it; otherwise the platform-provided value is used
- In MongoDB Atlas, allow the host's egress IPs (or `0.0.0.0/0` for testing).
- Confirm `https://YOUR-API-HOST/api/health` returns `{"ok":true,"db":"connected"}`.

### 2. Deploy the frontend to Vercel

Add these environment variables in **Vercel → Project → Settings → Environment Variables**:

```env
VITE_GROQ_API_KEY=your_groq_key
VITE_API_BASE_URL=https://YOUR-API-HOST
```

- Use the API origin **without a trailing slash** and without `/api`.
- `MONGODB_URI` and `IMAGE_API_KEY` must **not** be added to Vercel — only the backend talks to MongoDB and the image worker.
- Vite embeds `VITE_*` values at build time, so **redeploy after changing them**.
- If the frontend and API share a host, leave `VITE_API_BASE_URL` empty.

### Troubleshooting “Offline · saved locally”

This means the browser could not reach `/api/sessions` or `/api/chats`.

1. Open `https://YOUR-API-HOST/api/health` directly. If it fails, the API server is not running or the Mongo connection failed.
2. Check the browser Network tab: requests should go to `https://YOUR-API-HOST/api/...`, not `https://YOUR-VERCEL-APP.vercel.app/api/...`.
3. Confirm `VITE_API_BASE_URL` is set in Vercel and redeploy the project.
4. Check the API server logs and MongoDB Atlas network access rules.

## Groq API setup

1. Go to the [Groq console](https://console.groq.com/).
2. Sign in and open **API Keys** → **Create API Key**.
3. Copy the key (starts with `gsk_`) into `.env` as `VITE_GROQ_API_KEY`.
4. (Recommended) Set spend/rate limits on the key in the Groq console and monitor usage.
5. Restart `npm run dev` after changing `.env`.

## Image generation

- Switch the composer from **Chat** to **Image**, type a prompt, and press **Create**.
- The browser calls the Express backend (`POST /api/images/generate`), which calls the Cloudflare Worker with `Authorization: Bearer IMAGE_API_KEY` and `{ "prompt": "..." }`.
- The JPEG bytes returned by the worker are stored in the MongoDB `images` collection as BSON `Binary`, keyed by `sessionId`, `chatId`, and `messageId`.
- The chat message stores only image metadata (`id`, `prompt`, `mimeType`) and the browser loads the image through `GET /api/images/:imageId?sessionId=...`.
- Deleting a chat or clearing all chats also deletes its stored images.
- The worker key never reaches the browser, so the feature works on a separate-origin frontend (Vercel + Render) without exposing `IMAGE_API_KEY`.

## MongoDB persistence (session-scoped)

- There are no user accounts. On first load the browser generates a random **session id** stored in `localStorage` for **24 hours**.
- Every chat and every message (user prompts **and** AI responses) is saved to MongoDB with that `sessionId`.
- Collections:
  - `sessions` — `{ sessionId, createdAt, updatedAt, lastSeenAt, expiresAt, userAgent }`
  - `chats` — `{ sessionId, chatId, title, createdAt, updatedAt, expiresAt, syncedAt }`
  - `messages` — `{ sessionId, chatId, messageId, role, text, image?, imagePrompt?, createdAt, position, syncedAt }`
  - `images` — `{ imageId, sessionId, chatId, messageId, prompt, mimeType, data, createdAt, expiresAt }` (JPEG bytes stored as BSON `Binary`)
- API routes:
  - `POST /api/sessions` — register/refresh the session
  - `GET /api/chats?sessionId=...` — all chats + messages for a session
  - `PUT /api/chats/:chatId` — upsert a chat and sync its messages
  - `POST /api/chats/:chatId/messages` — append/update a single message
  - `DELETE /api/chats/:chatId?sessionId=...` — delete one chat + its messages and images
  - `DELETE /api/chats?sessionId=...` — delete all chats for a session (including images)
  - `POST /api/images/generate` — call the image worker, store the image in MongoDB, return image metadata
  - `GET /api/images/:imageId?sessionId=...` — serve a stored image to its owning session
  - `GET /api/health` — health check
- After 24 hours the browser rotates to a fresh session id. Previous chats stay in MongoDB under their original session id.
- `localStorage` remains as an offline cache; if the API is unreachable the UI shows "Offline · saved locally" and resyncs on the next message.
- **Settings → Delete all chats** removes the session's chats from both MongoDB and local storage.

## Important security warning

> `VITE_GROQ_API_KEY` is **bundled into the client JavaScript** and is visible to anyone who opens your site. A Vite `VITE_*` variable is configuration, **not** a secret. Set tight spend/rate limits and rotate the key if it leaks.
>
> `MONGODB_URI` and `IMAGE_API_KEY` are server-only and never sent to the browser. Keep `.env` out of version control and rotate database credentials or the worker key if they are shared publicly.

## Code quality

- `npm run build` passes (strict TS, no `any` in app code).
- `npm run lint` passes.
- Responsibilities are separated: `services/groq.ts` never touches UI; components never call `fetch` directly (API calls live in `services/api.ts`).
