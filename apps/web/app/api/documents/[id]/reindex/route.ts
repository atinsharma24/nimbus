/**
 * @module api/documents/[id]/reindex
 * @description Re-index a previously uploaded document.
 *
 * POST /api/documents/[id]/reindex
 *
 * Use case: a document reached "failed" status due to a transient error
 * (e.g., OpenAI rate limit, network blip). Rather than deleting and re-uploading,
 * the user clicks "Retry" in the UI and we replay the ingestion pipeline
 * using the raw bytes stored at upload time.
 *
 * [INTERVIEW ANCHOR] This is the "idempotent re-run" pattern:
 *   1. Delete existing chunks (they may be partial/corrupt)
 *   2. Reset document status to 'pending'
 *   3. Kick off ingestDocument fire-and-forget (same as original upload)
 *
 * We guard against concurrent re-index attempts by checking status = 'processing'.
 * Without this guard, two simultaneous clicks would create duplicate chunks.
 */

import { NextRequest, NextResponse } from 'next/server';
export const dynamic = 'force-dynamic';

import {
  getDocumentRawContent,
  getDocumentById,
  updateDocumentStatus,
  deleteChunksByDocumentId,
} from '@nimbus/db';
import { ingestDocument } from '@nimbus/rag-core';

// =====================================================================
// POST /api/documents/[id]/reindex
// =====================================================================

export async function POST(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const { id } = await params;

  // 1. Fetch current document state
  const docResult = await getDocumentById(id);
  if (!docResult.ok) {
    return NextResponse.json({ error: 'Failed to fetch document' }, { status: 500 });
  }
  if (!docResult.value) {
    return NextResponse.json({ error: 'Document not found' }, { status: 404 });
  }

  const doc = docResult.value;

  // 2. Guard: refuse if already processing to prevent duplicate chunks
  if (doc.status === 'processing') {
    return NextResponse.json(
      { error: 'Document is already being processed. Try again once it completes.' },
      { status: 409 },
    );
  }

  // 3. Retrieve stored raw bytes
  const rawResult = await getDocumentRawContent(id);
  if (!rawResult.ok) {
    return NextResponse.json({ error: 'Failed to retrieve raw content' }, { status: 500 });
  }
  if (!rawResult.value?.rawContent) {
    return NextResponse.json(
      { error: 'No raw content stored for this document — re-upload the file to re-index.' },
      { status: 422 },
    );
  }

  const { rawContent, mimeType } = rawResult.value;

  // 4. Delete existing (possibly partial) chunks
  const deleteChunksResult = await deleteChunksByDocumentId(id);
  if (!deleteChunksResult.ok) {
    console.error(`[api/reindex/${id}] deleteChunksByDocumentId failed:`, deleteChunksResult.error);
    return NextResponse.json({ error: 'Failed to clear existing chunks' }, { status: 500 });
  }

  // 5. Reset status to pending so the UI shows the document is queued
  await updateDocumentStatus(id, 'pending');

  // 6. Fire-and-forget: re-run the full ingestion pipeline
  // [INTERVIEW ANCHOR] Identical to the original upload — ingestDocument is idempotent
  // because we deleted the stale chunks in step 4.
  void (async () => {
    try {
      await ingestDocument(id, rawContent, mimeType);
    } catch (err) {
      console.error(`[api/reindex/${id}] Background re-index error:`, err);
    }
  })();

  return NextResponse.json(
    { documentId: id, status: 'pending', message: 'Re-indexing started' },
    { status: 202 },
  );
}
