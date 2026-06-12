/**
 * @module api/collections/[id]/documents
 * @description Manage document membership within a collection.
 *
 * POST   /api/collections/[id]/documents  — add a document to the collection
 * DELETE /api/collections/[id]/documents  — remove a document from the collection
 *
 * [INTERVIEW ANCHOR] Both operations are idempotent:
 *   POST: onConflictDoNothing in the repository — safe to call multiple times
 *   DELETE: SQL DELETE has no effect if the row doesn't exist
 */

import { NextRequest, NextResponse } from 'next/server';
export const dynamic = 'force-dynamic';

import { z } from 'zod';
import { addDocumentToCollection, removeDocumentFromCollection } from '@nimbus/db';

const bodySchema = z.object({
  documentId: z.string().uuid(),
});

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const { id: collectionId } = await params;

  let body: unknown;
  try { body = await request.json(); } catch {
    return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 });
  }

  const validation = bodySchema.safeParse(body);
  if (!validation.success) return NextResponse.json({ error: validation.error.flatten() }, { status: 400 });

  const result = await addDocumentToCollection(collectionId, validation.data.documentId);
  if (!result.ok) return NextResponse.json({ error: 'Failed to add document to collection' }, { status: 500 });

  return NextResponse.json({ message: 'Document added to collection' }, { status: 200 });
}

export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const { id: collectionId } = await params;

  let body: unknown;
  try { body = await request.json(); } catch {
    return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 });
  }

  const validation = bodySchema.safeParse(body);
  if (!validation.success) return NextResponse.json({ error: validation.error.flatten() }, { status: 400 });

  const result = await removeDocumentFromCollection(collectionId, validation.data.documentId);
  if (!result.ok) return NextResponse.json({ error: 'Failed to remove document from collection' }, { status: 500 });

  return new NextResponse(null, { status: 204 });
}
