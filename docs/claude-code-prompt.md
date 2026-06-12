# Claude Code — Project Nimbus Setup Implementation Prompt

> Paste everything below this line into Claude Code.

---

## ROLE & MISSION

You are implementing the foundational setup for **Project Nimbus** — a RAG document workspace built as a portfolio project and interview preparation tool. You are working inside a pnpm monorepo on macOS (M4 MacBook Air).

Your mission is to bring the project from its current partial state to a **fully verified, running baseline** — zero TypeScript errors, Docker DB running, schema pushed, dev server live.

**Do not build any RAG pipeline logic yet.** That is Day 02–08 work. Today is Day 00: infrastructure, config, and schema only.

---

## READ THESE FILES FIRST (before writing a single line)

Read all of these in full before taking any action. They are your source of truth.

```
./docs/Project Nimbus Imp Files/rules.md
./docs/Project Nimbus Imp Files/architecture.md
./docs/Project Nimbus Imp Files/overview.md
./docs/Project Nimbus Imp Files/nimbus-setup-guide.md
./docs/Project Nimbus Imp Files/interfaces.ts
./docs/Project Nimbus Imp Files/schema.ts
./docs/Project Nimbus Imp Files/docker-compose.yml
```

Also read the current state of every file that already exists in the project:
```
./packages/config/src/constants.ts
./packages/config/src/env.ts
./packages/config/src/types.ts
./packages/config/src/index.ts
./packages/config/package.json
./packages/db/src/client.ts
./packages/db/src/index.ts
./packages/db/drizzle.config.ts
./packages/db/package.json
./packages/rag-core/src/index.ts
./packages/rag-core/package.json
./infra/init.sql
./.env.example
./package.json
./pnpm-workspace.yaml
./tsconfig.json
```

---

## CRITICAL DECISION OVERRIDE — READ BEFORE TOUCHING ANY FILE

The reference files in `docs/Project Nimbus Imp Files/` were authored for **Ollama/nomic-embed-text with 768-dimensional vectors**.

**This project uses OpenAI `text-embedding-3-small` which produces 1536-dimensional vectors.**

This override affects exactly two things:

1. `packages/db/src/schema.ts` → the `embedding` column must be `vector(1536)`, NOT `vector(768)`
2. `packages/config/src/constants.ts` → `EMBEDDING_DIM` must be `1536`, NOT `768`

The `OPENAI_EMBEDDING_MODEL` constant must be `'text-embedding-3-small'`.
There is NO `GROQ_EMBEDDING_MODEL` — Groq does not offer embeddings.

Do not deviate from this. If any existing file says 768 or references Ollama for embeddings, correct it.

---

## YOUR OPERATING RULES (from rules.md + architecture.md)

1. **Every I/O function returns `Result<T>`** — never throw in business logic
2. **Every new module gets a JSDoc block** — `@module`, `@description`, pattern callout
3. **Every non-trivial concept gets an `[INTERVIEW ANCHOR]` comment** explaining why it matters in an interview context
4. **Schema-First typing** — always derive TypeScript types from Drizzle schema using `$inferSelect` / `$inferInsert`
5. **Singleton DB client** — always use the `globalThis` hot-reload guard in `client.ts`
6. **Atomic changes** — complete one file fully before moving to the next
7. **Verify before moving on** — after each major step, confirm the expected output before proceeding

---

## TASK LIST — Execute in Strict Order

### TASK 1 — Audit existing files

Read every file listed in "READ THESE FILES FIRST" above. For each file, determine:
- Does it exist?
- Does its content match what `nimbus-setup-guide.md` specifies?
- If not, what specifically is wrong?

Print a clear audit summary before doing anything else. Format:
```
[OK]     packages/config/src/types.ts — matches spec
[WRONG]  packages/config/src/constants.ts — EMBEDDING_DIM is 768, should be 1536
[MISSING] packages/db/src/schema.ts — file does not exist
```

Do not skip this step. The audit output is your task queue.

---

### TASK 2 — Create missing files

Based on your audit, create every missing file. Use the exact content specified in `nimbus-setup-guide.md`.

Files that will likely be missing (verify in Task 1):
- `infra/docker-compose.yml` → copy from `docs/Project Nimbus Imp Files/docker-compose.yml` verbatim (no changes needed)
- `packages/db/src/schema.ts` → use the 1536-dim version from `nimbus-setup-guide.md` (NOT the 768-dim version from docs)
- `packages/rag-core/src/interfaces.ts` → copy from `docs/Project Nimbus Imp Files/interfaces.ts` verbatim

