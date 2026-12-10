# Project Nimbus — Local Setup Guide

This guide runs Nimbus on your own machine against a **disposable local PostgreSQL + pgvector container**. It describes the code as it exists in this repository. It does not ask you to create or overwrite any source files.

> Earlier versions of this guide had copy-paste blocks that overwrote `schema.ts`, `env.ts`, `client.ts`, `types.ts`, and package manifests with day-one versions. Those versions are out of date and would break the current code, so they have been removed. Do not restore them.

**Before you start:** Nimbus has no authentication. Anyone who can reach the dev server can upload, read, and delete documents and use your provider keys. Keep it on `localhost` or a private network, and upload only invented or non-sensitive documents.

---

## 1. Prerequisites

| Tool | Version | Check |
|---|---|---|
| Node.js | ≥ 20 | `node -v` |
| pnpm | 10.33.4 (pinned in root `package.json` → `packageManager`; Corepack can provide it) | `pnpm -v` |
| Docker (Docker Desktop, OrbStack, or similar) with Compose v2 | recent | `docker compose version` |

Needed only for a live demo; the offline checks need neither:
- An **OpenAI API key** for `text-embedding-3-small` embeddings.
- A **Groq API key**. This is required even if you use Anthropic for answers, because HyDE, query decomposition, and the post-answer evaluator always call Groq.
- Optionally, an **Anthropic API key** if you set `AI_PROVIDER=anthropic`.

Live use costs money with each provider. Every chat answer makes at least one embedding call, one generation call, and one Groq evaluation call.

---

## 2. Install and run the offline checks

From the repository root:

```bash
pnpm install --frozen-lockfile
pnpm check        # typecheck → offline mocked tests → Next.js build
```

`pnpm check` needs no database, API keys, or `.env.local`. For the recorded results and what they do and do not prove, see [offline-quality-gate.md](offline-quality-gate.md).

Do **not** run `pnpm test:live` as part of setup. It makes a paid OpenAI call.

---

## 3. Start the local database

`infra/docker-compose.yml` starts:
- `nimbus_postgres`: image `pgvector/pgvector:pg16`, port **5432**, user/password/db `nimbus` / `nimbus` / `nimbus_db`, named volume `nimbus_pg_data`.
- `nimbus_adminer`: a database browser on port **8080**.

`infra/init.sql` runs `CREATE EXTENSION IF NOT EXISTS vector` the first time the volume is created.

```bash
cd infra
docker compose up -d
docker compose ps        # wait until nimbus_postgres shows "healthy"
cd ..
```

Notes:
- If something is already using port 5432 or 8080, stop it or change the port mapping locally. Do not point Nimbus at an existing database you care about.
- The default credentials are for local development only.
- `docker compose down -v` deletes the volume and all Nimbus data. That is safe only because this database is disposable.

---

## 4. Create `.env.local`

```bash
cp .env.example .env.local
```

Edit `.env.local`. `.env.example` currently lacks `OPENAI_API_KEY`, so add it yourself:

```bash
DATABASE_URL=postgresql://nimbus:nimbus@localhost:5432/nimbus_db
OPENAI_API_KEY=<your OpenAI key>
GROQ_API_KEY=<your Groq key>
# Optional — answer generation via Anthropic (Groq is still required):
# AI_PROVIDER=anthropic
# ANTHROPIC_API_KEY=<your Anthropic key>
NODE_ENV=development
NEXT_PUBLIC_APP_URL=http://localhost:3000
```

The full variable list is in the [README](../README.md#environment-variables). `.env.local` is listed in `.gitignore`, so never commit it or paste keys into issues, logs, or docs.

**Demo authentication and separate demo credentials are pending implementation.** The code has no settings for them. Do not add made-up variables expecting them to do anything.

---

## 5. Create the schema

```bash
pnpm db:push
```

This runs `drizzle-kit push` from `packages/db`. It reads `DATABASE_URL` from the repo-root `.env.local`; an exported `DATABASE_URL` takes precedence. It creates these tables from `packages/db/src/schema.ts`:

`documents`, `chunks` (with an `embedding vector(1536)` column), `conversations`, `messages`, `collections`, `document_collections`, `query_logs`, `query_decompositions`.

Important:
- **Check `DATABASE_URL` before running.** drizzle-kit changes whatever database that URL points to, and on schema differences it may ask about changes that lose data. Run it only against the disposable local database.
- **No HNSW vector index or GIN full-text index is created.** The schema does not define them. Searches still work but scan every row, which is fine for a small demo. No index-creation step has been tested for this release.

To confirm the tables exist, open Adminer at http://localhost:8080 (System `PostgreSQL`, Server `postgres`, user/password `nimbus`, database `nimbus_db`) or run:

```bash
docker exec -it nimbus_postgres psql -U nimbus -d nimbus_db -c '\dt'
```

---

## 6. Run the app

```bash
pnpm dev
# → http://localhost:3000
```

The page has a sidebar (conversations, collections, upload, documents) and a Chat / Analytics area. The server checks environment variables when the first route loads and fails with a list of the missing or invalid ones.

Then work through the **manual demo checklist** in [offline-quality-gate.md](offline-quality-gate.md#local-demo-prerequisites-and-checklist). Record the date, what you observed, and any blockers. Do not call the demo verified until you have done this.

---

## 7. Troubleshooting

| Symptom | Likely cause |
|---|---|
| `[nimbus/config] Invalid environment variables` | A required variable is missing or `DATABASE_URL` is not a valid URL. A missing `OPENAI_API_KEY` is common because the template omits it. |
| `[drizzle.config] DATABASE_URL not found` | `.env.local` is missing from the repo root and `DATABASE_URL` is not exported. |
| `relation "documents" does not exist` | `pnpm db:push` has not been run against this database. |
| `type "vector" does not exist` | The pgvector extension is missing. `init.sql` runs only when the volume is first created. Run `CREATE EXTENSION IF NOT EXISTS vector;` in the local database. |
| Document stays `processing` | Ingestion runs in the background inside the dev server process. A restart mid-ingestion leaves it stuck, and re-index refuses `processing` documents (HTTP 409). Delete and re-upload it. |
| Chat returns HTTP 422 | No usable chunks were retrieved. Upload a document, wait for `indexed`, and check the collection scope. |
| "Parent chunks" toggle changes nothing | Expected. App uploads never create parent chunks; see the README limitations. |
