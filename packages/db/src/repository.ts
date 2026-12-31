/**
 * @module repository
 * @description All database access functions for Project Nimbus.
 *
 * PATTERN: Repository (Eric Evans, DDD) — defines a collection-like interface
 * for accessing domain objects. Callers see `createDocument()`, never raw SQL.
 * If the ORM changes, only this file changes.
 *
 * Rules enforced here:
 *  - Every function returns Result<T> — no raw throws
 *  - All Drizzle calls wrapped in try/catch
 *  - console.time guards in dev for latency budgeting
 */

import { and, eq, inArray, sql } from 'drizzle-orm';
import { db } from './client';
import {
  documents,
  chunks,
  conversations,
  messages,
  collections,
  documentCollections,
  queryLogs,
  queryDecompositions,
} from './schema';
import type {
  DocumentRow,
  NewDocumentRow,
  ChunkRow,
  NewChunkRow,
  ConversationRow,
  NewConversationRow,
  MessageRow,
  NewMessageRow,
  CollectionRow,
  NewCollectionRow,
  DocumentCollectionRow,
  QueryLogRow,
  NewQueryLogRow,
  QueryDecompositionRow,
  NewQueryDecompositionRow,
} from './schema';
import type { Result } from '@nimbus/config';

/** Raw `db.execute` queries return Postgres timestamp columns as strings. */
function coerceUtcDate(value: Date | string): Date {
  if (value instanceof Date) return value;
  const isoLike = value.includes('T') ? value : value.replace(' ', 'T');
  const withZone = /(?:Z|[+-]\d{2}(?::?\d{2})?)$/i.test(isoLike) ? isoLike : `${isoLike}Z`;
  return new Date(withZone);
}

// =====================================================================
// Document operations
// =====================================================================

export async function createDocument(
  data: NewDocumentRow,
): Promise<Result<DocumentRow>> {
  if (process.env['NODE_ENV'] === 'development') console.time('[repo] createDocument');
  try {
    const [row] = await db.insert(documents).values(data).returning();
    if (!row) return { ok: false, error: { code: 'DB_INSERT_FAILED', message: 'createDocument returned no row' } };
    return { ok: true, value: row };
  } catch (cause) {
    return { ok: false, error: { code: 'DB_ERROR', message: 'createDocument failed', cause } };
  } finally {
    if (process.env['NODE_ENV'] === 'development') console.timeEnd('[repo] createDocument');
  }
}

export async function getDocumentById(id: string): Promise<Result<DocumentRow | null>> {
  if (process.env['NODE_ENV'] === 'development') console.time('[repo] getDocumentById');
  try {
    const row = await db.query.documents.findFirst({ where: eq(documents.id, id) });
    return { ok: true, value: row ?? null };
  } catch (cause) {
    return { ok: false, error: { code: 'DB_ERROR', message: 'getDocumentById failed', cause } };
  } finally {
    if (process.env['NODE_ENV'] === 'development') console.timeEnd('[repo] getDocumentById');
  }
}

export async function getDocumentsByIds(ids: string[]): Promise<Result<DocumentRow[]>> {
  if (process.env['NODE_ENV'] === 'development') console.time('[repo] getDocumentsByIds');
  try {
    if (ids.length === 0) return { ok: true, value: [] };
    const rows = await db.query.documents.findMany({ where: inArray(documents.id, ids) });
    return { ok: true, value: rows };
  } catch (cause) {
    return { ok: false, error: { code: 'DB_ERROR', message: 'getDocumentsByIds failed', cause } };
  } finally {
    if (process.env['NODE_ENV'] === 'development') console.timeEnd('[repo] getDocumentsByIds');
  }
}

export async function getDocumentWithChunkCount(
  id: string,
): Promise<Result<{ doc: DocumentRow; chunkCount: number } | null>> {
  if (process.env['NODE_ENV'] === 'development') console.time('[repo] getDocumentWithChunkCount');
  try {
    const row = await db.query.documents.findFirst({ where: eq(documents.id, id) });
    if (!row) return { ok: true, value: null };
    const countRows = (await db.execute(sql`
      SELECT COUNT(*)::int AS cnt FROM chunks WHERE document_id = ${id}
    `)) as unknown as [{ cnt: number }];
    const countRow = countRows[0];
    return { ok: true, value: { doc: row, chunkCount: countRow?.cnt ?? 0 } };
  } catch (cause) {
    return { ok: false, error: { code: 'DB_ERROR', message: 'getDocumentWithChunkCount failed', cause } };
  } finally {
    if (process.env['NODE_ENV'] === 'development') console.timeEnd('[repo] getDocumentWithChunkCount');
  }
}

