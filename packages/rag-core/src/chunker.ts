/**
 * @module chunker
 * @description Chunking strategies for splitting document text into embeddable segments.
 *
 * Exported classes:
 *   FixedSizeChunker     — overlapping token windows (standard)
 *   ParentChildChunker   — two-pass: large parent chunks + small child chunks
 *
 * PATTERN: Strategy — implements the Chunker interface so the ingestion pipeline
 * can swap strategies without any other code changes.
 *
 * [INTERVIEW ANCHOR] Why overlap? A sentence split mid-thought at a chunk boundary
 * appears in both adjacent chunks. Without overlap, a query about that sentence
 * might retrieve neither chunk because neither has enough context to score highly.
 * 64-token overlap = roughly 2–3 sentences of shared context.
 */

import { encode, decode } from 'gpt-tokenizer';
import { MAX_CHUNK_SIZE, CHUNK_OVERLAP } from '@nimbus/config';
import type { Result, Chunk } from '@nimbus/config';
import type { Chunker, ChunkOptions } from './interfaces';

// Default token sizes for parent-child chunking
const PARENT_CHUNK_SIZE = 1024;  // large context for LLM generation
const CHILD_CHUNK_SIZE = 256;    // small window for precise ANN retrieval
const CHILD_CHUNK_OVERLAP = 32;  // minimal overlap for child chunks

export class FixedSizeChunker implements Chunker {
  /**
   * Split raw document text into overlapping fixed-size chunks.
   *
   * Algorithm:
   *  1. Tokenize full text → BPE token array
   *  2. Slide a window of `maxTokens` tokens, stepping `maxTokens - overlap` per iteration
   *  3. Decode each window back to UTF-8 string
   *  4. Build a Chunk object for each window
   *
   * [INTERVIEW ANCHOR] gpt-tokenizer uses the same BPE vocabulary as GPT-4 / nomic-embed-text.
   * Token count is not character count — "hello" is 1 token, "supercalifragilistic" is 6.
   * We tokenize then slice so chunk boundaries fall on token boundaries, not character boundaries.
   *
   * @param text - Raw document text (post-parser stage)
   * @param documentId - Parent document UUID (written onto every chunk for FK integrity)
   * @param options - Override maxTokens and overlap defaults
   * @returns Result<Chunk[]> — never throws; errors are wrapped in Result
   */
  chunk(
    text: string,
    documentId: string,
    options?: Partial<ChunkOptions>,
  ): Result<Chunk[]> {
    if (process.env['NODE_ENV'] === 'development') console.time('[chunker] FixedSizeChunker.chunk');
    try {
      if (!text || text.trim().length === 0) {
        return {
          ok: false,
          error: { code: 'CHUNKER_EMPTY_INPUT', message: 'Cannot chunk empty or whitespace-only text' },
        };
      }

      const maxTokens = options?.maxTokens ?? MAX_CHUNK_SIZE;
      const overlap = options?.overlap ?? CHUNK_OVERLAP;
      const step = maxTokens - overlap;

      if (step <= 0) {
        return {
          ok: false,
          error: {
            code: 'CHUNKER_INVALID_OPTIONS',
            message: `overlap (${overlap}) must be less than maxTokens (${maxTokens})`,
          },
        };
      }

      const tokens = encode(text);
      const resultChunks: Chunk[] = [];
      let chunkIndex = 0;

      for (let start = 0; start < tokens.length; start += step) {
        const windowTokens = tokens.slice(start, start + maxTokens);
        const content = decode(windowTokens);

        if (content.trim().length > 0) {
          resultChunks.push({
            id: crypto.randomUUID(),
            documentId,
            content,
            chunkIndex: chunkIndex++,
          });
        }
      }

      if (resultChunks.length === 0) {
        return {
          ok: false,
          error: { code: 'CHUNKER_NO_CHUNKS', message: 'Text produced zero chunks after tokenization' },
        };
      }

      return { ok: true, value: resultChunks };
    } catch (cause) {
      return {
        ok: false,
        error: { code: 'CHUNKER_ERROR', message: 'FixedSizeChunker.chunk threw unexpectedly', cause },
      };
    } finally {
      if (process.env['NODE_ENV'] === 'development') console.timeEnd('[chunker] FixedSizeChunker.chunk');
    }
  }
}

