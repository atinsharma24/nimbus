/**
 * @module schema
 * @description Drizzle ORM schema for Project Nimbus.
 * Defines all tables: documents, chunks, conversations, messages,
 * collections, document_collections, query_logs.
 *
 * PATTERN: Schema-First — TypeScript types are derived from schema definitions,
 * ensuring the TS type and the DB column are always in sync at compile time.
 *
 * [INTERVIEW ANCHOR] pgvector stores high-dimensional float arrays as a
 * native Postgres type. The HNSW index enables O(log n) approximate
 * nearest-neighbor search — vastly faster than brute-force O(n × dim).
 */

import {
  pgTable,
  text,
  integer,
  real,
  timestamp,
  pgEnum,
  customType,
  uuid,
  uniqueIndex,
} from 'drizzle-orm/pg-core';

// =============================================================
// Custom type: vector(dim) — not natively supported by Drizzle yet.
// Maps the pgvector SQL type to number[] in TypeScript.
// =============================================================
const vector = (name: string, dimensions: number) =>
  customType<{ data: number[]; driverData: string }>({
    dataType() {
      return `vector(${dimensions})`;
    },
    toDriver(value: number[]): string {
      return `[${value.join(',')}]`;
    },
    fromDriver(value: string): number[] {
      return value.slice(1, -1).split(',').map(Number);
    },
  })(name);

// =============================================================
// Custom type: bytea — stores arbitrary binary data (file bytes).
// =============================================================
const bytea = (name: string) =>
  customType<{ data: Buffer; driverData: Buffer }>({
    dataType() {
      return 'bytea';
    },
  })(name);

// =============================================================
// Enums
// =============================================================

/**
 * Document processing status.
 * State machine: pending → processing → indexed
 *                                    └──→ failed
 */
export const documentStatusEnum = pgEnum('document_status', [
  'pending',
  'processing',
  'indexed',
  'failed',
]);

// =============================================================
// Core RAG tables
// =============================================================

/**
 * documents — parent table for user-uploaded source files.
 * One document → many chunks (one-to-many).
 * rawContent stores original bytes for re-indexing without re-uploading.
 */
export const documents = pgTable('documents', {
  id: uuid('id').primaryKey().defaultRandom(),
  filename: text('filename').notNull(),
  mimeType: text('mime_type').notNull(),
  status: documentStatusEnum('status').notNull().default('pending'),
  errorMessage: text('error_message'),
  rawContent: bytea('raw_content'),
  createdAt: timestamp('created_at').notNull().defaultNow(),
  updatedAt: timestamp('updated_at').notNull().defaultNow(),
});

/**
 * chunks — sub-document segments after the Chunker stage.
 * Each chunk is independently embedded and searchable via pgvector.
 *
 * PARENT-CHILD RETRIEVAL (SEL-144): When parentChunkId is set, this is a
 * "child chunk" — small (256 tokens), used for precise ANN retrieval.
 * After retrieval, the pipeline expands child chunks to their parent (1024 tokens)
 * before sending context to the LLM. This solves the precision-vs-context tradeoff:
 *   Index small → retrieve precisely → generate with full context.
 *
 * [HYBRID SEARCH NOTE] Full-text search uses PostgreSQL's to_tsvector()
 * over the content column at query time. For performance on large datasets,
 * create a functional GIN index manually after db:push:
 *   CREATE INDEX ON chunks USING gin(to_tsvector('english', content));
 */
export const chunks = pgTable('chunks', {
  id: uuid('id').primaryKey().defaultRandom(),
  documentId: uuid('document_id')
    .notNull()
    .references(() => documents.id, { onDelete: 'cascade' }),
  content: text('content').notNull(),
  chunkIndex: integer('chunk_index').notNull(),
  embedding: vector('embedding', 1536),
  /**
   * FK to a parent chunk (larger context window).
   * Null for standard chunks and for parent chunks themselves.
   * Only populated on child chunks created by ParentChildChunker.
   */
  parentChunkId: uuid('parent_chunk_id'),
  createdAt: timestamp('created_at').notNull().defaultNow(),
});

// =============================================================
// Conversation / message tables (Day 11 — SEL-139)
// =============================================================

/**
 * conversations — a named session grouping a sequence of chat messages.
 */
export const conversations = pgTable('conversations', {
  id: uuid('id').primaryKey().defaultRandom(),
  title: text('title').notNull(),
  createdAt: timestamp('created_at').notNull().defaultNow(),
  updatedAt: timestamp('updated_at').notNull().defaultNow(),
});

/**
 * messages — individual turns within a conversation.
 * role mirrors LLM message format so history can be passed directly to Groq.
 */
export const messages = pgTable('messages', {
  id: uuid('id').primaryKey().defaultRandom(),
  conversationId: uuid('conversation_id')
    .notNull()
    .references(() => conversations.id, { onDelete: 'cascade' }),
  role: text('role').$type<'user' | 'assistant'>().notNull(),
  content: text('content').notNull(),
  createdAt: timestamp('created_at').notNull().defaultNow(),
});

// =============================================================
// Collection tables (Day 13 — SEL-141)
// =============================================================