export async function getDocumentRawContent(
  id: string,
): Promise<Result<{ rawContent: Buffer | null; mimeType: string } | null>> {
  if (process.env['NODE_ENV'] === 'development') console.time('[repo] getDocumentRawContent');
  try {
    const row = await db.query.documents.findFirst({ where: eq(documents.id, id) });
    if (!row) return { ok: true, value: null };
    return { ok: true, value: { rawContent: row.rawContent ?? null, mimeType: row.mimeType } };
  } catch (cause) {
    return { ok: false, error: { code: 'DB_ERROR', message: 'getDocumentRawContent failed', cause } };
  } finally {
    if (process.env['NODE_ENV'] === 'development') console.timeEnd('[repo] getDocumentRawContent');
  }
}

export async function updateDocumentStatus(
  id: string,
  status: DocumentRow['status'],
  errorMessage?: string,
): Promise<Result<DocumentRow>> {
  if (process.env['NODE_ENV'] === 'development') console.time('[repo] updateDocumentStatus');
  try {
    const [row] = await db
      .update(documents)
      .set({ status, errorMessage: errorMessage ?? null, updatedAt: new Date() })
      .where(eq(documents.id, id))
      .returning();
    if (!row) return { ok: false, error: { code: 'DB_NOT_FOUND', message: `Document ${id} not found` } };
    return { ok: true, value: row };
  } catch (cause) {
    return { ok: false, error: { code: 'DB_ERROR', message: 'updateDocumentStatus failed', cause } };
  } finally {
    if (process.env['NODE_ENV'] === 'development') console.timeEnd('[repo] updateDocumentStatus');
  }
}

export async function listDocuments(): Promise<Result<DocumentRow[]>> {
  if (process.env['NODE_ENV'] === 'development') console.time('[repo] listDocuments');
  try {
    const rows = await db.query.documents.findMany({
      orderBy: (d, { desc }) => [desc(d.createdAt)],
    });
    return { ok: true, value: rows };
  } catch (cause) {
    return { ok: false, error: { code: 'DB_ERROR', message: 'listDocuments failed', cause } };
  } finally {
    if (process.env['NODE_ENV'] === 'development') console.timeEnd('[repo] listDocuments');
  }
}

export async function deleteDocument(id: string): Promise<Result<void>> {
  if (process.env['NODE_ENV'] === 'development') console.time('[repo] deleteDocument');
  try {
    await db.delete(documents).where(eq(documents.id, id));
    return { ok: true, value: undefined };
  } catch (cause) {
    return { ok: false, error: { code: 'DB_ERROR', message: 'deleteDocument failed', cause } };
  } finally {
    if (process.env['NODE_ENV'] === 'development') console.timeEnd('[repo] deleteDocument');
  }
}

// =====================================================================
// Chunk operations
// =====================================================================

export async function insertChunks(chunkRows: NewChunkRow[]): Promise<Result<ChunkRow[]>> {
  if (process.env['NODE_ENV'] === 'development') console.time('[repo] insertChunks');
  try {
    if (chunkRows.length === 0) return { ok: true, value: [] };
    const rows = await db.insert(chunks).values(chunkRows).returning();
    return { ok: true, value: rows };
  } catch (cause) {
    return { ok: false, error: { code: 'DB_ERROR', message: 'insertChunks failed', cause } };
  } finally {
    if (process.env['NODE_ENV'] === 'development') console.timeEnd('[repo] insertChunks');
  }
}

/**
 * Dense vector similarity search using pgvector HNSW index.
 *
 * [INTERVIEW ANCHOR] <=> is cosine DISTANCE ∈ [0, 2]. score = 1 − distance ∈ [0, 1]
 * for L2-normalised vectors. HNSW lookup is O(log n).
 *
 * When collectionId is provided, restricts results to chunks belonging to
 * documents in that collection via a JOIN — namespace isolation without
 * maintaining separate per-collection indexes.
 *
 * @param collectionId - Optional collection UUID to scope the search
 */
