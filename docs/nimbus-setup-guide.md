# Project Nimbus — Complete Setup Guide
> **M4 MacBook Air · pnpm monorepo · Docker · OpenAI Embeddings · Groq LLM · pgvector**

---

## ⚠️ Critical Decision Override (Read First)

Your `docs/schema.ts` was written for **Ollama/nomic-embed-text (768-dim vectors)**.
You chose **OpenAI text-embedding-3-small** — this produces **1536-dim vectors**.

Every file in this guide reflects the **1536-dim OpenAI decision**. Do not mix the two.
If you ever switch back to Ollama, you must re-embed all documents + run a schema migration.

---

## Project State Audit

### ✅ Already Exists (Do Not Touch)
```
apps/web/                     → Next.js 14, Tailwind, TypeScript — intact
packages/config/src/          → constants.ts, env.ts, types.ts, index.ts
packages/db/src/client.ts     → Drizzle client (verify content in Step 3)
packages/db/drizzle.config.ts → Drizzle config (verify in Step 3)
packages/rag-core/src/index.ts
infra/init.sql
pnpm-workspace.yaml
tsconfig.json
```

### ❌ Missing — Must Create
```
infra/docker-compose.yml           → copy from docs/, already correct
packages/db/src/schema.ts          → copy from docs/ BUT change 768 → 1536
packages/rag-core/src/interfaces.ts → copy from docs/, already correct
.env.local                          → create from .env.example
```

### ⚙️ May Need Updating (Verify in Step 3)
```
packages/config/src/constants.ts   → EMBEDDING_DIM must be 1536
packages/config/src/env.ts         → must require OPENAI_API_KEY + GROQ_API_KEY
packages/config/src/types.ts       → must export Result<T>, Chunk, RetrievedChunk
packages/db/package.json           → must have drizzle-orm, postgres
packages/rag-core/package.json     → must have openai, groq-sdk, gpt-tokenizer
```

---

## Step 1 — Prerequisites Check

Open Terminal and run these one by one:

```bash
# Check Node version — must be >= 20
node -v

# Check pnpm version — must be >= 9
pnpm -v

# Check if Docker is running
docker info
```

### If Node < 20:
```bash
# Install nvm if you don't have it
curl -o- https://raw.githubusercontent.com/nvm-sh/nvm/v0.39.7/install.sh | bash
source ~/.zshrc

# Install and use Node 20
nvm install 20
nvm use 20
nvm alias default 20
```

### If pnpm < 9 or missing:
```bash
npm install -g pnpm@latest
```

### If Docker is not installed:
Go to https://www.docker.com/products/docker-desktop/
Download **Docker Desktop for Mac (Apple Silicon)** — the M4 version.
Install it, open it, and wait for the whale icon in your menu bar to stop animating.

Then verify:
```bash
docker -v          # Should print Docker version 24+
docker compose version  # Should print v2.x.x
```

---

## Step 2 — Create the Three Missing Files

### 2a. `infra/docker-compose.yml`

Your `infra/` folder already has `init.sql` but is missing this file.
Copy the exact content from `docs/Project Nimbus Imp Files/docker-compose.yml`:

```bash
cp "./docs/Project Nimbus Imp Files/docker-compose.yml" ./infra/docker-compose.yml
```

Verify the copy worked:
```bash
cat ./infra/docker-compose.yml
# Should show: image: pgvector/pgvector:pg16
```

---

### 2b. `packages/db/src/schema.ts`

**Do NOT copy directly from docs** — the docs version uses `vector(768)` (Ollama).
You need `vector(1536)` for OpenAI. Create the file with the correct dimension:

```bash
cat > ./packages/db/src/schema.ts << 'EOF'
/**
 * @module schema
 * @description Drizzle ORM schema for Project Nimbus.
 * Defines the two core tables: documents and chunks.
 *
 * PATTERN: Schema-First — types are derived from schema, not hand-written.
 * This ensures the TypeScript type and the DB column are always in sync.
 *
 * [INTERVIEW ANCHOR] pgvector stores high-dimensional float arrays as a
 * native Postgres type. The HNSW index enables O(log n) approximate
 * nearest-neighbor search — vastly faster than brute-force O(n * dim).
 *
 * EMBEDDING DIMENSION: 1536 — OpenAI text-embedding-3-small.
 * If switching to Ollama/nomic-embed-text, change to 768 AND re-embed all docs.
 */

import {
  pgTable,
  text,
  integer,
  timestamp,
  pgEnum,
  customType,
  uuid,
} from 'drizzle-orm/pg-core';

// =============================================================
// Custom type: vector(dim)
// Drizzle does not natively support pgvector yet. We use customType
// to map the SQL 'vector(n)' type to number[] in TypeScript.
// Trade-off: We lose dimension type safety, but this is the accepted
// community pattern until Drizzle ships native pgvector support.
// =============================================================
const vector = (name: string, dimensions: number) =>
  customType<{ data: number[]; driverData: string }>({
    dataType() {
      return `vector(${dimensions})`;
    },
    toDriver(value: number[]): string {
      // Serialize JS array → pgvector wire format: "[0.1,0.2,...]"
      return `[${value.join(',')}]`;
    },
    fromDriver(value: string): number[] {
      // Deserialize pgvector wire format → JS number array
      return value
        .slice(1, -1)
        .split(',')
        .map(Number);
    },
  })(name);

// =============================================================
// Enums
// =============================================================

export const documentStatusEnum = pgEnum('document_status', [
  'pending',    // uploaded, not yet processed
  'processing', // FileParser + Chunker + Embedder running
  'indexed',    // all chunks stored in pgvector, ready for retrieval
  'failed',     // pipeline error — see errorMessage for details
]);

// =============================================================
// Tables
// =============================================================

export const documents = pgTable('documents', {
  id: uuid('id').primaryKey().defaultRandom(),
  filename: text('filename').notNull(),
  mimeType: text('mime_type').notNull(),
  status: documentStatusEnum('status').notNull().default('pending'),
  errorMessage: text('error_message'),
  createdAt: timestamp('created_at').notNull().defaultNow(),
  updatedAt: timestamp('updated_at').notNull().defaultNow(),
});

export const chunks = pgTable('chunks', {
  id: uuid('id').primaryKey().defaultRandom(),
  documentId: uuid('document_id')
    .notNull()
    .references(() => documents.id, { onDelete: 'cascade' }),
  content: text('content').notNull(),
  chunkIndex: integer('chunk_index').notNull(),
  /**
   * 1536-dim vector for OpenAI text-embedding-3-small.
   * [INTERVIEW ANCHOR] Changing this dimension requires:
   *   1. A Drizzle migration (ALTER COLUMN — not supported, must DROP + RECREATE)
   *   2. Re-embedding every chunk from scratch
   * This is why choosing your embedding model before schema creation matters.
   */
  embedding: vector('embedding', 1536),
  createdAt: timestamp('created_at').notNull().defaultNow(),
});

// =============================================================
// Exported TypeScript types (schema-first pattern)
// =============================================================
export type DocumentRow = typeof documents.$inferSelect;
export type NewDocumentRow = typeof documents.$inferInsert;
export type ChunkRow = typeof chunks.$inferSelect;
export type NewChunkRow = typeof chunks.$inferInsert;
EOF
```

---

### 2c. `packages/rag-core/src/interfaces.ts`

This one is safe to copy directly from docs — no dimension-specific content:

```bash
cp "./docs/Project Nimbus Imp Files/interfaces.ts" ./packages/rag-core/src/interfaces.ts
```

---

## Step 3 — Verify and Write Config Files

Each subsection below: **first check what you have, then replace if it doesn't match.**

### 3a. `packages/config/src/constants.ts`

```bash
cat ./packages/config/src/constants.ts
```

It must contain these exact values. If it doesn't, overwrite it:

```bash
cat > ./packages/config/src/constants.ts << 'EOF'
/**
 * @module constants
 * @description Shared constants for Project Nimbus.
 * Single source of truth for all magic numbers and model identifiers.
 *
 * [INTERVIEW ANCHOR] Centralising model names and dimensions here means
 * swapping the embedding model is a one-line change — the interface
 * contracts in rag-core do the rest.
 */

// =============================================================
// Embedding
// =============================================================

/**
 * OpenAI text-embedding-3-small → 1536 dimensions.
 * If switching to Ollama/nomic-embed-text, change to 768
 * AND update the vector(1536) column in schema.ts.
 */
export const EMBEDDING_DIM = 1536;
export const OPENAI_EMBEDDING_MODEL = 'text-embedding-3-small';

// =============================================================
// Chunking
// =============================================================
export const MAX_CHUNK_SIZE = 512;   // tokens
export const CHUNK_OVERLAP = 64;     // tokens

// =============================================================
// LLM
// =============================================================
export const GROQ_CHAT_MODEL = 'llama-3.3-70b-versatile';

// =============================================================
// Retrieval
// =============================================================
export const DEFAULT_TOP_K = 10;     // ANN retrieval candidates
export const RERANKED_TOP_K = 5;     // After reranking, pass this many to LLM

// =============================================================
// Latency Budget (milliseconds) — 800ms E2E SLA
// [INTERVIEW ANCHOR] Hard SLA numbers signal production thinking.
// =============================================================
export const LATENCY_BUDGET = {
  QUERY_EMBEDDING:  50,
  VECTOR_SEARCH:    20,
  RERANKING:        30,
  LLM_FIRST_TOKEN: 600,
  OVERHEAD:        100,
  TOTAL:           800,
} as const;
EOF
```

---

### 3b. `packages/config/src/types.ts`

```bash
cat ./packages/config/src/types.ts
```

Must export `Result<T>`, `ok()`, `err()`, `Chunk`, `RetrievedChunk`, `Document`. If not, overwrite:

```bash
cat > ./packages/config/src/types.ts << 'EOF'
/**
 * @module types
 * @description Shared domain types for Project Nimbus.
 *
 * PATTERN: Result Monad — every async I/O function returns Result<T>
 * instead of throwing. Errors become explicit data, not control flow.
 *
 * [INTERVIEW ANCHOR] In Go, this is idiomatic (value, error). In TypeScript,
 * a discriminated union achieves the same thing. The caller must handle
 * both the success and error branch — impossible to silently swallow errors.
 */

// =============================================================
// Result Monad
// =============================================================

export type Ok<T> = { success: true; data: T };
export type Err  = { success: false; error: string };
export type Result<T> = Ok<T> | Err;

/** Constructor for Ok variant */
export const ok  = <T>(data: T): Ok<T>  => ({ success: true,  data  });
/** Constructor for Err variant */
export const err = (error: string): Err => ({ success: false, error });

// =============================================================
// Domain Types
// =============================================================

/**
 * A text segment produced by the Chunker stage.
 * embedding is undefined before the Embedder stage runs.
 */
export interface Chunk {
  id?:         string;    // undefined before DB insert
  documentId:  string;
  content:     string;
  chunkIndex:  number;
  embedding?:  number[];  // undefined until Embedder fills it
}

/**
 * A Chunk enriched with a similarity score after the Retriever stage.
 */
export interface RetrievedChunk extends Chunk {
  id:    string;   // always defined after retrieval
  score: number;   // cosine similarity [0, 1]
}

/**
 * A user-uploaded source document tracked through the ingestion pipeline.
 */
export interface Document {
  id:            string;
  filename:      string;
  mimeType:      string;
  status:        'pending' | 'processing' | 'indexed' | 'failed';
  errorMessage?: string | null;
  createdAt:     Date;
  updatedAt:     Date;
}
EOF
```

---

### 3c. `packages/config/src/env.ts`

```bash
cat ./packages/config/src/env.ts
```

Must validate `DATABASE_URL`, `OPENAI_API_KEY`, `GROQ_API_KEY`. Overwrite if needed:

```bash
cat > ./packages/config/src/env.ts << 'EOF'
/**
 * @module env
 * @description Zod-validated environment variables.
 *
 * PATTERN: Fail Fast — env is validated at module load time.
 * If a required variable is missing, the process throws immediately
 * with a clear error message — not at the line that first uses it.
 *
 * [INTERVIEW ANCHOR] "I use Zod to parse the environment at startup.
 * If DATABASE_URL is missing in production, the deploy fails loudly
 * at boot rather than silently failing the first DB query at runtime."
 */

import { z } from 'zod';

const envSchema = z.object({
  DATABASE_URL:   z.string().url('DATABASE_URL must be a valid postgres:// URL'),
  OPENAI_API_KEY: z.string().min(1, 'OPENAI_API_KEY is required'),
  GROQ_API_KEY:   z.string().min(1, 'GROQ_API_KEY is required'),
  NODE_ENV:       z
    .enum(['development', 'production', 'test'])
    .default('development'),
});

/**
 * Parsed and validated environment variables.
 * Import this instead of process.env anywhere in the monorepo.
 */
export const env = envSchema.parse(process.env);
EOF
```

---

### 3d. `packages/config/src/index.ts`

```bash
cat ./packages/config/src/index.ts
```

Must re-export everything. Overwrite if it doesn't:

```bash
cat > ./packages/config/src/index.ts << 'EOF'
export * from './types';
export * from './constants';
export * from './env';
EOF
```

---

### 3e. `packages/db/src/client.ts`

```bash
cat ./packages/db/src/client.ts
```

Must use the `globalThis` singleton guard to prevent connection pool exhaustion during Next.js hot reloads. Overwrite if it doesn't have this guard:

```bash
cat > ./packages/db/src/client.ts << 'EOF'
/**
 * @module client
 * @description Singleton Drizzle ORM client for Project Nimbus.
 *
 * PATTERN: Singleton — a single Drizzle instance (= single connection pool)
 * shared across the entire Next.js process.
 *
 * [INTERVIEW ANCHOR] Next.js dev mode hot-reloads modules on every file save.
 * Without the globalThis guard, each reload creates a NEW postgres connection pool,
 * eventually exhausting Postgres's max_connections (default: 100).
 * The globalThis trick persists the instance across HMR reloads.
 *
 * In production this guard is harmless — modules load once and stay loaded.
 */

import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import * as schema from './schema';

// TypeScript: extend globalThis with our db key
const globalForDb = globalThis as unknown as {
  db: ReturnType<typeof drizzle> | undefined;
};

function createDrizzleClient() {
  const url = process.env.DATABASE_URL;
  if (!url) {
    throw new Error(
      '[nimbus/db] DATABASE_URL is not set. Add it to .env.local'
    );
  }

  const queryClient = postgres(url, {
    // Disable prepared statements — required for pgvector queries
    prepare: false,
  });

  return drizzle(queryClient, { schema });
}

export const db = globalForDb.db ?? createDrizzleClient();

if (process.env.NODE_ENV !== 'production') {
  globalForDb.db = db;
}
EOF
```

---

### 3f. `packages/db/src/index.ts`

```bash
cat ./packages/db/src/index.ts
```

Should just re-export:

```bash
cat > ./packages/db/src/index.ts << 'EOF'
export { db } from './client';
export * from './schema';
EOF
```

---

### 3g. `packages/rag-core/src/index.ts`

```bash
cat ./packages/rag-core/src/index.ts
```

Should export the interfaces. For now, set it to:

```bash
cat > ./packages/rag-core/src/index.ts << 'EOF'
// Interfaces (Strategy Pattern contracts)
export * from './interfaces';

// Implementations will be exported here as they are built:
// export * from './chunker';    ← Day 03
// export * from './embedder';   ← Day 03
// export * from './retriever';  ← Day 04
// export * from './reranker';   ← Day 04
// export * from './generator';  ← Day 05
// export * from './pipeline';   ← Day 06
EOF
```

