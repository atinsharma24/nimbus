# Current quality gate and release evidence

Use Node 26 LTS and pnpm 10.33.4 in a clean isolated checkout:

```sh
pnpm install --frozen-lockfile
pnpm check
```

The final gate must explicitly run lint, recursive typecheck, deterministic
backend/RAG and frontend helper tests, and the production build. Frozen install
must leave the lockfile unchanged. Default tests exclude live provider smoke tests
and do not load local credential files. Offline mocks are not DB integration or
browser evidence.

After the final build, run `node scripts/check-release-boundary.mjs`. It starts owned
loopback production servers with synthetic credentials and no DB/provider settings,
checks fail-closed access/redaction/origin behaviour, then shuts them down.

## Evidence requirements

Record exact revision, Node/pnpm versions, commands, exit codes, test counts,
remaining warnings and real-versus-mocked services. The integrated Gemini
candidate `5457065` passed `pnpm check` (ESLint, recursive `tsc --noEmit`, 234
backend/RAG tests, 12 frontend helper tests, Next.js `16.5.3` build),
`pnpm audit --prod` (0 advisories), 4 real disposable pgvector integration tests,
production HTTP boundary checks, live Gemini API checks, and Playwright desktop
and mobile browser checks on 2026-12-31; see
[2026-12-31-gemini-final-verification.md](verification/2026-12-31-gemini-final-verification.md).
Historical `d1c93c1` counts remain pre-Gemini context only.

Real database checks must use an explicitly selected disposable pgvector target;
verify actual SQL, collection scoping, atomic reindex rollback and concurrent
claims. Do not fall back to an existing DATABASE_URL.

Live Gemini and browser checks require the approved synthetic fixtures and test
budget. Record upload/indexing, answerable and unanswerable questions, source
metadata, exact saved/reloaded history, failure behaviour and mobile interaction.
Readiness alone does not verify provider access or answer correctness. Each final
PDF claim must map to source or dated execution evidence.

Dependency advisories need applicability review. Resolve applicable high/critical
findings and retain the rationale for unreachable findings. Never suppress reports
or bypass required checks to meet a deadline.

Push and merge remain conditional on independent review and all required gates.
No deployment is included. A failed or unavailable required check holds publication.

Historical dated records remain in verification/. The original offline-gate
snapshot is preserved as verification/2026-12-07-offline-gate-historical.md;
its old contracts and unsupported runtime instructions are not current setup.