export async function findSimilarChunks(
  queryEmbedding: number[],
  topK: number,
  minScore?: number,
  collectionId?: string,
): Promise<Result<Array<ChunkRow & { score: number }>>> {
  if (process.env['NODE_ENV'] === 'development') console.time('[repo] findSimilarChunks');
  try {
    const embeddingLiteral = `[${queryEmbedding.join(',')}]`;

    type RawRow = {
      id: string; document_id: string; content: string;
      chunk_index: number; parent_chunk_id: string | null; created_at: Date | string; score: number;
    };

    // Two query variants: scoped to collection, or global
    const rawRows = collectionId
      ? (await db.execute(sql`
          SELECT c.id, c.document_id, c.content, c.chunk_index, c.parent_chunk_id, c.created_at,
                 (1 - (c.embedding <=> ${embeddingLiteral}::vector))::float8 AS score
          FROM chunks c
          JOIN document_collections dc ON dc.document_id = c.document_id
          WHERE dc.collection_id = ${collectionId}
          ORDER BY c.embedding <=> ${embeddingLiteral}::vector ASC
          LIMIT ${topK}
        `)) as RawRow[]
      : (await db.execute(sql`
          SELECT id, document_id, content, chunk_index, parent_chunk_id, created_at,
                 (1 - (embedding <=> ${embeddingLiteral}::vector))::float8 AS score
          FROM chunks
          ORDER BY embedding <=> ${embeddingLiteral}::vector ASC
          LIMIT ${topK}
        `)) as RawRow[];

    let results = rawRows.map((r) => ({
      id: r.id, documentId: r.document_id, content: r.content,
      chunkIndex: r.chunk_index, parentChunkId: r.parent_chunk_id ?? null,
      embedding: null as number[] | null,
      createdAt: coerceUtcDate(r.created_at), score: Number(r.score),
    }));

    if (minScore !== undefined) results = results.filter((r) => r.score >= minScore);
    return { ok: true, value: results };
  } catch (cause) {
    return { ok: false, error: { code: 'DB_ERROR', message: 'findSimilarChunks failed', cause } };
  } finally {
    if (process.env['NODE_ENV'] === 'development') console.timeEnd('[repo] findSimilarChunks');
  }
}

/**
 * Sparse (BM25-approximate) full-text search using PostgreSQL's ts_rank.
 *
 * [INTERVIEW ANCHOR] PostgreSQL's ts_rank implements a variant of BM25 weighting.
 * plainto_tsquery converts natural language to a tsquery, stripping stopwords and
 * applying stemming. The <@@ operator checks document ∩ query overlap.
 *
 * For best performance on large datasets, create a functional GIN index:
 *   CREATE INDEX ON chunks USING gin(to_tsvector('english', content));
 *
 * Gracefully returns [] if the query contains only stopwords (no tsquery tokens).
 *
 * @param queryText - Plain-text user query (not a vector)
 * @param collectionId - Optional collection UUID to scope the search
 */
export async function findChunksByFullText(
  queryText: string,
  topK: number,
  collectionId?: string,
): Promise<Result<Array<ChunkRow & { score: number }>>> {
  if (process.env['NODE_ENV'] === 'development') console.time('[repo] findChunksByFullText');
  try {
    type RawRow = {
      id: string; document_id: string; content: string;
      chunk_index: number; parent_chunk_id: string | null; created_at: Date | string; score: number;
    };

    const rawRows = collectionId
      ? (await db.execute(sql`
          SELECT c.id, c.document_id, c.content, c.chunk_index, c.parent_chunk_id, c.created_at,
                 ts_rank(to_tsvector('english', c.content), plainto_tsquery('english', ${queryText}))::float8 AS score
          FROM chunks c
          JOIN document_collections dc ON dc.document_id = c.document_id
          WHERE dc.collection_id = ${collectionId}
            AND to_tsvector('english', c.content) @@ plainto_tsquery('english', ${queryText})
          ORDER BY score DESC
          LIMIT ${topK}
        `)) as RawRow[]
      : (await db.execute(sql`
          SELECT id, document_id, content, chunk_index, parent_chunk_id, created_at,
                 ts_rank(to_tsvector('english', content), plainto_tsquery('english', ${queryText}))::float8 AS score
          FROM chunks
          WHERE to_tsvector('english', content) @@ plainto_tsquery('english', ${queryText})
          ORDER BY score DESC
          LIMIT ${topK}
        `)) as RawRow[];

    const results = rawRows.map((r) => ({
      id: r.id, documentId: r.document_id, content: r.content,
      chunkIndex: r.chunk_index, parentChunkId: r.parent_chunk_id ?? null,
      embedding: null as number[] | null,
      createdAt: coerceUtcDate(r.created_at), score: Number(r.score),
    }));

    return { ok: true, value: results };
  } catch (cause) {
    // Full-text search can fail for queries with only stopwords — return empty gracefully
    if (process.env['NODE_ENV'] === 'development') {
      console.warn('[repo] findChunksByFullText returned empty (stopwords-only query?):', cause);
    }
    return { ok: true, value: [] };
  } finally {
    if (process.env['NODE_ENV'] === 'development') console.timeEnd('[repo] findChunksByFullText');
  }
}

