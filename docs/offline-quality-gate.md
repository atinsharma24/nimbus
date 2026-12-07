# Offline quality gate and demo verification

Use Node.js 20 or later and pnpm 10.33.4 (pinned in `package.json`). From a
fresh checkout, run:

```sh
pnpm install --frozen-lockfile
pnpm check
```

`check` runs the root typecheck, the deterministic RAG tests, and the Next.js
production build, in that order. The same commands run on pull requests in
`.github/workflows/quality.yml`. Installing dependencies needs registry access;
the subsequent checks need no database, model service, API keys, or other secrets.
The workflow has not run on GitHub until a pull request triggers it.

For separate diagnostics:

```sh
pnpm typecheck
pnpm test
pnpm build
```

`pnpm test` targets the package that owns the test runner. That package's `test`
script explicitly sets `NIMBUS_LIVE_TESTS=0`, so even an inherited value of `1`
cannot switch `pnpm test` or `pnpm check` to the live suite. Its Vitest configuration
does not load `.env.local` and excludes `smoke.test.ts` in offline mode. The offline
suite mocks model SDKs and database calls; it checks retrieval, generation adapters,
parsing, chunking, and pipeline behavior with invented fixtures. These are not
database integration tests or evidence of live answer quality.

### Recorded result for this snapshot

- `pnpm test`: **106 tests passed** in a local offline run (mocked SDKs and
  mocked `@nimbus/db`). The V1 documentation pass did not re-run it.
- `.github/workflows/quality.yml`: has not run on GitHub yet.
- Live integration (PostgreSQL/pgvector, OpenAI, Groq, Anthropic, browser
  upload-to-answer): **unverified**. There are no database integration tests.

When you re-run the gate, record the date, the commit, and the exact counts
and outcomes for typecheck, test, and build alongside this entry.

The environment-validation escape hatch is scoped to Vitest by its configuration.
Next.js already skips environment validation during its production build phase.
Runtime startup still requires correctly configured credentials and a database.
Do not set `SKIP_ENV_VALIDATION=1` to make a deployed application appear healthy.

## Optional live embedding smoke test

`pnpm test:live` delegates to the package's separate `test:live` script, which
explicitly sets `NIMBUS_LIVE_TESTS=1`. This is a network opt-in. It requires
`OPENAI_API_KEY` already exported in the shell and can incur provider charges.
It runs only `smoke.test.ts`; a missing key fails rather than counting a skipped
network call as a pass. No credential file is loaded. Do not run this command as
part of the offline gate or CI, and do not paste keys into logs or documentation.

## What the build proves

A successful build proves compilation, the configured lint/type validation,
and page generation with the checked-out code. It does not provision PostgreSQL,
exercise pgvector queries, authenticate users, prove production readiness, or
verify a deployed upload-to-answer flow.

The current Next.js 14 configuration emits an unrecognized
`serverExternalPackages` warning. The build may still succeed; track that warning
separately rather than suppressing it. This quality-gate change does not alter the
Next.js configuration or claim that warning is resolved.

## Local demo prerequisites and checklist

A real demo requires an intentionally configured, non-production PostgreSQL
database with pgvector and the repository schema, plus valid embedding and chosen
generation-provider credentials. Follow `nimbus-setup-guide.md` for local setup.
Do not run schema commands against an existing database without selecting the
intended disposable demo database. No database or provider is supplied by CI.

After local setup, run `pnpm dev` and check the following with an invented TXT or
Markdown document:

1. Upload it and observe processing reach a successful state.
2. Ask a question supported by the document and inspect the streamed answer and
   source chips. Source chips identify supplied context; they do not prove that
   every answer sentence is correct or supported.
3. Optionally toggle HyDE and Decompose and confirm a streamed answer still
   arrives. Do not use the "Parent chunks" toggle as a demo point: upload and
   re-index always use `FixedSizeChunker`, so app-uploaded documents have no
   parent chunks and the toggle has no effect. Parent-child behaviour is covered
   only by the mocked tests. Decomposition also ignores parent expansion.
4. Check a failed upload (for example an unsupported file type, which should
   return HTTP 415) and an unavailable-provider response. Record the exact
   visible result and any environment blocker instead of assuming success.
5. Remember that every answer also triggers a Groq LLM-as-judge call, so the
   demo uses provider credits beyond the visible answer.

The offline checks do not execute this checklist. Record a dated manual result
before describing the demo as verified. The current application lacks user
authentication/isolation and has documented retrieval and streaming limitations;
keep a credentialed demo private. Demo authentication and separate demo
credential configuration are pending implementation; no settings for them exist. Publishing, deploying, and live provider calls
are separate actions from this local quality gate.
