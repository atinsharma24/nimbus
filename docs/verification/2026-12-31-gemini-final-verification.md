# Gemini-first final release verification — 2026-12-31

- **Candidate revision:** `5457065` on branch `portfolio/nimbus-quality-pass-20261203` (code/test snapshot; documentation and rendered PDF update committed subsequently).
- **Runtime:** Node `v26.13.0`, pnpm `10.33.4`, Next.js `16.5.3` (Turbopack), React `19.3.1`, TypeScript `5.x`.
- **Disposable database:** `nimbus_final_20261231_pg` at `postgresql://nimbus_demo:disposable_local_only@127.0.0.1:55439/nimbus_demo` (isolated from any existing local databases).
- **Candidate production server:** `http://127.0.0.1:3039` (`AI_PROVIDER=gemini`, `GEMINI_MODEL=gemini-3.5-flash-lite`, shared demo credentials).

## 1. Offline quality gate and dependency audit

1. `pnpm check` — **exit 0**:
   - `pnpm --filter @nimbus/web lint` (`eslint .`): passed with 0 errors.
   - `pnpm -r exec tsc --noEmit`: passed with 0 errors.
   - `@nimbus/rag-core` unit/contract suite (`NIMBUS_LIVE_TESTS=0 vitest run`): **27 files, 234 tests passed** (mocked providers; includes PDF pooled-`Buffer` regression, stream cancellation, runtime guidance, and client-secret boundary checks).
   - `@nimbus/web` frontend helper suite (`node ../../scripts/test-frontend.mjs`): **12 tests passed** (SSE v1 framing, MIME checks, Markdown export, abort/timeout handling).
   - `@nimbus/web` production build (`next build`): compiled and generated routes with Next.js `16.5.3`.
   - Non-blocking warnings observed: Vitest Vite CJS deprecation notice; expected `Warning: Indexing all PDF objects` during invalid-PDF parser test.
2. `pnpm audit --prod` — **exit 0**: `No known vulnerabilities found`.

## 2. Real disposable PostgreSQL / pgvector integration

`NIMBUS_TEST_PGVECTOR=1 NIMBUS_TEST_DATABASE_URL=postgresql://nimbus_demo:disposable_local_only@127.0.0.1:55439/nimbus_demo pnpm --filter @nimbus/rag-core exec vitest run --config vitest.config.ts __tests__/disposable-db.integration.ts` — **exit 0; 1 file, 4 tests passed**:

- Concurrent `claimDocumentReindex` permits exactly one processing claim.
- Failed replacement chunk insert rolls back chunk deletion, preserves `processing` state, and keeps prior chunks searchable via both dense vector similarity (`findSimilarChunks`) and PostgreSQL full-text search (`findChunksByFullText`), then succeeds on subsequent publication.
- PostgreSQL trigger failure on final `indexed` status update rolls back replacement and preserves prior chunks.
- `documentsWithIndexedContent`, `getCollectionDocuments`, and `getQueryStats` return real `Date` instances from raw SQL queries and accurate `hasIndexedContent` booleans.

## 3. Production HTTP boundary check

`node scripts/check-release-boundary.mjs` — **exit 0** (loopback `next start` servers on `127.0.0.1:3107` and `127.0.0.1:3108`, no database or provider env inherited):

- Unconfigured production mode exposes `/api/health` (`200 { status: "alive" }`) and fails closed (`503`) on `/`, `/api/documents`, `/api/chat`, and `/api/health/readiness`.
- Configured production mode rejects unauthenticated requests (`401`, `WWW-Authenticate: Basic`, `Cache-Control: no-store`) across page and API routes.
- Authenticated requests with missing DB/provider config return redacted `503 CONFIGURATION_REQUIRED` / readiness diagnostics (`database: "not_checked"`, `provider: "not_probed"`).
- Cross-origin `POST /api/chat` (`Origin: https://invented-cross-origin.test`) returns `403`, while same-origin loopback `POST` (`Origin: http://127.0.0.1:3108`) is not rejected as cross-origin.