export async function deleteChunksByDocumentId(documentId: string): Promise<Result<void>> {
  if (process.env['NODE_ENV'] === 'development') console.time('[repo] deleteChunksByDocumentId');
  try {
    await db.delete(chunks).where(eq(chunks.documentId, documentId));
    return { ok: true, value: undefined };
  } catch (cause) {
    return { ok: false, error: { code: 'DB_ERROR', message: 'deleteChunksByDocumentId failed', cause } };
  } finally {
    if (process.env['NODE_ENV'] === 'development') console.timeEnd('[repo] deleteChunksByDocumentId');
  }
}

// =====================================================================
// Conversation operations
// =====================================================================

export async function createConversation(data: NewConversationRow): Promise<Result<ConversationRow>> {
  if (process.env['NODE_ENV'] === 'development') console.time('[repo] createConversation');
  try {
    const [row] = await db.insert(conversations).values(data).returning();
    if (!row) return { ok: false, error: { code: 'DB_INSERT_FAILED', message: 'createConversation returned no row' } };
    return { ok: true, value: row };
  } catch (cause) {
    return { ok: false, error: { code: 'DB_ERROR', message: 'createConversation failed', cause } };
  } finally {
    if (process.env['NODE_ENV'] === 'development') console.timeEnd('[repo] createConversation');
  }
}

export async function getConversationById(id: string): Promise<Result<ConversationRow | null>> {
  if (process.env['NODE_ENV'] === 'development') console.time('[repo] getConversationById');
  try {
    const row = await db.query.conversations.findFirst({ where: eq(conversations.id, id) });
    return { ok: true, value: row ?? null };
  } catch (cause) {
    return { ok: false, error: { code: 'DB_ERROR', message: 'getConversationById failed', cause } };
  } finally {
    if (process.env['NODE_ENV'] === 'development') console.timeEnd('[repo] getConversationById');
  }
}

export async function listConversations(): Promise<Result<ConversationRow[]>> {
  if (process.env['NODE_ENV'] === 'development') console.time('[repo] listConversations');
  try {
    const rows = await db.query.conversations.findMany({
      orderBy: (c, { desc }) => [desc(c.updatedAt)],
    });
    return { ok: true, value: rows };
  } catch (cause) {
    return { ok: false, error: { code: 'DB_ERROR', message: 'listConversations failed', cause } };
  } finally {
    if (process.env['NODE_ENV'] === 'development') console.timeEnd('[repo] listConversations');
  }
}

export async function updateConversationTimestamp(id: string): Promise<Result<void>> {
  if (process.env['NODE_ENV'] === 'development') console.time('[repo] updateConversationTimestamp');
  try {
    await db.update(conversations).set({ updatedAt: new Date() }).where(eq(conversations.id, id));
    return { ok: true, value: undefined };
  } catch (cause) {
    return { ok: false, error: { code: 'DB_ERROR', message: 'updateConversationTimestamp failed', cause } };
  } finally {
    if (process.env['NODE_ENV'] === 'development') console.timeEnd('[repo] updateConversationTimestamp');
  }
}

// =====================================================================
// Message operations
// =====================================================================

export async function createMessage(data: NewMessageRow): Promise<Result<MessageRow>> {
  if (process.env['NODE_ENV'] === 'development') console.time('[repo] createMessage');
  try {
    const [row] = await db.insert(messages).values(data).returning();
    if (!row) return { ok: false, error: { code: 'DB_INSERT_FAILED', message: 'createMessage returned no row' } };
    return { ok: true, value: row };
  } catch (cause) {
    return { ok: false, error: { code: 'DB_ERROR', message: 'createMessage failed', cause } };
  } finally {
    if (process.env['NODE_ENV'] === 'development') console.timeEnd('[repo] createMessage');
  }
}

