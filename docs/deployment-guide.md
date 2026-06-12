# Project Nimbus — Deployment Guide

This guide covers three production deployment paths, ordered from simplest to most flexible:

| Path | Frontend | Database | Best for |
|------|----------|----------|----------|
| **Option A** | Vercel | Neon (serverless Postgres + pgvector) | Fastest setup, free tier |
| **Option B** | Vercel | Supabase (managed Postgres + pgvector) | More control, generous free tier |
| **Option C** | Render | Render Postgres | Single-provider, no credit card needed |

All three paths deploy the same Next.js monorepo. The only difference is where the Postgres database lives.

---

## Prerequisites

Before deploying, make sure you have:

- [ ] A [GitHub](https://github.com) account with the Nimbus repo pushed to it
- [ ] An [OpenAI API key](https://platform.openai.com/api-keys) (for embeddings)
- [ ] A [Groq API key](https://console.groq.com) (for LLM generation, free tier available)
- [ ] Optionally: An [Anthropic API key](https://console.anthropic.com) (if using `AI_PROVIDER=anthropic`)
- [ ] Node.js ≥ 20 and pnpm ≥ 9 installed locally (for the schema migration step)

---

## Environment Variables Reference

All three paths require these environment variables set in the hosting platform:

| Variable | Required | Description |
|----------|----------|-------------|
| `DATABASE_URL` | Yes | `postgres://user:pass@host:5432/dbname?sslmode=require` |
| `OPENAI_API_KEY` | Yes | OpenAI key for `text-embedding-3-small` |
| `GROQ_API_KEY` | Yes | Groq key for `llama-3.3-70b-versatile` |
| `ANTHROPIC_API_KEY` | No | Only needed if `AI_PROVIDER=anthropic` |
| `AI_PROVIDER` | No | `groq` (default) or `anthropic` |
| `ANTHROPIC_MODEL` | No | Default: `claude-sonnet-4-6` |
| `NEXT_PUBLIC_APP_URL` | Yes | Your production URL, e.g. `https://nimbus.vercel.app` |

---

## Option A — Vercel + Neon (Recommended)

Neon is a serverless Postgres provider with native pgvector support. Free tier includes 0.5 GB storage and 100 compute hours/month.

### Step 1 — Create a Neon database

1. Go to [neon.tech](https://neon.tech) and sign up.
2. Click **New Project**. Name it `nimbus`.
3. Select region closest to your Vercel deployment (e.g. `US East` for `iad1`).
4. Once created, go to **Connection Details** → select **Pooled connection** → copy the connection string.
   It looks like:
   ```
   postgres://nimbus_owner:xxxx@ep-xxx.us-east-2.aws.neon.tech/nimbusdb?sslmode=require
   ```
5. Enable pgvector:
   - In the Neon dashboard, open the **SQL Editor**.
   - Run:
     ```sql
     CREATE EXTENSION IF NOT EXISTS vector;
     ```
   - Verify with: `SELECT extname, extversion FROM pg_extension WHERE extname = 'vector';`

### Step 2 — Run the schema migration locally

The schema must be pushed once before the app starts. Do this from your local machine pointing at the production database:

```bash
# In the repo root
DATABASE_URL="<your-neon-connection-string>" pnpm db:push
```

This runs Drizzle's `db:push` command which introspects the schema and creates all tables (`documents`, `chunks`, `conversations`, `messages`, `collections`, `document_collections`, `query_logs`) and the HNSW index on `chunks.embedding`.

> **Note:** `db:push` is safe to re-run — it is additive only and will not drop existing data.

### Step 3 — Deploy to Vercel

1. Go to [vercel.com](https://vercel.com) and sign up (or log in).
2. Click **Add New → Project** → Import your GitHub repository.
3. Vercel will auto-detect it as a Next.js project.
4. **Configure the build settings:**
   - Framework Preset: `Next.js` (auto-detected)
   - Root Directory: `apps/web`
   - Build Command: `cd ../.. && pnpm build` *(runs from monorepo root)*
   - Output Directory: `.next` (leave default)
   - Install Command: `cd ../.. && pnpm install --frozen-lockfile`

   > The `cd ../..` is required because Vercel sets the working directory to `apps/web` (the root directory you specified), but `pnpm build` and `pnpm install` must run from the monorepo root so workspace packages (`@nimbus/config`, `@nimbus/db`, `@nimbus/rag-core`) resolve correctly.

5. **Add Environment Variables** (Settings → Environment Variables):

   | Name | Value |
   |------|-------|
   | `DATABASE_URL` | Your Neon connection string |
   | `OPENAI_API_KEY` | `sk-...` |
   | `GROQ_API_KEY` | `gsk_...` |
   | `NEXT_PUBLIC_APP_URL` | `https://<your-project>.vercel.app` |

6. Click **Deploy**. First deploy takes ~2 minutes.

### Step 4 — Verify

Once deployed, open `https://<your-project>.vercel.app`. Upload a PDF and ask a question. If citations appear, the full pipeline is working.

To check database connectivity, visit:
```
https://<your-project>.vercel.app/api/documents
```
It should return `{"documents":[]}` (empty array on a fresh DB).

---

## Option B — Vercel + Supabase

Supabase is a managed Postgres platform with pgvector built-in. Free tier includes 500 MB storage and 2 GB bandwidth/month.

### Step 1 — Create a Supabase project

1. Go to [supabase.com](https://supabase.com) and sign up.
2. Click **New Project**. Fill in:
   - Name: `nimbus`
   - Database Password: generate a strong password and save it
   - Region: closest to your users
3. Wait ~2 minutes for provisioning.
4. Go to **Project Settings → Database**.
   - Under **Connection string**, select **URI** mode and copy the string:
     ```
     postgres://postgres.<project-ref>:password@aws-0-us-east-1.pooler.supabase.com:6543/postgres
     ```
   - Use the **Transaction pooler** (port `6543`) for serverless/edge deployments on Vercel.

### Step 2 — Enable pgvector

Supabase enables pgvector by default since mid-2023. Confirm it:

1. Go to **SQL Editor** in the Supabase dashboard.
2. Run:
   ```sql
   SELECT extname, extversion FROM pg_extension WHERE extname = 'vector';
   ```
3. If no row is returned, run:
   ```sql
   CREATE EXTENSION IF NOT EXISTS vector WITH SCHEMA extensions;
   ```

### Step 3 — Run the schema migration

```bash
DATABASE_URL="<your-supabase-connection-string>" pnpm db:push
```

If you get an SSL error, append `?sslmode=require` to the connection string:
```
postgres://...supabase.com:6543/postgres?sslmode=require
```

### Step 4 — Deploy to Vercel

Follow the same steps as **Option A → Step 3** with the Supabase `DATABASE_URL` instead.

Supabase-specific note: If you see `prepared statement ... already exists` errors at runtime, the Drizzle client is already configured with `prepare: false` in `packages/db/src/client.ts` to prevent this.

---

## Option C — Render (Full-Stack, Single Provider)

Render offers both a web service (Node.js) and a managed Postgres database. No Vercel account needed. Free tier available for both.

### Step 1 — Create a Render Postgres database

1. Go to [render.com](https://render.com) and sign up.
2. Click **New → PostgreSQL**.
3. Fill in:
   - Name: `nimbus-db`
   - Database: `nimbus_db`
   - User: `nimbus`
   - Region: `Oregon (US West)` or your preference
   - Plan: **Free** (limited to 90 days, then $7/month)
4. Click **Create Database** and wait ~1 minute.
5. From the database dashboard, copy the **Internal Database URL** (used by the web service) and the **External Database URL** (used for your local migration).

### Step 2 — Enable pgvector on Render Postgres

Render's managed Postgres (version 16) includes pgvector. Enable it via the Render shell or a one-time migration:

1. In the Render dashboard, go to your database → **Shell** tab.
2. Run:
   ```sql
   CREATE EXTENSION IF NOT EXISTS vector;
   SELECT extname, extversion FROM pg_extension WHERE extname = 'vector';
   ```

### Step 3 — Run the schema migration

Use the **External Database URL** from Render (it ends in `?sslmode=require`):

```bash
DATABASE_URL="<render-external-db-url>" pnpm db:push
```

### Step 4 — Deploy the web service on Render

1. Click **New → Web Service** in Render.
2. Connect your GitHub repository.
3. Fill in the build settings:
   - **Name:** `nimbus-web`
   - **Root Directory:** *(leave blank — build from repo root)*
   - **Environment:** `Node`
   - **Build Command:**
     ```bash
     npm install -g pnpm && pnpm install --frozen-lockfile && pnpm build
     ```
   - **Start Command:**
     ```bash
     pnpm --filter @nimbus/web start
     ```
   - **Node Version:** `20`

4. Add **Environment Variables** (under Advanced → Environment):

   | Name | Value |
   |------|-------|
   | `DATABASE_URL` | Render **Internal** Database URL |
   | `OPENAI_API_KEY` | `sk-...` |
   | `GROQ_API_KEY` | `gsk_...` |
   | `NEXT_PUBLIC_APP_URL` | `https://nimbus-web.onrender.com` |
   | `NODE_ENV` | `production` |

5. Click **Create Web Service**. First deploy takes ~5 minutes.

> **Free tier note:** Render free web services spin down after 15 minutes of inactivity and take ~30 seconds to cold-start on the next request. Upgrade to the Starter plan ($7/month) to keep the service always-on.

---

## Post-Deployment Checklist

Run through these after any deployment:

- [ ] `GET /api/documents` returns `{"documents":[]}` — DB connection works
- [ ] Upload a small PDF (< 1 MB) via the UI — document appears as "Indexing" then "Ready"
- [ ] Ask a question about the uploaded document — response streams with citation chips
- [ ] Toggle HyDE / Decompose / Parent chunks on and confirm they send correctly
- [ ] Dark/light theme toggle persists across page reloads (check localStorage)
- [ ] ⌘K command palette opens and lists the uploaded document

---

## Troubleshooting

### `DATABASE_URL` connection errors at startup
The app uses a lazy Proxy client — connection errors surface on the first DB call, not at import time. Check:
1. The connection string has `?sslmode=require` for all cloud providers.
2. The `DATABASE_URL` env var is set in the hosting platform (not just locally).
3. The schema has been pushed (`pnpm db:push`) before the first request.

### `relation "documents" does not exist`
The schema migration was not run. Execute:
```bash
DATABASE_URL="<production-url>" pnpm db:push
```

### `vector type not found` or `operator does not exist`
pgvector extension is not enabled. Connect to the database and run:
```sql
CREATE EXTENSION IF NOT EXISTS vector;
```

### Vercel build fails: `Cannot find module '@nimbus/config'`
The Root Directory is set to `apps/web` but the Install Command doesn't go up to the monorepo root. Use:
```
Install Command: cd ../.. && pnpm install --frozen-lockfile
Build Command:   cd ../.. && pnpm build
```

### Vercel build fails: `OPENAI_API_KEY is required`
The env validation runs at request time, not build time (guarded by `NEXT_PHASE`). If you're seeing this at build time, check that `SKIP_ENV_VALIDATION` is not set to anything other than `1`, or that `NEXT_PHASE` is being read correctly. This is handled in `packages/config/src/env.ts`.

### Anthropic streaming returns empty responses
Verify `ANTHROPIC_API_KEY` is set and `AI_PROVIDER=anthropic` is in your environment. The `AnthropicGenerator` performs eager key validation and will return a `GENERATOR_MISSING_KEY` error that appears in the chat UI if the key is absent.

### Cold starts on Render free tier
The `/api/documents` health endpoint is a simple DB query — you can use [UptimeRobot](https://uptimerobot.com) (free) to ping it every 5 minutes and prevent cold starts.

---

## Keeping the Schema in Sync After Updates

Every time `packages/db/src/schema.ts` changes (e.g. after adding a table or column), run:

```bash
# Point at production DB
DATABASE_URL="<production-url>" pnpm db:push
```

Drizzle `db:push` is safe to re-run against a live database — it adds columns/tables but never drops them. For destructive changes (dropping a column), use `pnpm db:generate` to generate a migration file and review it manually before applying.

---

## Cost Estimate (Production, Low Traffic)

| Service | Provider | Cost |
|---------|----------|------|
| Frontend hosting | Vercel Hobby | Free |
| Database | Neon Free | Free (0.5 GB) |
| Embeddings | OpenAI `text-embedding-3-small` | ~$0.02 / 1M tokens |
| LLM generation | Groq (free tier) | Free up to rate limits |
| LLM generation | Groq (paid) | ~$0.59 / 1M tokens (Llama 70B) |
| LLM generation | Anthropic Claude Sonnet 4.6 | ~$3 / 1M input + $15 / 1M output |

A typical document upload (50-page PDF ≈ 25,000 tokens) costs roughly **$0.0005** in embeddings. A typical chat query costs roughly **$0.001** in LLM tokens on Groq.
