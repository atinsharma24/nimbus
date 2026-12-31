# Client secret-boundary guard repair — 2026-12-11

Base checkpoint: `7d96edb` (`Local provisional review checkpoint 20261207-130629`).
The integration worktree was clean before this task.

## Review evidence and scope

Read the accessible sibling artifacts:

- `../supervisor-logs/held-review-20261207-142424/tracked.patch`
- `../supervisor-logs/20261207-131842.review.log`

The held patch attempted directive discovery and transitive traversal using
regular expressions. The review's blocking finding at lines 474–476 was that
valid compact imports/reexports (`import{value}from'./helper'`,
`export{value}from'./helper'`, `import'./helper'`) could be silently skipped;
comment-separated syntax also needed coverage. The held patch was reviewed as
evidence, not applied wholesale.

Only the boundary test and this note changed. There are no runtime, public API,
dependency, configuration, schema, account-policy or deployment changes.

## Guard behavior

- Use the existing TypeScript compiler API to discover `use client` within the
  leading directive prologue. Leading comments, BOM, same-line statements and
  automatic semicolon insertion are handled; later string/comment mentions,
  parenthesized expressions and nested directives are excluded.
- Discover entries across web source, excluding dependencies and build outputs.
  Traverse parsed static imports, side-effect imports, reexports, literal
  dynamic imports, literal `require`, import-equals and type import forms.
  Type-only edges are conservatively traversed too.
- Resolve local paths and configured TypeScript aliases using the web compiler
  options and a source-map-only compiler host. Support normal TypeScript
  extension substitution, index modules and explicit extensionless probes for
  `.mjs`, `.cjs`, `.mts` and `.cts`. A visited set terminates cycles without
  skipping violations on other outgoing edges.
- Run the existing conservative server-package/private-environment checks on
  each reached module. Reject `lib/server/**`, `app/api/**` and decoded module
  specifiers for the three server workspace packages, including subpaths.
- Fail closed on unresolved local imports, unknown aliases, unsupported assets,
  malformed reached source, computed/template imports, extra loader arguments,
  `require` aliases/member loaders, `import.meta` and source reference directives.
- Regression fixtures are in-memory source maps. No application module is
  imported or executed by this guard, and its compiler host cannot read files
  outside the supplied source map.

This supersedes the transitive-import and relative-server-import limitations of
the original 2026-12-07 secret-exposure note. It remains a bounded source guard:
declared third-party npm dependencies/subpaths are not traversed; generated build
output, arbitrary runtime code generation/evaluation and arbitrary JavaScript
alias/data-flow analysis are outside scope. The existing environment checks remain
conservative text matching, with their potential false positives and equivalent-
syntax limitations. This is not a bundle audit or proof of no secret leakage.

## Executed verification

Local runtime: Node `v26.13.0`, pnpm `10.33.4`, existing TypeScript `5.9.3`.
Commands ran with a cleared inherited environment, retaining only `PATH`, `HOME`,
`TMPDIR` and `NEXT_TELEMETRY_DISABLED=1`. Default package scripts force
`NIMBUS_LIVE_TESTS=0` and exclude the live smoke test. Filename-only checks found
no auto-loaded environment files at the repository root or web root (only the
root `.env.example` filename); no `.env*` contents were opened.

1. Initial regression execution exposed TypeScript's missing extensionless
   `.mjs` index probing: 15 transitive cases failed. Explicit resolver probes
   and eight file/index fixtures corrected this gap.
2. Focused command:
   `pnpm --filter @nimbus/rag-core test __tests__/client-secret-boundary.test.ts`
   — **exit 0; 1 file, 85 tests passed**, including the current real source graph.
3. `pnpm check` — **exit 0**: recursive typecheck, **23 backend/RAG files,
   217 tests passed**, **12 frontend tests passed**, and Next.js production build
   completed. Existing document-list hook dependency, Vite CJS deprecation and
   invalid-PDF fixture warnings were nonblocking.
4. `git diff --check` and a separate whitespace check of this new note — passed.
   Final changed-file inventory contains exactly the boundary test and this note.

No blockers remain for this bounded repair. Node 20 and hosted CI were not run;
no release-readiness or deployment claim is made. No live database/provider calls,
remote operations, runtime-source mutations, commits or pushes were performed.