export async function getMessagesByConversationId(conversationId: string): Promise<Result<MessageRow[]>> {
  if (process.env['NODE_ENV'] === 'development') console.time('[repo] getMessagesByConversationId');
  try {
    const rows = await db.query.messages.findMany({
      where: eq(messages.conversationId, conversationId),
      orderBy: (m, { asc }) => [asc(m.createdAt)],
    });
    return { ok: true, value: rows };
  } catch (cause) {
    return { ok: false, error: { code: 'DB_ERROR', message: 'getMessagesByConversationId failed', cause } };
  } finally {
    if (process.env['NODE_ENV'] === 'development') console.timeEnd('[repo] getMessagesByConversationId');
  }
}

// =====================================================================
// Collection operations (Day 13 — SEL-141)
// =====================================================================

export async function createCollection(data: NewCollectionRow): Promise<Result<CollectionRow>> {
  if (process.env['NODE_ENV'] === 'development') console.time('[repo] createCollection');
  try {
    const [row] = await db.insert(collections).values(data).returning();
    if (!row) return { ok: false, error: { code: 'DB_INSERT_FAILED', message: 'createCollection returned no row' } };
    return { ok: true, value: row };
  } catch (cause) {
    return { ok: false, error: { code: 'DB_ERROR', message: 'createCollection failed', cause } };
  } finally {
    if (process.env['NODE_ENV'] === 'development') console.timeEnd('[repo] createCollection');
  }
}

export async function getCollectionById(id: string): Promise<Result<CollectionRow | null>> {
  if (process.env['NODE_ENV'] === 'development') console.time('[repo] getCollectionById');
  try {
    const row = await db.query.collections.findFirst({ where: eq(collections.id, id) });
    return { ok: true, value: row ?? null };
  } catch (cause) {
    return { ok: false, error: { code: 'DB_ERROR', message: 'getCollectionById failed', cause } };
  } finally {
    if (process.env['NODE_ENV'] === 'development') console.timeEnd('[repo] getCollectionById');
  }
}

export async function listCollections(): Promise<Result<CollectionRow[]>> {
  if (process.env['NODE_ENV'] === 'development') console.time('[repo] listCollections');
  try {
    const rows = await db.query.collections.findMany({
      orderBy: (c, { desc }) => [desc(c.createdAt)],
    });
    return { ok: true, value: rows };
  } catch (cause) {
    return { ok: false, error: { code: 'DB_ERROR', message: 'listCollections failed', cause } };
  } finally {
    if (process.env['NODE_ENV'] === 'development') console.timeEnd('[repo] listCollections');
  }
}

export async function updateCollection(
  id: string,
  data: Partial<Pick<CollectionRow, 'name' | 'description'>>,
): Promise<Result<CollectionRow>> {
  if (process.env['NODE_ENV'] === 'development') console.time('[repo] updateCollection');
  try {
    const [row] = await db
      .update(collections)
      .set({ ...data, updatedAt: new Date() })
      .where(eq(collections.id, id))
      .returning();
    if (!row) return { ok: false, error: { code: 'DB_NOT_FOUND', message: `Collection ${id} not found` } };
    return { ok: true, value: row };
  } catch (cause) {
    return { ok: false, error: { code: 'DB_ERROR', message: 'updateCollection failed', cause } };
  } finally {
    if (process.env['NODE_ENV'] === 'development') console.timeEnd('[repo] updateCollection');
  }
}

export async function deleteCollection(id: string): Promise<Result<void>> {
  if (process.env['NODE_ENV'] === 'development') console.time('[repo] deleteCollection');
  try {
    await db.delete(collections).where(eq(collections.id, id));
    return { ok: true, value: undefined };
  } catch (cause) {
    return { ok: false, error: { code: 'DB_ERROR', message: 'deleteCollection failed', cause } };
  } finally {
    if (process.env['NODE_ENV'] === 'development') console.timeEnd('[repo] deleteCollection');
  }
}

/**
 * Add a document to a collection (idempotent — ignores duplicate membership).
 */
