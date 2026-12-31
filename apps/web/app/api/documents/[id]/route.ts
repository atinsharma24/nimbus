/**
 * @module api/documents/[id]
 * @description HTTP boundary for individual document operations.
 *
 * GET  /api/documents/[id] — fetch document details with chunk count
 * DELETE /api/documents/[id] — delete document and all its chunks (cascade)
 *
 * [INTERVIEW ANCHOR] HTTP 204 No Content is the correct status for successful DELETE.
 * There is no body to return — the resource no longer exists.
 */

import { NextRequest, NextResponse } from 'next/server';
export const dynamic = 'force-dynamic';

import {
  getDocumentWithChunkCount,
  deleteDocument,
} from '@nimbus/db';

// =====================================================================
// GET /api/documents/[id] — document detail with chunk count
// =====================================================================

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const { id } = await params;

  const result = await getDocumentWithChunkCount(id);

  if (!result.ok) {
    return NextResponse.json({ error: 'Failed to fetch document' }, { status: 500 });
  }

  if (!result.value) {
    return NextResponse.json({ error: 'Document not found' }, { status: 404 });
  }

  const { doc, chunkCount } = result.value;

  return NextResponse.json({
    id: doc.id,
    filename: doc.filename,
    status: doc.status,
    mimeType: doc.mimeType,
    errorMessage: doc.status === 'failed' ? 'Indexing failed. Check readiness and retry.' : null,
    chunkCount,
    createdAt: doc.createdAt.toISOString(),
    updatedAt: doc.updatedAt.toISOString(),
  });
}

// =====================================================================
// DELETE /api/documents/[id] — remove document + cascade delete its chunks
// =====================================================================

export async function DELETE(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const { id } = await params;

  const result = await deleteDocument(id);

  if (!result.ok) {
    console.error(`[api/documents/${id}] deleteDocument failed:`);
    return NextResponse.json({ error: 'Failed to delete document' }, { status: 500 });
  }

  // 204 No Content — resource deleted, no body
  return new NextResponse(null, { status: 204 });
}
