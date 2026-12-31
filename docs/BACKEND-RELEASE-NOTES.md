# Nimbus V1 backend release slice — 2026-12-07

This local slice targets a deliberately disposable PostgreSQL/pgvector database and explicitly configured provider credentials. No deployment, paid calls, database provisioning/schema changes or credential inspection were performed. The original 106 offline cases remain; the new cases use invented content and mocked I/O. A successful offline gate does not verify live answer quality or provider access.

## Source diagnosis of likely hosted HTTP 500

These are source-derived causes, not findings from Vercel logs or a live project:

- The config barrel eagerly validated every required variable during route module loading. Missing configuration could prevent handlers from returning JSON. Validation is now lazy and middleware returns a redacted `503 CONFIGURATION_REQUIRED` with variable names only.
- The root `.env.example` omitted `OPENAI_API_KEY`, although every upload/query needs OpenAI embeddings. Generation uses `AI_PROVIDER=groq` by default; Anthropic mode now requires only its own generation key plus OpenAI, not a Groq key too. Optional HyDE/decomposition/evaluation adapters still use Groq.
- Next runs from `apps/web`; a root `.env.local` used by Drizzle is not automatically the web app's runtime environment. Export variables in the invoking shell or configure `apps/web/.env.local` locally; configure server environment variables in the intended hosting environment separately. Never copy credentials into source or `NEXT_PUBLIC_*`.
- Next 14.2.35 does not support top-level `serverExternalPackages`. Use `experimental.serverComponentsExternalPackages` for `postgres` and `pdf-parse`. This also keeps pdf-parse's Node entry point out of the webpack bundle.
- A reachable PostgreSQL URL alone is insufficient: the extension and repository tables/columns must exist, including `raw_content`, `parent_chunk_id`, collections, analytics and decomposition tables. Readiness now probes the schema with a read-only `LIMIT 0` query; it returns no document rows or driver details.
- The old detached upload/reindex task could be frozen when a serverless response finished, leaving pending/processing documents. Ingestion is now awaited before success is returned. Requests remain subject to the host's timeout; there is no durable queue.

## Access boundary and operational contract

`GET /api/health` is public liveness only: `200 {"status":"alive"}`. It performs no DB/provider calls and claims no readiness.

Every other app page and API path passes through middleware. In production, on Vercel (even a development-mode preview), or whenever either demo credential variable is configured, both `NIMBUS_DEMO_USER` and `NIMBUS_DEMO_PASSWORD` (at least 24 characters) are required. Missing/incomplete settings fail closed with `503 ACCESS_NOT_CONFIGURED`. A missing or wrong HTTP Basic credential returns `401 AUTH_REQUIRED` and a browser login challenge. The browser reuses that credential for same-origin API calls. No frontend credential storage or provider-key exposure is needed. Cross-origin writes return `403 ORIGIN_FORBIDDEN`; authenticated data responses are marked `no-store`.

Use a random ASCII password, a username without a colon, HTTPS, and a small trusted demo group. This is one shared workspace: credential holders can read/delete all documents, collections, conversations and analytics and can incur provider costs. It is not tenant isolation, public signup, a spend cap or a distributed rate limiter. Do not share the demo credential publicly. Provider-level budget/quota controls remain an operator prerequisite; no account settings were changed. Local unconfigured development keeps its existing behavior; do not expose a development server to the internet.

`GET /api/health/readiness` requires the same authentication. It returns:

```json
{"status":"ready","issues":[],"database":"ready","provider":"not_probed","action":"Run an authorized synthetic upload and question to verify provider access."}
```

HTTP 200 means config syntax and DB schema probe passed. HTTP 503 means not ready; `issues` contains variable names and `database` is `not_checked` or `unavailable`. Keys, database URLs/hosts, document text, SQL and exception bodies are never included. Provider credentials, model availability, quota and network access are deliberately **not** tested by readiness. Readiness connects to the selected DB only when invoked with syntactically valid configuration; this endpoint was tested offline with a mock probe.

## UI integration contract (no shared frontend edits)