## 4. Live Gemini API verification

Executed against `http://127.0.0.1:3039` with `gemini-embedding-001` (1,536 normalised dimensions) and `gemini-3.5-flash-lite` using synthetic fixtures only, within a conservative US$5 ledger cap (US$4.50 reserved across API and browser verification runs, US$0.50 remaining; no Gemini judge calls):

- `GET /api/health` returned `200`, `GET /api/health/readiness` returned `200 ready`, and `GET /api/capabilities` reported `{"provider":"gemini","generationModel":"gemini-3.5-flash-lite","embeddingModel":"gemini-embedding-001","embeddingDimensions":1536,"features":{"hyde":false,"decomposition":false,"parentChild":false,"evaluation":false}}`.
- `POST /api/documents` with `sample-factory-sop.md` returned `201 {"status":"indexed"}`.
- Collection-scoped `POST /api/chat` for `"When is a customer put on hold?"` returned grounded answer mentioning both `30` days overdue and `credit limit`, returned SOP source metadata, and persisted assistant text matching `GET /api/conversations/:id`.
- Collection-scoped `POST /api/chat` for `"What is the GST rate?"` abstained (`"I do not have enough information."`), returned source metadata, and matched persisted conversation history.
- `POST /api/documents` with synthetic PDF `invented-mascot.pdf` returned `201 {"status":"indexed"}` with `chunkCount: 1`.
- `POST /api/documents/:id/reindex` on `sample-factory-sop.md` returned `200 {"status":"indexed"}`.
- `POST /api/documents` with `application/x-invalid` returned `415`; `POST /api/chat` with `useHyde: true` returned `400`; `DELETE /api/documents/:id` returned `204`.

## 5. Real browser verification (Playwright + Google Chrome)

Executed headless against `http://127.0.0.1:3039` at desktop (`1280x800`) and mobile (`390x844`):

- **Capability-driven UI:** Displays `gemini · gemini-3.5-flash-lite`; `HyDE`, `Decompose`, and `Parent chunks` controls are absent.
- **Failure handling:** Unsupported `.bin` upload shows client validation alert (`Choose a PDF, Markdown (.md), or TXT file.`); invalid PDF bytes trigger `503`, display `"Document could not be parsed..."`, and render a `Failed` status badge after reload.
- **PDF upload, streaming, and sources:** Uploading valid `invented-nimbus.pdf` immediately after the invalid PDF succeeds (`201`/`Ready`); asking `"What is the invented Nimbus mascot?"` streams an answer citing `"blue kite"` with `invented-nimbus.pdf` in `Source documents`.
- **Conversation switching and persistence:** Creating a new chat (`"When is a customer put on hold?"` -> `30` / `credit limit` with `sample-factory-sop.md` source), switching back to the first conversation, and performing a full `page.reload()` reproduces the exact saved assistant answer text.
- **Analytics tab:** Switching to `Analytics` receives `200` from `/api/analytics` (showing `totalQueries: 8`, `p50LatencyMs: 2309`, `p95LatencyMs: 3739` at time of check) with no console `500` errors or uncaught page errors.
- **Mobile (`390x844`):** Zero horizontal overflow (`scrollWidth <= innerWidth`) on chat, open `Documents & history` drawer, and post-switch views; `Send question` touch target measures at least `44x44`; selecting a conversation closes the drawer (`aria-expanded="false"`) and displays the persisted answer.

## 6. Remaining scope limits

- Local/private demo boundary only (`127.0.0.1:3039`, shared credentials, no tenant isolation, no public-production deployment or SLA).
- Request-bound ingestion (`4 MiB`, `8,192` extracted tokenizer tokens); no durable background worker recovery on process death, no OCR or PDF page-level citations, and no persisted historical citation chips.
