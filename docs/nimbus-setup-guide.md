# Current private-demo setup

Use Node 26 LTS, pnpm 10.33.4, Docker/OrbStack and explicitly configured Gemini
credentials. Do not alter the running demo or reuse its database for release tests.

## Offline baseline

```sh
pnpm install --frozen-lockfile
pnpm check
```

The quality gate includes explicit lint, recursive typecheck, deterministic backend
and frontend tests, and a production build. No database/provider key is needed.
See dated verification records for executed outcomes.

## Select a disposable database

`infra/docker-compose.demo.yml` describes an ephemeral loopback pgvector database
on port 55432, using tmpfs and no existing database volume. Choose a different
explicit port/project if occupied; record that choice and do not replace another
container. Data disappears when the owned disposable container is removed.

```sh
docker compose -p nimbus-v1-disposable -f infra/docker-compose.demo.yml up -d
```

Configure `DATABASE_URL` to **that disposable target only** before initialising the
schema with `pnpm db:push`. Never run schema commands against a shared or production
database. The compose init SQL enables pgvector; the ORM defines repository tables.
Verify the actual schema with integration tests rather than relying on comments.

Use a new corpus for Gemini. Equal vector dimensions do not make OpenAI and Gemini
embeddings compatible. Document embeddings use retrieval-document representation;
queries use retrieval-query representation, with 1,536 dimensions and normalisation.

## Configure server variables

Pass variables through the invoking shell or the web app's local environment file
(`apps/web/.env.local`). The root environment file used by Drizzle is not
automatically the web application's runtime configuration. Preserve existing files.
Never commit values or place keys in `NEXT_PUBLIC_*` variables.

| Variable | Purpose |
| --- | --- |
| `AI_PROVIDER=gemini` | Gemini-first demo selection |
| `GEMINI_API_KEY` | Embeddings and answer generation |
| `GEMINI_MODEL` | Optional generation model, default gemini-3.5-flash-lite |
| `DATABASE_URL` | Explicit disposable PostgreSQL target |
| `NIMBUS_DEMO_USER` | Shared private-demo identity |
| `NIMBUS_DEMO_PASSWORD` | Random password of at least 24 characters |

Production mode requires demo credentials and fails closed without them. Credential
holders share the workspace. Configuring access does not provide tenant isolation.
Do not use `SKIP_ENV_VALIDATION` to bypass runtime diagnostics.

Start development on an unused loopback port with the web app's `dev` script, or
build and run the web app's `start` script for production-mode validation. Record
the tested port and revision; do not confuse the candidate with an older server.
Keep every test server bound to 127.0.0.1.

## Verify the actual workflow

With explicit provider spending approval, upload a small fictional Markdown/TXT
fixture and a text-only PDF. Observe upload 201/indexed, then ask one answerable
question and one question absent from the document. Inspect cited context and
reload history to verify exact completed answer text. Failed first ingestion must
not appear indexed. Failed reindex must retain the prior committed chunks.

Files are limited to 4 MiB and 8,192 extracted tokenizer tokens. Ingestion remains
request-bound with an overall deadline; no durable recovery is claimed. Gemini
advanced retrieval modes and judge evaluation are unavailable. Check
`/api/capabilities` for supported controls, `/api/health/readiness` for redacted
configuration/schema diagnostics, and `/api/health` for liveness only. Readiness
does not probe provider quota, access or answer quality.

Use the owned disposable stack for failure injection and cleanup. Do not change
provider accounts, quotas, billing or workflow settings as a setup shortcut.
