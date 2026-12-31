# Deployment boundary for the portfolio demo

The current release target is a **local/private portfolio demo**, tested and merged
into main. Hosted deployment is a separate, unapproved action. No deployment
health, production reliability or public security claim follows from a merge.

The app targets supported Next.js 16 and Node 26 LTS. Follow the installed version's
configuration and proxy conventions; old Next.js 14 examples are historical.

Before any later hosted deployment, explicitly select the environment, database,
provider budget, secrets scope and host limits. Never point schema tooling at a
shared database without separate authorization. Use HTTPS, server-only keys and
shared demo credentials; fail closed without the access configuration. All
credential holders can read/delete the same workspace and spend provider credits.
There is no tenant isolation, rate-limit guarantee or application billing cap.

`GET /api/health` is public liveness only. Protected readiness verifies configuration
and the database schema, not provider access, quota or response correctness.
Validate the actual hosted upload/query/history flow and access boundary after any
authorized deployment. Local loopback tests do not establish hosted behaviour.

Upload and reindex await ingestion within the request and return 201/indexed and
200/indexed. Files are limited to 4 MiB and 8,192 extracted tokenizer tokens. Atomic
replacement protects the prior index on handled refresh failure, but process death
can leave processing state. No automatic worker recovery, durable retries,
production backup/recovery, OCR/page citations or tenant security is implemented.
A public production service requires additional engineering and verification.

Do not change account settings, billing, connected accounts or execution policies
as a workaround for deployment restrictions. Preserve the local verified candidate
if hosted prerequisites are missing.