export async function addDocumentToCollection(
  collectionId: string,
  documentId: string,
): Promise<Result<DocumentCollectionRow>> {
  if (process.env['NODE_ENV'] === 'development') console.time('[repo] addDocumentToCollection');
  try {
    const [row] = await db
      .insert(documentCollections)
      .values({ collectionId, documentId })
      .onConflictDoNothing()
      .returning();
    // row is undefined if conflicted (already a member) — that's fine
    if (!row) {
      const existing = await db.query.documentCollections.findFirst({
        where: (dc, { and }) =>
          and(eq(dc.collectionId, collectionId), eq(dc.documentId, documentId)),
      });
      if (!existing) return { ok: false, error: { code: 'DB_ERROR', message: 'addDocumentToCollection: no row' } };
      return { ok: true, value: existing };
    }
    return { ok: true, value: row };
  } catch (cause) {
    return { ok: false, error: { code: 'DB_ERROR', message: 'addDocumentToCollection failed', cause } };
  } finally {
    if (process.env['NODE_ENV'] === 'development') console.timeEnd('[repo] addDocumentToCollection');
  }
}

export async function removeDocumentFromCollection(
  collectionId: string,
  documentId: string,
): Promise<Result<void>> {
  if (process.env['NODE_ENV'] === 'development') console.time('[repo] removeDocumentFromCollection');
  try {
    await db
      .delete(documentCollections)
      .where(
        sql`collection_id = ${collectionId} AND document_id = ${documentId}`,
      );
    return { ok: true, value: undefined };
  } catch (cause) {
    return { ok: false, error: { code: 'DB_ERROR', message: 'removeDocumentFromCollection failed', cause } };
  } finally {
    if (process.env['NODE_ENV'] === 'development') console.timeEnd('[repo] removeDocumentFromCollection');
  }
}

/**
 * Return all documents that belong to a collection (with their status).
 */
export async function getCollectionDocuments(
  collectionId: string,
): Promise<Result<DocumentRow[]>> {
  if (process.env['NODE_ENV'] === 'development') console.time('[repo] getCollectionDocuments');
  try {
    type RawDoc = { id: string; filename: string; mime_type: string; status: DocumentRow['status']; error_message: string | null; created_at: Date | string; updated_at: Date | string };
    const rows = (await db.execute(sql`
      SELECT d.id, d.filename, d.mime_type, d.status, d.error_message, d.created_at, d.updated_at
      FROM documents d
      JOIN document_collections dc ON dc.document_id = d.id
      WHERE dc.collection_id = ${collectionId}
      ORDER BY d.created_at DESC
    `)) as RawDoc[];

    return {
      ok: true,
      value: rows.map((r) => ({
        id: r.id, filename: r.filename, mimeType: r.mime_type,
        status: r.status, errorMessage: r.error_message,
        rawContent: null, createdAt: coerceUtcDate(r.created_at), updatedAt: coerceUtcDate(r.updated_at),
      })),
    };
  } catch (cause) {
    return { ok: false, error: { code: 'DB_ERROR', message: 'getCollectionDocuments failed', cause } };
  } finally {
    if (process.env['NODE_ENV'] === 'development') console.timeEnd('[repo] getCollectionDocuments');
  }
}

// =====================================================================
// Query log operations (Day 14 — SEL-142)
// =====================================================================

export async function createQueryLog(data: NewQueryLogRow): Promise<Result<QueryLogRow>> {
  if (process.env['NODE_ENV'] === 'development') console.time('[repo] createQueryLog');
  try {
    const [row] = await db.insert(queryLogs).values(data).returning();
    if (!row) return { ok: false, error: { code: 'DB_INSERT_FAILED', message: 'createQueryLog returned no row' } };
    return { ok: true, value: row };
  } catch (cause) {
    return { ok: false, error: { code: 'DB_ERROR', message: 'createQueryLog failed', cause } };
  } finally {
    if (process.env['NODE_ENV'] === 'development') console.timeEnd('[repo] createQueryLog');
  }
}

/**
 * Update a query log after the stream completes with the answer + evaluation scores.
 * Called from the chat route's TransformStream.flush() callback.
 */
export async function updateQueryLog(
  id: string,
  data: Partial<Pick<QueryLogRow, 'answer' | 'faithfulness' | 'relevance' | 'citationCount'>>,
): Promise<Result<void>> {
  if (process.env['NODE_ENV'] === 'development') console.time('[repo] updateQueryLog');
  try {
    await db.update(queryLogs).set(data).where(eq(queryLogs.id, id));
    return { ok: true, value: undefined };
  } catch (cause) {
    return { ok: false, error: { code: 'DB_ERROR', message: 'updateQueryLog failed', cause } };
  } finally {
    if (process.env['NODE_ENV'] === 'development') console.timeEnd('[repo] updateQueryLog');
  }
}