- Upload: `POST /api/documents` remains multipart with a `file` field. TXT, Markdown and PDF remain supported. The file limit is now **4 MiB**, leaving multipart headroom below Vercel's request-body ceiling. A host may reject oversized requests before Nimbus; clients must handle non-JSON errors too. MIME type is client supplied, not trusted content detection. Scanned PDFs have no OCR.
- Successful upload now returns **201** `{documentId, filename, status:"indexed"}` after indexing, rather than 202/pending. Preserve the existing fields, accept any successful 2xx status, and show an in-flight state until the request ends. Existing list/detail polling remains supported.
- `POST /api/documents/:id/reindex` now returns **200** `{documentId,status:"indexed",message}` after completion. An atomic DB claim rejects pending/processing or concurrent retry requests with **409** before deleting chunks. Reindex still deletes old chunks before rebuilding; a failed retry can temporarily remove searchable content.
- Ingestion failures return **503** with `{error,code}` and allowlisted guidance. Failed document list/detail errors are redacted, including legacy stored errors. Parser/chunker failures describe readable synthetic TXT/Markdown as the recovery path. A disconnected client/host timeout can leave `processing`; inspect the disposable DB and re-upload rather than repeatedly retrying a locked record.
- Chat request fields, ordinary SSE tokens/citations, `X-Conversation-Id` and `X-Pipeline-Latency-Ms` are preserved. No matching content stays **422** with the original message; ordinary returned pipeline failures retain **500** and add `X-Nimbus-Action` guidance. Unexpected startup errors become a redacted **503**. DB failure saving the user turn stops before provider usage.
- If generation fails after HTTP 200, the terminal event is `event: error` with JSON data `{code:"STREAM_INTERRUPTED",error:"Answer interrupted. Check provider access and retry."}`. It is not followed by `[DONE]` and partial text is not stored as a completed assistant message. Treat it as an interrupted answer, offer retry, and do not infer success from HTTP 200 alone. A client disconnect may prevent this event from arriving.
- API errors remain `{error:...}` compatible; new `code`/`issues` fields are optional additions. Handle 401 with the browser challenge, 403 as a blocked origin, and 503 with the provided guidance. Never display/log provider bodies or server secrets.

## Ingestion and deployment details

Parent-only context chunks are no longer embedded instead of their children. Persisted rows retain generated chunk IDs so child `parentChunkId` references resolve during expansion. Indexed status is reported only after its DB update succeeds. Retrieval ordering and no-context behavior are preserved.

Provider SDK requests have a 20-second timeout and no automatic retries; explicit user retry avoids hidden repeated paid work. Upload, retry and chat declare Node runtime and a 60-second function budget. Multi-step/decomposed/evaluated requests may exceed that budget: use small synthetic files and ordinary chat for the initial demo. The hosting plan's actual timeout remains authoritative. DB pools use two connections, five-second connection timeout, ten-second statement timeout and idle cleanup, with prepared statements disabled for pooler compatibility. Supply a provider-approved PostgreSQL URL/TLS policy; no insecure TLS bypass is installed.

Assistant persistence and optional Groq evaluation run within stream completion rather than detached after return. Anthropic-only installs save answers without attempting a Groq judge. Historical SSE text extraction limitations remain; this slice does not rewrite the protocol or infer missing metrics.

For Vercel, select **Next.js**, set the project root to `apps/web`, and include workspace files outside that directory. Use the pinned pnpm workspace install from the repository root (`pnpm install --frozen-lockfile`); build with `pnpm --filter @nimbus/web build`, and use the app's `.next` output. Set server variables in the intended environment scope and redeploy only as a separately authorized action. Do not set `SKIP_ENV_VALIDATION` as a production workaround; configuration diagnostics do not honor that flag. No Vercel account/project settings were read or changed here.

## Disposable DB and later authorized live verification

The opt-in `infra/docker-compose.demo.yml` uses loopback port **55432**, a tmpfs database, no existing volume, no Adminer, and a separate pgvector init script. It is intentionally ephemeral. The commands below are operator instructions, **not commands executed in this slice**:

```sh
# Run from the repository root; data disappears when this disposable container is removed.
docker compose -p nimbus-v1-disposable -f infra/docker-compose.demo.yml up -d
# In a dedicated shell, explicitly select ONLY this disposable DB:
export DATABASE_URL='postgresql://nimbus_demo:disposable_local_only@127.0.0.1:55432/nimbus_demo'
# Only after confirming this target is disposable, initialize the existing repository schema:
pnpm db:push
```