---

## Step 4 — Verify Package Dependencies

### 4a. Check root `package.json`

Your root `package.json` already looks correct from the docs.
Run this to check what's actually in each workspace:

```bash
cat ./packages/config/package.json
cat ./packages/db/package.json
cat ./packages/rag-core/package.json
```

### 4b. `packages/config/package.json` — must have `zod`

```bash
cat > ./packages/config/package.json << 'EOF'
{
  "name": "@nimbus/config",
  "version": "0.0.1",
  "private": true,
  "main": "./src/index.ts",
  "types": "./src/index.ts",
  "dependencies": {
    "zod": "^3.23.8"
  },
  "devDependencies": {
    "typescript": "^5.4.5"
  }
}
EOF
```

### 4c. `packages/db/package.json` — must have `drizzle-orm`, `postgres`, `drizzle-kit`

```bash
cat > ./packages/db/package.json << 'EOF'
{
  "name": "@nimbus/db",
  "version": "0.0.1",
  "private": true,
  "main": "./src/index.ts",
  "types": "./src/index.ts",
  "scripts": {
    "db:push":     "drizzle-kit push",
    "db:generate": "drizzle-kit generate",
    "db:studio":   "drizzle-kit studio"
  },
  "dependencies": {
    "@nimbus/config": "workspace:*",
    "drizzle-orm": "^0.30.10",
    "postgres": "^3.4.4"
  },
  "devDependencies": {
    "@types/node": "^20.14.0",
    "drizzle-kit": "^0.21.4",
    "typescript": "^5.4.5"
  }
}
EOF
```

### 4d. `packages/rag-core/package.json` — must have `openai`, `groq-sdk`, `gpt-tokenizer`, `pdf-parse`

```bash
cat > ./packages/rag-core/package.json << 'EOF'
{
  "name": "@nimbus/rag-core",
  "version": "0.0.1",
  "private": true,
  "main": "./src/index.ts",
  "types": "./src/index.ts",
  "scripts": {
    "test": "vitest run"
  },
  "dependencies": {
    "@nimbus/config": "workspace:*",
    "@nimbus/db": "workspace:*",
    "gpt-tokenizer": "^2.1.2",
    "groq-sdk": "^0.3.3",
    "openai": "^4.52.3",
    "pdf-parse": "^1.1.1"
  },
  "devDependencies": {
    "@types/node": "^20.14.0",
    "@types/pdf-parse": "^1.1.4",
    "typescript": "^5.4.5",
    "vitest": "^1.6.0"
  }
}
EOF
```

### 4e. Verify `packages/db/drizzle.config.ts`

```bash
cat ./packages/db/drizzle.config.ts
```

If it's missing or empty, create it:

```bash
cat > ./packages/db/drizzle.config.ts << 'EOF'
import type { Config } from 'drizzle-kit';
import * as dotenv from 'dotenv';
import path from 'path';

// Load .env.local from project root
dotenv.config({ path: path.resolve(process.cwd(), '../../.env.local') });

if (!process.env.DATABASE_URL) {
  throw new Error('[drizzle.config] DATABASE_URL not found. Is .env.local set up?');
}

export default {
  schema:    './src/schema.ts',
  out:       './drizzle',
  dialect:   'postgresql',
  dbCredentials: {
    url: process.env.DATABASE_URL,
  },
} satisfies Config;
EOF
```

---

## Step 5 — Create `.env.local`

```bash
# Create from example
cp .env.example .env.local
```

Now open `.env.local` in your editor and fill in the values:

```bash
# ================================================================
# DATABASE — Docker Compose credentials (matches infra/docker-compose.yml)
# ================================================================
DATABASE_URL=postgresql://nimbus:nimbus@localhost:5432/nimbus_db

# ================================================================
# OPENAI — for text-embedding-3-small (embeddings ONLY)
# Get from: https://platform.openai.com/api-keys
# ================================================================
OPENAI_API_KEY=sk-proj-...

# ================================================================
# GROQ — for llama-3.3-70b-versatile (LLM generation)
# Get from: https://console.groq.com/keys
# ================================================================
GROQ_API_KEY=gsk_...
```