/**
 * Aggregate statistics for the analytics dashboard.
 *
 * Returns:
 *  - totalQueries (all time)
 *  - p50LatencyMs, p95LatencyMs (pipeline latency percentiles)
 *  - avgFaithfulness, avgRelevance (LLM-judge quality averages)
 *  - dailyCounts (last 7 days — for bar chart)
 *  - topCitedDocuments (most cited by filename)
 *  - recentQueries (last 20)
 */
export async function getQueryStats(): Promise<
  Result<{
    totalQueries: number;
    p50LatencyMs: number | null;
    p95LatencyMs: number | null;
    avgFaithfulness: number | null;
    avgRelevance: number | null;
    dailyCounts: Array<{ date: string; count: number }>;
    topCitedDocuments: Array<{ documentId: string; filename: string; citationCount: number }>;
    recentQueries: Array<{ id: string; query: string; latencyMs: number | null; faithfulness: number | null; relevance: number | null; createdAt: Date }>;
  }>
> {
  if (process.env['NODE_ENV'] === 'development') console.time('[repo] getQueryStats');
  try {
    type AggRow = { total: number; p50: number | null; p95: number | null; avg_faith: number | null; avg_rel: number | null };
    type DayRow = { day: string; cnt: number };
    type TopDocRow = { document_id: string; filename: string; cnt: number };
    type RecentRow = { id: string; query: string; latency_ms: number | null; faithfulness: number | null; relevance: number | null; created_at: Date | string };

    const [aggResult, dailyResult, recentResult] = await Promise.all([
      db.execute(sql`
        SELECT
          COUNT(*)::int AS total,
          PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY latency_ms)::int AS p50,
          PERCENTILE_CONT(0.95) WITHIN GROUP (ORDER BY latency_ms)::int AS p95,
          AVG(faithfulness)::float8 AS avg_faith,
          AVG(relevance)::float8 AS avg_rel
        FROM query_logs
      `) as Promise<AggRow[]>,
      db.execute(sql`
        SELECT
          to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS day,
          COUNT(*)::int AS cnt
        FROM query_logs
        WHERE created_at >= NOW() - INTERVAL '7 days'
        GROUP BY day
        ORDER BY day ASC
      `) as Promise<DayRow[]>,
      db.execute(sql`
        SELECT id, query, latency_ms, faithfulness, relevance, created_at
        FROM query_logs
        ORDER BY created_at DESC
        LIMIT 20
      `) as Promise<RecentRow[]>,
    ]);

    // Top cited: join query_logs with documents via citations stored in answer context
    // Proxy: use most-queried document names from chunk retrieval counts
    // (Simpler approximation: most-mentioned filenames in recent queries are proxied by
    //  querying which documents have the most associated chunks — true citation tracking
    //  would require a separate citations table)
    const topDocResult = (await db.execute(sql`
      SELECT d.id AS document_id, d.filename, COUNT(c.id)::int AS cnt
      FROM documents d
      JOIN chunks c ON c.document_id = d.id
      WHERE d.status = 'indexed'
      GROUP BY d.id, d.filename
      ORDER BY cnt DESC
      LIMIT 5
    `)) as TopDocRow[];

    const agg = (aggResult as AggRow[])[0];

    return {
      ok: true,
      value: {
        totalQueries: agg?.total ?? 0,
        p50LatencyMs: agg?.p50 ?? null,
        p95LatencyMs: agg?.p95 ?? null,
        avgFaithfulness: agg?.avg_faith ?? null,
        avgRelevance: agg?.avg_rel ?? null,
        dailyCounts: (dailyResult as DayRow[]).map((r) => ({ date: r.day, count: r.cnt })),
        topCitedDocuments: topDocResult.map((r) => ({
          documentId: r.document_id,
          filename: r.filename,
          citationCount: r.cnt,
        })),
        recentQueries: (recentResult as RecentRow[]).map((r) => ({
          id: r.id,
          query: r.query,
          latencyMs: r.latency_ms,
          faithfulness: r.faithfulness,
          relevance: r.relevance,
          createdAt: coerceUtcDate(r.created_at),
        })),
      },
    };
  } catch (cause) {
    return { ok: false, error: { code: 'DB_ERROR', message: 'getQueryStats failed', cause } };
  } finally {
    if (process.env['NODE_ENV'] === 'development') console.timeEnd('[repo] getQueryStats');
  }
}

// =====================================================================
// Parent-Child Retrieval (Day 13 — SEL-144)
// =====================================================================