For `schema.ts`, use this exact embedding line:
```typescript
embedding: vector('embedding', 1536),
```
With this comment above it:
```typescript
/**
 * 1536-dim vector for OpenAI text-embedding-3-small.
 * [INTERVIEW ANCHOR] Changing this dimension requires dropping + recreating
 * the column AND re-embedding every document from scratch.
 */
```

---

### TASK 3 — Fix wrong files

For every file flagged `[WRONG]` in your audit, apply the corrections specified in `nimbus-setup-guide.md`.

The most critical corrections to verify:

**`packages/config/src/constants.ts`** must contain:
```typescript
export const EMBEDDING_DIM = 1536;
export const OPENAI_EMBEDDING_MODEL = 'text-embedding-3-small';
export const GROQ_CHAT_MODEL = 'llama-3.3-70b-versatile';
export const MAX_CHUNK_SIZE = 512;
export const CHUNK_OVERLAP = 64;
export const DEFAULT_TOP_K = 10;
export const RERANKED_TOP_K = 5;
export const LATENCY_BUDGET = {
  QUERY_EMBEDDING: 50, VECTOR_SEARCH: 20, RERANKING: 30,
  LLM_FIRST_TOKEN: 600, OVERHEAD: 100, TOTAL: 800,
} as const;
```

**`packages/config/src/env.ts`** must validate:
- `DATABASE_URL` (z.string().url())
- `OPENAI_API_KEY` (z.string().min(1))
- `GROQ_API_KEY` (z.string().min(1))
- `NODE_ENV` (z.enum with default 'development')

**`packages/db/src/client.ts`** must have:
- `globalThis` hot-reload guard
- `prepare: false` in the postgres client options (required for pgvector)
- Import `* as schema` from `./schema`

**`packages/db/drizzle.config.ts`** must:
- Load `.env.local` from project root using dotenv
- Set `dialect: 'postgresql'`
- Point `schema` to `./src/schema.ts`

**`packages/config/src/index.ts`** must export from all three modules:
```typescript
export * from './types';
export * from './constants';
export * from './env';
```

**`packages/db/src/index.ts`** must export:
```typescript
export { db } from './client';
export * from './schema';
```

**`packages/rag-core/src/index.ts`** must export interfaces and stub out future exports:
```typescript
export * from './interfaces';
// Future exports commented out with day references
```

---

### TASK 4 — Verify and fix all `package.json` files

Check each workspace `package.json` against the spec in `nimbus-setup-guide.md`.

**`packages/config/package.json`** must have:
- `"zod": "^3.23.8"` in dependencies

**`packages/db/package.json`** must have:
- `"drizzle-orm": "^0.30.10"` in dependencies
- `"postgres": "^3.4.4"` in dependencies
- `"drizzle-kit": "^0.21.4"` in devDependencies
- `"dotenv"` in dependencies (needed by drizzle.config.ts)
- Scripts: `db:push`, `db:generate`, `db:studio`
- `"@nimbus/config": "workspace:*"` in dependencies

**`packages/rag-core/package.json`** must have:
- `"openai": "^4.52.3"` in dependencies
- `"groq-sdk": "^0.3.3"` in dependencies
- `"gpt-tokenizer": "^2.1.2"` in dependencies
- `"pdf-parse": "^1.1.1"` in dependencies
- `"vitest": "^1.6.0"` in devDependencies
- `"@nimbus/config": "workspace:*"` in dependencies
- `"@nimbus/db": "workspace:*"` in dependencies

If any of these are missing, add them to the appropriate `package.json`.

---

### TASK 5 — Create `.env.local`

Check if `.env.local` exists:
```bash
ls -la .env.local
```

If it does NOT exist, create it from `.env.example`:
```bash
cp .env.example .env.local
```

Then check if `.env.local` already has the correct placeholder keys. It must contain at minimum these three keys (with placeholder values):
```
DATABASE_URL=postgresql://nimbus:nimbus@localhost:5432/nimbus_db
OPENAI_API_KEY=sk-proj-REPLACE_ME
GROQ_API_KEY=gsk_REPLACE_ME
```

The `DATABASE_URL` value above is correct as-is — it matches the Docker Compose credentials.
**Do not fill in real API keys.** Tell the user which keys need to be manually filled in.

---

### TASK 6 — Run `pnpm install`

```bash
pnpm install
```

If it fails, read the error carefully:
- Missing peer dependency → add it to the correct `package.json` and retry
- Workspace resolution error → check `pnpm-workspace.yaml` includes both `apps/*` and `packages/*`
- Node version error → report to user

---

### TASK 7 — Start Docker and verify DB health

```bash
cd infra
docker compose up -d
```

Then poll until healthy (max 60 seconds):
```bash
docker compose ps
```