> **Note:** `.env.local` is already in `.gitignore` by Next.js convention. Never commit API keys.

---

## Step 6 — Install All Dependencies

From the project root:

```bash
pnpm install
```

This installs all workspace packages in one shot. You should see output like:
```
Packages: +XXX
Progress: resolved XXXX, ...
Done in Xs
```

---

## Step 7 — Start the Database

```bash
cd infra
docker compose up -d
```

Expected output:
```
[+] Running 3/3
 ✔ Network infra_default         Created
 ✔ Container nimbus_postgres     Started
 ✔ Container nimbus_adminer      Started
```

Verify Postgres is healthy:
```bash
docker compose ps
# STATUS column should show: healthy (not starting)
```

If it shows `starting` for more than 30 seconds, check logs:
```bash
docker compose logs postgres
```

Go back to project root:
```bash
cd ..
```

---

## Step 8 — Push Schema to Database

```bash
pnpm db:push
```

Expected output:
```
[✓] Changes applied:
    - Created table documents
    - Created enum document_status
    - Created table chunks
```

**If you get a connection error:** Docker container isn't healthy yet. Wait 10 seconds and retry.

### Verify the Schema

Open Adminer (the DB browser UI) at **http://localhost:8080**:
```
System:   PostgreSQL
Server:   postgres
Username: nimbus
Password: nimbus
Database: nimbus_db
```

You should see two tables: `documents` and `chunks`.
Click `chunks` → you should see the `embedding` column with type `vector(1536)`.

**Alternatively, verify via psql:**
```bash
docker exec -it nimbus_postgres psql -U nimbus -d nimbus_db -c "\d chunks"
# Should show: embedding | vector(1536) | ...
```

---

## Step 9 — Start the Dev Server

```bash
pnpm dev
```

Expected:
```
▲ Next.js 14.x.x
- Local: http://localhost:3000
✓ Ready in Xs
```

Open http://localhost:3000 — you should see the default Next.js homepage (for now).

---

## Step 10 — TypeScript Sanity Check

```bash
pnpm typecheck
```

This runs `tsc --noEmit` across all packages. Zero errors = setup is correct.

If you get errors, the most common causes are:
- A `package.json` missing a dependency listed above
- A file not saved after editing
- A missing import in `index.ts`

---

## Final Verification Checklist

Run through these in order. Every item must be ✅ before moving to Day 01 tasks.

```
[ ] node -v         → v20.x.x or higher
[ ] pnpm -v         → 9.x.x or higher
[ ] docker ps       → nimbus_postgres is "healthy", nimbus_adminer is "Up"
[ ] pnpm db:push    → ran without errors (tables exist in DB)
[ ] http://localhost:8080 → Adminer shows documents + chunks tables
[ ] chunks table    → embedding column is vector(1536), NOT vector(768)
[ ] pnpm dev        → http://localhost:3000 loads without errors
[ ] pnpm typecheck  → zero TypeScript errors
[ ] .env.local      → has all 3 keys: DATABASE_URL, OPENAI_API_KEY, GROQ_API_KEY
```

---

## What's Next — Day 01 Task List

With setup complete, Day 01 is a short audit-and-fix day:

1. **Fix `packages/config/src/constants.ts`** — confirm `EMBEDDING_DIM = 1536`
2. **Write a smoke test** — a tiny script in `packages/rag-core/__tests__/` that calls the OpenAI embedding endpoint and prints the vector dimension. Confirms your API key works and the 1536-dim assumption is correct.
3. **Review the 8-day roadmap** in `docs/roadmap/` — align on what Day 02 (repository layer) looks like.

Day 02 is where the real code starts: `packages/db/src/repository.ts` — every DB access function for documents and chunks, typed with Drizzle, returning `Result<T>`.

---

*Project Nimbus Setup Guide v1.0 — May 2026*