/**
 * collections — named groups of documents for scoped RAG.
 * Retrieval scoped to a collection only searches chunks from its documents.
 *
 * [INTERVIEW ANCHOR] Namespace/tenant isolation in vector DBs: instead of
 * physically partitioning the vector index (expensive), we filter via a JOIN
 * against the document_collections table. The HNSW index still runs globally
 * but the result set is filtered post-ANN. For very large datasets, per-collection
 * sub-indexes would be needed — this is the first known trade-off.
 */
export const collections = pgTable('collections', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: text('name').notNull(),
  description: text('description'),
  createdAt: timestamp('created_at').notNull().defaultNow(),
  updatedAt: timestamp('updated_at').notNull().defaultNow(),
});

/**
 * document_collections — many-to-many join between documents and collections.
 * A document can belong to multiple collections; a collection holds many documents.
 * Unique constraint prevents duplicate membership.
 */
export const documentCollections = pgTable(
  'document_collections',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    collectionId: uuid('collection_id')
      .notNull()
      .references(() => collections.id, { onDelete: 'cascade' }),
    documentId: uuid('document_id')
      .notNull()
      .references(() => documents.id, { onDelete: 'cascade' }),
    addedAt: timestamp('added_at').notNull().defaultNow(),
  },
  (t) => ({
    // One document can appear in a collection at most once
    uniqMembership: uniqueIndex('dc_collection_document_uniq').on(t.collectionId, t.documentId),
  }),
);

// =============================================================
// Evaluation / analytics tables (Day 14 — SEL-142)
// =============================================================

/**
 * query_logs — records every RAG query with latency and quality scores.
 *
 * [INTERVIEW ANCHOR] LLM-as-judge evaluation is the standard approach for
 * automated RAG quality measurement. Two metrics:
 *   faithfulness: are all claims in the answer grounded in the retrieved context?
 *   relevance: does the answer actually address the question that was asked?
 * Both scored [0, 1] by a second LLM call after generation completes.
 *
 * These logs feed the /api/analytics dashboard so teams can monitor RAG quality
 * over time — essential before shipping to production users.
 */
export const queryLogs = pgTable('query_logs', {
  id: uuid('id').primaryKey().defaultRandom(),
  // Nullable FKs — a query log can exist without a conversation (direct API calls)
  conversationId: uuid('conversation_id').references(() => conversations.id, {
    onDelete: 'set null',
  }),
  collectionId: uuid('collection_id').references(() => collections.id, {
    onDelete: 'set null',
  }),
  query: text('query').notNull(),
  // Filled after stream completes (via TransformStream flush in chat route)
  answer: text('answer'),
  latencyMs: integer('latency_ms'),
  chunkCount: integer('chunk_count'),
  citationCount: integer('citation_count'),
  // LLM-as-judge scores — filled async after evaluation completes
  faithfulness: real('faithfulness'),
  relevance: real('relevance'),
  model: text('model'),
  createdAt: timestamp('created_at').notNull().defaultNow(),
});

// =============================================================
// Query decomposition table (Day 14 — SEL-145)
// =============================================================

/**
 * query_decompositions — records sub-queries generated by QueryDecomposer.
 *
 * [INTERVIEW ANCHOR] Query decomposition breaks a complex multi-hop question
 * into 2–4 atomic sub-queries. Each sub-query is answered independently via
 * the full retrieval pipeline. Answers are merged and synthesized by the LLM.
 * This enables true multi-document reasoning that a single retrieval pass misses.
 *
 * Example: "Compare Q3 and Q4 revenue and explain drivers" →
 *   sub-queries: ["What was Q3 revenue?", "What was Q4 revenue?", "What drove the change?"]
 */
export const queryDecompositions = pgTable('query_decompositions', {
  id: uuid('id').primaryKey().defaultRandom(),
  queryLogId: uuid('query_log_id').references(() => queryLogs.id, { onDelete: 'cascade' }),
  subQuery: text('sub_query').notNull(),
  subQueryIndex: integer('sub_query_index').notNull(),
  createdAt: timestamp('created_at').notNull().defaultNow(),
});

// =============================================================
// Exported TypeScript types — schema-first pattern.
// Never hand-write types that duplicate DB columns.
// =============================================================
export type DocumentRow = typeof documents.$inferSelect;
export type NewDocumentRow = typeof documents.$inferInsert;
export type ChunkRow = typeof chunks.$inferSelect;
export type NewChunkRow = typeof chunks.$inferInsert;
export type ConversationRow = typeof conversations.$inferSelect;
export type NewConversationRow = typeof conversations.$inferInsert;
export type MessageRow = typeof messages.$inferSelect;
export type NewMessageRow = typeof messages.$inferInsert;
export type CollectionRow = typeof collections.$inferSelect;
export type NewCollectionRow = typeof collections.$inferInsert;
export type DocumentCollectionRow = typeof documentCollections.$inferSelect;
export type NewDocumentCollectionRow = typeof documentCollections.$inferInsert;
export type QueryLogRow = typeof queryLogs.$inferSelect;
export type NewQueryLogRow = typeof queryLogs.$inferInsert;
export type QueryDecompositionRow = typeof queryDecompositions.$inferSelect;
export type NewQueryDecompositionRow = typeof queryDecompositions.$inferInsert;