/**
 * ParentChildChunker — produces two levels of chunks in a single pass.
 *
 * MOTIVATION (SEL-144 Parent-Child Retrieval):
 *   Standard chunking forces a tradeoff: small chunks → precise retrieval,
 *   large chunks → rich LLM context. ParentChildChunker has both:
 *     - Parent chunks (1024 tokens, no overlap) — stored for context expansion
 *     - Child chunks (256 tokens, minimal overlap) — embedded and indexed for ANN search
 *   Each child chunk carries a `parentChunkId` FK so the pipeline can "zoom out"
 *   from a precise child match to its full parent context before calling the LLM.
 *
 * [INTERVIEW ANCHOR] This is the "small-to-big retrieval" technique. At retrieval time:
 *   1. Embed the query; search child chunks (small, precise)
 *   2. Fetch parent chunk for each retrieved child (large, full context)
 *   3. Deduplicate parents (multiple children of the same parent appear once)
 *   4. Send parent content to the LLM — not the small child snippets
 * Result: query precision stays high AND the LLM gets full surrounding context.
 *
 * OUTPUT:
 *   Returns parent chunks + child chunks concatenated: [...parents, ...children]
 *   The pipeline inserts ALL of them; children are identified by parentChunkId != null.
 *   Only children (embedding targets) are embedded by the Embedder stage.
 */
export class ParentChildChunker implements Chunker {
  private readonly parentSize: number;
  private readonly childSize: number;
  private readonly childOverlap: number;

  constructor(options?: { parentSize?: number; childSize?: number; childOverlap?: number }) {
    this.parentSize = options?.parentSize ?? PARENT_CHUNK_SIZE;
    this.childSize = options?.childSize ?? CHILD_CHUNK_SIZE;
    this.childOverlap = options?.childOverlap ?? CHILD_CHUNK_OVERLAP;
  }

  /**
   * Produce parent chunks, then for each parent produce child chunks pointing to it.
   * Returns all chunks (parents first, then children) in one Result<Chunk[]>.
   *
   * The pipeline must handle children differently from standard chunks:
   *   - Embed only child chunks (parents have no embedding)
   *   - On query, expand retrieved children to their parents before generation
   */
  chunk(text: string, documentId: string): Result<Chunk[]> {
    if (process.env['NODE_ENV'] === 'development') console.time('[chunker] ParentChildChunker.chunk');
    try {
      if (!text || text.trim().length === 0) {
        return {
          ok: false,
          error: { code: 'CHUNKER_EMPTY_INPUT', message: 'Cannot chunk empty or whitespace-only text' },
        };
      }

      if (this.childSize >= this.parentSize) {
        return {
          ok: false,
          error: {
            code: 'CHUNKER_INVALID_OPTIONS',
            message: `childSize (${this.childSize}) must be smaller than parentSize (${this.parentSize})`,
          },
        };
      }

      const tokens = encode(text);
      const parentChunks: Chunk[] = [];
      const childChunks: Chunk[] = [];
      let parentIndex = 0;

      // Pass 1: slice parent windows (no overlap — each token appears in exactly one parent)
      for (let start = 0; start < tokens.length; start += this.parentSize) {
        const parentTokens = tokens.slice(start, start + this.parentSize);
        const parentContent = decode(parentTokens);
        if (!parentContent.trim()) continue;

        const parentId = crypto.randomUUID();
        parentChunks.push({
          id: parentId,
          documentId,
          content: parentContent,
          chunkIndex: parentIndex++,
          parentChunkId: null,  // parents have no parent
        });

        // Pass 2: slice child windows within this parent's token range
        const childStep = this.childSize - this.childOverlap;
        let childIndex = 0;
        for (let cs = 0; cs < parentTokens.length; cs += childStep) {
          const childTokens = parentTokens.slice(cs, cs + this.childSize);
          const childContent = decode(childTokens);
          if (!childContent.trim()) continue;

          childChunks.push({
            id: crypto.randomUUID(),
            documentId,
            content: childContent,
            chunkIndex: childIndex++,
            parentChunkId: parentId,  // FK → parent chunk
          });
        }
      }

      if (parentChunks.length === 0) {
        return {
          ok: false,
          error: { code: 'CHUNKER_NO_CHUNKS', message: 'ParentChildChunker produced zero parent chunks' },
        };
      }

      // Return parents first, then children — pipeline inserts in this order
      return { ok: true, value: [...parentChunks, ...childChunks] };
    } catch (cause) {
      return {
        ok: false,
        error: { code: 'CHUNKER_ERROR', message: 'ParentChildChunker.chunk threw unexpectedly', cause },
      };
    } finally {
      if (process.env['NODE_ENV'] === 'development') console.timeEnd('[chunker] ParentChildChunker.chunk');
    }
  }
}