Configure OpenAI and the selected generation provider through server-only environment variables, and configure the demo credentials before starting a hosted/production-mode server. Then, only with authorization for provider spending:

1. Confirm anonymous document/chat/readiness requests are rejected; authenticated liveness and readiness behave as above.
2. Upload `invented.txt`: `The invented Nimbus mascot is a blue kite.` Observe 201/indexed and a nonzero chunk count.
3. Ask `What is the invented Nimbus mascot?` on ordinary chat. Check streamed text, completion, citations and conversation persistence; verify the answer says blue kite.
4. Exercise unsupported/oversized upload and an intentionally unavailable provider in that disposable environment. Confirm actionable errors and no leaked secrets. Test PDF parsing using an invented text-only PDF separately.
5. Verify the deployed runtime's actual timeout, request size and database pooler behavior. Record dated live results before claiming upload-to-answer is verified.

No live target was supplied or queried. The real DB/provider flow remains a release blocker until that authorized manual check succeeds. No schema command should ever target an existing/shared DB as part of this checklist.

## Verification record

The exact offline commands and final results are recorded below after completion of the local gate.

Executed from `/Users/atinsharma/Coding/nimbus-release-20261207/codex1-backend`:

| Command | Observed result |
| --- | --- |
| `pnpm install --offline --frozen-lockfile` (first attempt) | Failed: `ERR_PNPM_NO_OFFLINE_TARBALL`, missing `typescript-5.9.3.tgz` in the clone-local store. |
| `cp -cR /Users/atinsharma/Library/pnpm/store/v10/. .pnpm-store/v10/` | Succeeded; copied cached packages into the clone only. No shared-cache edits. |
| `pnpm install --offline --frozen-lockfile` (retry) | Passed; 631 reused, 0 downloaded, 631 added; pnpm 10.33.4. Lockfile unchanged. |
| `pnpm check` (final) | Passed: recursive TypeScript check, **132/132 offline tests in 22 files**, Next.js 14.2.35 production compilation, lint/type validation and page generation. All original 106 cases still pass; 26 release regressions added. |
| `node scripts/check-release-boundary.mjs` | Initial sandbox run could not bind `127.0.0.1:3107` (`EPERM`); rerun with loopback-listener permission passed all three reported groups. Both temporary servers shut down. |
| `git diff --check` | Passed with no whitespace errors. |
| `git diff --name-only -- README.md apps/web/app/components apps/web/app/page.tsx` | Empty: README and shared frontend files unchanged. |

The HTTP script starts production servers on **127.0.0.1:3107/3108**, clears inherited environment variables, supplies only synthetic demo credentials to the second server, and supplies no DB/provider settings. It verifies public liveness, missing-access-config 503, anonymous 401/challenge/no-store across pages and data endpoints, authenticated redacted readiness/config 503, and cross-origin POST 403. It makes no database/provider calls. Re-run it after `pnpm build`; those ports must be free. Unit tests additionally cover awaited ingestion, failed/retried indexing, parent-child persistence, config validation, readiness states, interrupted SSE, and stopping before provider usage on DB persistence failure.

Known non-blocking offline output: Vite's CJS API deprecation and pdf-parse's invalid synthetic PDF warning. The initial clean build also reported an outdated Browserslist dataset; no dependency updates were made. Early compile/lint errors found during implementation were corrected before the final passing gate. No unsupported `serverExternalPackages` warning remains.

### Specific frontend handoff findings from source inspection

`apps/web/app/components/upload-zone.tsx` accepts any `res.ok`, so 201 succeeds, but its local size check/copy still says **10 MB** and its success toast says indexing has only started. Change that UI limit to 4 MiB and label successful completion as indexed. `document-list.tsx` also accepts any 2xx retry response but temporarily sets status back to pending; use the returned indexed status or refresh immediately.

`chat-window.tsx` currently skips SSE `event:` lines and unknown JSON payloads and does not require `[DONE]`. It will silently ignore the new terminal JSON error unless the UI slice handles `STREAM_INTERRUPTED` and missing completion. This is a **required UI integration follow-up** for accurate interrupted-answer feedback before presenting the hosted demo as complete. Those components were inspected read-only and not edited here.