The `STATUS` for `nimbus_postgres` must show `healthy` before proceeding.
If it shows `starting` after 30 seconds, run:
```bash
docker compose logs postgres
```
and report the error.

Go back to project root:
```bash
cd ..
```

---

### TASK 8 — Push schema to database

```bash
pnpm db:push
```

Expected output contains lines like:
```
Changes applied:
  - Created table documents
  - Created enum document_status
  - Created table chunks
```

If you get a connection error, the Docker container isn't ready. Wait 10 seconds and retry once.

After success, verify the embedding column dimension:
```bash
docker exec -it nimbus_postgres psql -U nimbus -d nimbus_db \
  -c "\d chunks" | grep embedding
```

The output must contain `vector(1536)`. If it shows `vector(768)`, something is wrong with schema.ts — stop and fix it.

---

### TASK 9 — Start the dev server and typecheck

```bash
# In one terminal:
pnpm dev

# In another terminal:
pnpm typecheck
```

`pnpm dev` must start without errors and serve http://localhost:3000.
`pnpm typecheck` must return **zero errors**.

If typecheck has errors, fix them one by one. Common causes:
- Missing export in an `index.ts`
- Import path using `.js` extension instead of omitting it
- Type mismatch between `Chunk` interface and Drizzle schema types

---

### TASK 10 — Write the Day 01 smoke test

Create this file:

**`packages/rag-core/__tests__/smoke.test.ts`**

```typescript
/**
 * @module smoke.test
 * @description Day 01 smoke test — verifies environment and OpenAI connectivity.
 * Run with: pnpm test
 *
 * This is NOT a unit test of business logic.
 * It confirms three things:
 *   1. OPENAI_API_KEY is set and valid
 *   2. text-embedding-3-small returns a 1536-dim vector
 *   3. EMBEDDING_DIM constant matches reality
 */

import { describe, it, expect } from 'vitest';
import OpenAI from 'openai';
import { EMBEDDING_DIM, OPENAI_EMBEDDING_MODEL } from '@nimbus/config';

describe('Day 01 Smoke Test', () => {
  it('EMBEDDING_DIM constant is 1536', () => {
    expect(EMBEDDING_DIM).toBe(1536);
  });

  it('OpenAI embedding returns correct dimension', async () => {
    const apiKey = process.env.OPENAI_API_KEY;
    if (!apiKey || apiKey.includes('REPLACE_ME')) {
      console.warn('Skipping OpenAI test — OPENAI_API_KEY not set');
      return;
    }

    const client = new OpenAI({ apiKey });
    const response = await client.embeddings.create({
      model: OPENAI_EMBEDDING_MODEL,
      input: 'Project Nimbus smoke test',
    });

    const vector = response.data[0].embedding;
    expect(vector).toHaveLength(EMBEDDING_DIM);
    console.log(`✓ Embedding dimension: ${vector.length} (matches EMBEDDING_DIM)`);
  }, 15_000); // 15s timeout for API call
});
```

---

## FINAL VERIFICATION — Print This Checklist

After completing all tasks, run each command and report the result:

```bash
node -v                    # Must be >= v20.x.x
pnpm -v                    # Must be >= 9.x.x
docker ps                  # nimbus_postgres must be "healthy"
pnpm typecheck             # Must print zero errors
```

Then print a checklist in this format:
```
SETUP VERIFICATION
==================
[✅/❌] Node >= 20
[✅/❌] pnpm >= 9
[✅/❌] Docker: nimbus_postgres healthy
[✅/❌] Docker: nimbus_adminer up
[✅/❌] schema.ts: embedding column is vector(1536)
[✅/❌] pnpm db:push completed successfully
[✅/❌] pnpm dev: http://localhost:3000 serves without error
[✅/❌] pnpm typecheck: zero errors
[✅/❌] .env.local exists with DATABASE_URL, OPENAI_API_KEY, GROQ_API_KEY keys
[✅/❌] packages/rag-core/__tests__/smoke.test.ts created
==================
READY FOR DAY 01: [YES/NO]
```

If any item is ❌, fix it before reporting done.

---

## WHAT NOT TO DO

- Do NOT build `repository.ts` — that is Day 02
- Do NOT build any RAG pipeline files (chunker, embedder, retriever, etc.) — that is Day 03–05
- Do NOT modify `apps/web/app/page.tsx` — that is Day 08
- Do NOT install Ollama or reference `nomic-embed-text` anywhere
- Do NOT commit `.env.local` or any file containing real API keys
- Do NOT use `any` type in TypeScript — use proper types or `unknown`
- Do NOT use raw `throw` in business logic — use `Result<T>` from `@nimbus/config`
