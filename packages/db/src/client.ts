/**
 * @module client
 * @description Drizzle ORM client — lazily-initialized singleton connection pool.
 *
 * PATTERN: Lazy Singleton via Proxy — the connection pool is not created until the
 * first actual database call. This prevents module-load-time failures during
 * Next.js `next build`, which evaluates every route module without DATABASE_URL set.
 *
 * [INTERVIEW ANCHOR] Singleton via globalThis — one pool shared across all requests.
 * PostgreSQL defaults to max_connections = 100. A new connection per request exhausts
 * this under load. Storing the pool on globalThis survives Next.js HMR hot-reloads
 * in development (webpack re-evaluates modules on each edit, which would otherwise
 * create a new pool on every save and exhaust the connection limit within minutes).
 *
 * [INTERVIEW ANCHOR] Proxy-based lazy init — the Proxy intercepts all property reads
 * and delegates them to the real Drizzle instance, creating it on the very first access.
 * The build step imports the module but never reads a property, so createClient() is
 * never called and DATABASE_URL is never checked. The connection is created only when
 * the first real query runs at server startup time.
 */

import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import * as schema from './schema';

type DrizzleDb = ReturnType<typeof drizzle<typeof schema>>;

function createClient(): DrizzleDb {
  const connectionString = process.env['DATABASE_URL'];

  if (!connectionString) {
    throw new Error(
      '[nimbus/db] DATABASE_URL is not set. Copy .env.example → .env.local and fill in the value.',
    );
  }

  // prepare: false required for pgvector parameterized queries; max: 2 caps the pool
  const pool = postgres(connectionString, { prepare: false, max: 2, connect_timeout: 5, idle_timeout: 20, connection: { statement_timeout: 10000 } });
  return drizzle(pool, { schema });
}

// Singleton container — shared across hot-reload cycles in development
const globalForDb = globalThis as unknown as { _nimbusDb?: DrizzleDb };

// [INTERVIEW ANCHOR] Proxy defers createClient() until the first property access.
// `next build` imports this module but never reads db.query / db.insert / etc., so
// the throw inside createClient() is never triggered during the build phase.
export const db = new Proxy({} as DrizzleDb, {
  get(_target, prop, receiver) {
    if (!globalForDb._nimbusDb) {
      globalForDb._nimbusDb = createClient();
    }
    return Reflect.get(globalForDb._nimbusDb, prop, receiver);
  },
});

// Re-export schema for convenience — callers import from '@nimbus/db' only
export * from './schema';

/** Read-only schema probe; no rows, credentials or driver details leave this boundary. */
export async function checkDatabaseReadiness(): Promise<'ready' | 'unavailable'> {
  try {
    await db.execute(sql`select d.raw_content, d.error_message, c.embedding::vector(1536), c.parent_chunk_id,
      cv.title, m.content, cl.name, dc.document_id, q.answer, qd.sub_query
      from documents d, chunks c, conversations cv, messages m, collections cl,
      document_collections dc, query_logs q, query_decompositions qd limit 0`);
    return 'ready';
  } catch { return 'unavailable'; }
}