/**
 * Fetch parent chunks by their IDs — used by the query pipeline to expand
 * child chunk results into their larger parent context window.
 *
 * [INTERVIEW ANCHOR] Parent-child retrieval solves the precision-vs-context tradeoff:
 *   - Index small child chunks (256 tokens) → precise ANN matches
 *   - Expand to parent chunks (1024 tokens) → full context for generation
 * This is equivalent to "small-to-big retrieval" in LlamaIndex terminology.
 *
 * @param parentIds - Chunk IDs that are parents of retrieved child chunks
 */
export async function getParentChunks(parentIds: string[]): Promise<Result<ChunkRow[]>> {
  if (process.env['NODE_ENV'] === 'development') console.time('[repo] getParentChunks');
  try {
    if (parentIds.length === 0) return { ok: true, value: [] };
    const rows = await db.query.chunks.findMany({
      where: inArray(chunks.id, parentIds),
    });
    return { ok: true, value: rows };
  } catch (cause) {
    return { ok: false, error: { code: 'DB_ERROR', message: 'getParentChunks failed', cause } };
  } finally {
    if (process.env['NODE_ENV'] === 'development') console.timeEnd('[repo] getParentChunks');
  }
}

// =====================================================================
// Query decomposition (Day 14 — SEL-145)
// =====================================================================

/**
 * Record sub-queries generated by QueryDecomposer for a query log entry.
 * Used for evaluation tracing — view which sub-queries were used for an answer.
 */
export async function createQueryDecomposition(
  data: NewQueryDecompositionRow,
): Promise<Result<QueryDecompositionRow>> {
  if (process.env['NODE_ENV'] === 'development') console.time('[repo] createQueryDecomposition');
  try {
    const [row] = await db.insert(queryDecompositions).values(data).returning();
    if (!row) return { ok: false, error: { code: 'DB_INSERT_FAILED', message: 'createQueryDecomposition returned no row' } };
    return { ok: true, value: row };
  } catch (cause) {
    return { ok: false, error: { code: 'DB_ERROR', message: 'createQueryDecomposition failed', cause } };
  } finally {
    if (process.env['NODE_ENV'] === 'development') console.timeEnd('[repo] createQueryDecomposition');
  }
}

/** Atomic claim prevents two retry requests from deleting/inserting the same chunks. */
export async function claimDocumentReindex(id: string): Promise<Result<boolean>> {
  try {
    const rows = await db.update(documents).set({ status: 'processing', errorMessage: null, updatedAt: new Date() })
      .where(and(eq(documents.id, id), inArray(documents.status, ['indexed', 'failed'])))
      .returning({ id: documents.id });
    return { ok: true, value: rows.length === 1 };
  } catch (cause) { return { ok: false, error: { code: 'DB_ERROR', message: 'Reindex claim failed', cause } }; }
}

/** Publish a complete index atomically; callers have exclusively claimed processing. */
export async function publishDocumentChunks(id: string, rows: NewChunkRow[]): Promise<Result<void>> {
  try {
    if (rows.some(row => row.documentId !== id)) throw new Error('Document mismatch');
    await db.transaction(async tx => {
      const locked = await tx.select({ status: documents.status }).from(documents).where(eq(documents.id, id)).for('update');
      if (locked[0]?.status !== 'processing') throw new Error('Processing claim lost');
      await tx.delete(chunks).where(eq(chunks.documentId, id));
      if (rows.length) await tx.insert(chunks).values(rows);
      await tx.update(documents).set({ status: 'indexed', errorMessage: null, updatedAt: new Date() }).where(eq(documents.id, id));
    });
    return { ok: true, value: undefined };
  } catch (cause) { return { ok: false, error: { code: 'DB_PUBLISH_FAILED', message: 'Index publication failed', cause } }; }
}
export async function documentsWithIndexedContent(): Promise<Result<Array<DocumentRow & { hasIndexedContent: boolean }>>> {
  try {
    // Qualify documents.id so EXISTS does not resolve "id" against chunks.id.
    const rows = await db.select({ document: documents, hasIndexedContent: sql<boolean>`exists(select 1 from chunks where chunks.document_id = documents.id)` }).from(documents);
    return { ok: true, value: rows.map(r => ({ ...r.document, hasIndexedContent: Boolean(r.hasIndexedContent) })) };
  } catch (cause) { return { ok: false, error: { code: 'DB_ERROR', message: 'Document listing failed', cause } }; }
}
