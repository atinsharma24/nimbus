# Nimbus

A private document question-answering workspace built with Next.js, TypeScript,
PostgreSQL/pgvector and a custom RAG pipeline. Upload a fictional document, ask a
question, inspect the retrieved sources and reload the saved conversation.

The final release targets **Next.js 16, Node 26 LTS and Gemini-first embeddings and
generation**. This is a local/private portfolio demo with one shared workspace.
Release verification is recorded against an exact commit; compilation and mocked
unit tests alone do not establish live provider or browser correctness.

## How it works

1. Validate a PDF, Markdown or text file, up to **4 MiB** and **8,192 extracted
   tokenizer tokens**. OCR and page-level citations are not implemented.
2. Parse and chunk text into 512-token windows with 64-token overlap. These are
   application tokenizer tokens, not necessarily Gemini billing tokens.
3. Embed with `gemini-embedding-001`, requesting 1,536 dimensions and normalising
   each vector. Documents and queries must use the same embedding representation.
4. Store data in PostgreSQL with pgvector. Retrieve using cosine similarity and
   PostgreSQL full-text ranking, fused with reciprocal rank fusion (k=60).
5. Preserve retrieval order and select up to five chunks. Gemini generates an
   answer using that context. JSON SSE v1 carries text, sources and completion.
6. Save completed answer text for history. Source metadata identifies supplied
   context; it does not prove every claim is supported or represent confidence.

Ingestion is awaited: upload succeeds with **201/indexed**, reindex with
**200/indexed**. Reindex prepares embeddings before an atomic transaction replaces
chunks; failure retains the previous committed index. This does not provide durable
job execution or automatic recovery after process termination.

## Quick start

Use Node 26 LTS, pnpm 10.33.4 and Docker/OrbStack. Read the
[setup guide](docs/nimbus-setup-guide.md) before selecting a database.

```sh
pnpm install --frozen-lockfile
pnpm check
```

Offline checks need no credentials or services. To run the real demo, explicitly
configure Gemini credentials and a fresh disposable pgvector database as described
in setup, then run `pnpm dev` on a separate local port. Never copy credentials into
source, `NEXT_PUBLIC_*`, logs or an interview screen share.

## Packages

- `apps/web`: UI, HTTP routes, private-demo boundary and streaming client.
- `packages/config`: validated runtime configuration, constants and shared types.
- `packages/db`: Drizzle schema, lazy client, repository and transactions.
- `packages/rag-core`: parsers, chunkers, adapters, retrieval and orchestration.

Gemini mode requires only `GEMINI_API_KEY` plus `DATABASE_URL`. Generation defaults
to `gemini-3.5-flash-lite`, configurable with `GEMINI_MODEL`. Other provider adapters
remain available, but never change the embedding provider against an existing
corpus without rebuilding it in a deliberately selected database.

Server capabilities drive the UI. Gemini HyDE, decomposition and automatic judge
calls are unavailable; parent expansion is unavailable for standard app uploads.
No-op controls are not advertised as working features.

## Access and limits

Production-mode execution requires shared demo credentials (`NIMBUS_DEMO_USER`
and a password of at least 24 characters). Missing configuration fails closed.
Readiness and data routes are protected; liveness reveals only that the process is
alive. Credential holders share all documents and can incur provider costs.
This is not tenant isolation, a public production service or a billing cap.

Uploaded text is sent to the embedding provider; retrieved context is sent to the
answer provider. Use synthetic fixtures only for the portfolio demo. No durable
workers, OCR, semantic reranker, latency SLA or broad accuracy benchmark is claimed.
Historical citations are not persisted, and exports must not invent unavailable
sources. No HNSW/GIN performance claim follows from schema comments alone.

## Verification and walkthrough

- [Quality gate and evidence](docs/offline-quality-gate.md)
- [Gemini-first final verification record](docs/verification/2026-12-31-gemini-final-verification.md)
- [Current setup](docs/nimbus-setup-guide.md)
- [Deployment boundary](docs/deployment-guide.md)
- [Interview guide source](docs/Nimbus_Interview_Guide.md)
- [Interview PDF](output/pdf/Nimbus_Interview_Guide.pdf)

Candidate revision `5457065` passed `pnpm check` (ESLint, recursive typecheck,
234 backend/RAG unit tests, 12 frontend helper tests, Next.js `16.5.3` build),
`pnpm audit --prod` (0 advisories), 4 real disposable pgvector integration tests,
production HTTP boundary checks, live Gemini API checks (SOP + PDF upload,
grounding, abstention, reindex, deletion, 415/400 rejections), and desktop/mobile
Playwright Chrome verification; see the [verification record](docs/verification/2026-12-31-gemini-final-verification.md).
The earlier `d1c93c1` record (219 backend / 12 frontend tests) remains preserved
as pre-Gemini historical context.
