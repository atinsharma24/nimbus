/**
 * @module api/collections/[id]
 * @description HTTP boundary for individual collection operations.
 *
 * GET    /api/collections/[id] — fetch collection + its documents
 * PATCH  /api/collections/[id] — update name/description
 * DELETE /api/collections/[id] — delete collection (cascade removes memberships)
 */

import { NextRequest, NextResponse } from 'next/server';
export const dynamic = 'force-dynamic';

import { z } from 'zod';
import {
  getCollectionById,
  getCollectionDocuments,
  updateCollection,
  deleteCollection,
} from '@nimbus/db';

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const { id } = await params;

  const [collResult, docsResult] = await Promise.all([
    getCollectionById(id),
    getCollectionDocuments(id),
  ]);

  if (!collResult.ok) return NextResponse.json({ error: 'Failed to fetch collection' }, { status: 500 });
  if (!collResult.value) return NextResponse.json({ error: 'Collection not found' }, { status: 404 });

  const c = collResult.value;
  return NextResponse.json({
    id: c.id,
    name: c.name,
    description: c.description,
    createdAt: c.createdAt.toISOString(),
    documents: docsResult.ok
      ? docsResult.value.map((d) => ({
          id: d.id,
          filename: d.filename,
          status: d.status,
          mimeType: d.mimeType,
          createdAt: d.createdAt.toISOString(),
        }))
      : [],
  });
}

const patchSchema = z.object({
  name: z.string().min(1).max(100).optional(),
  description: z.string().max(500).nullable().optional(),
});

export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const { id } = await params;

  let body: unknown;
  try { body = await request.json(); } catch {
    return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 });
  }

  const validation = patchSchema.safeParse(body);
  if (!validation.success) return NextResponse.json({ error: validation.error.flatten() }, { status: 400 });

  const result = await updateCollection(id, {
    ...(validation.data.name !== undefined && { name: validation.data.name }),
    ...(validation.data.description !== undefined && { description: validation.data.description }),
  });

  if (!result.ok) return NextResponse.json({ error: result.error.message }, { status: result.error.code === 'DB_NOT_FOUND' ? 404 : 500 });

  const c = result.value;
  return NextResponse.json({ id: c.id, name: c.name, description: c.description });
}

export async function DELETE(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const { id } = await params;
  const result = await deleteCollection(id);
  if (!result.ok) return NextResponse.json({ error: 'Failed to delete collection' }, { status: 500 });
  return new NextResponse(null, { status: 204 });
}
