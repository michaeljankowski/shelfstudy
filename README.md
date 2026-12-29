# ShelfStudy

An AI study-notes app. Organize class notes and chat with an AI that has read them —
upload photos of handwritten pages, PDFs, PowerPoints, or Word docs, and ask questions,
get explanations, or generate quizzes from the material.

## What it does

- **Chat grounded in your sources.** Ask questions across a class's notes; answers use only the
  passages that match, found by keyword search with optional vector search.
- **Chats that stay usable.** A class holds many chats. A long chat keeps a rolling summary, so
  early details survive without the prompt growing.
- **Flash cards** on a hand-written spaced-repetition scheduler that is aware of exam dates.
- **Study plans, assignments, a calendar and a study timer.**
- **Search** across folders and classes (Ctrl/Cmd+K).

## Stack

- **Client:** React 19 + Vite + TypeScript
- **Server:** Express + TypeScript
- **Database / storage:** Supabase (Postgres with pgvector, private storage)
- **AI:** OpenAI
- **Deploy:** Docker, nginx, Redis for rate limits, GitHub Actions CI

## Getting started

Requires a Supabase project and an OpenAI API key.

```bash
# Server
cd server
npm install
cp .env.example .env   # fill in OPENAI_API_KEY, SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY
npm run dev             # http://localhost:3000

# Client (separate terminal)
cd client
npm install
npm run dev              # http://localhost:5173, proxies /api to :3000
```

### Run it in containers

Needs `server/.env` and `client/.env.local` with the Supabase URL and anon key.

```bash
docker compose --env-file client/.env.local up --build   # app on http://localhost:8080
```

## Project structure

```
client/     React app — components, API client, types
server/     Express API — routes, services (OpenAI, storage, text extraction), Supabase config
supabase/   Database migrations (apply in order in the Supabase SQL editor)
```

## Scripts

| | Client | Server |
|---|---|---|
| Dev server | `npm run dev` | `npm run dev` |
| Typecheck | `npm run typecheck` | `npm run typecheck` |
| Lint | `npm run lint` | — |
| Build | `npm run build` | `npm run build` |
| Tests | `npm run test:e2e` (Playwright) | `npm test` (Vitest) |
