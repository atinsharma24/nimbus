/**
 * @module api/collections
 * @description HTTP boundary for collection list management.
 *
 * GET  /api/collections — list all collections
 * POST /api/collections — create a new collection
 */

import { NextRequest, NextResponse } from 'next/server';
export const dynamic = 'force-dynamic';

import { z } from 'zod';
import { listCollections, createCollection } from '@nimbus/db';

export async function GET(): Promise<NextResponse> {
  const result = await listCollections();
  if (!result.ok) return NextResponse.json({ error: 'Failed to fetch collections' }, { status: 500 });

  return NextResponse.json({
    collections: result.value.map((c) => ({
      id: c.id,
      name: c.name,
      description: c.description,
      createdAt: c.createdAt.toISOString(),
    })),
  });
}

const createSchema = z.object({
  name: z.string().min(1).max(100),
  description: z.string().max(500).optional(),
});

export async function POST(request: NextRequest): Promise<NextResponse> {
  let body: unknown;
  try { body = await request.json(); } catch {
    return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 });
  }

  const validation = createSchema.safeParse(body);
  if (!validation.success) return NextResponse.json({ error: validation.error.flatten() }, { status: 400 });

  const result = await createCollection({
    name: validation.data.name,
    description: validation.data.description ?? null,
  });
  if (!result.ok) return NextResponse.json({ error: 'Failed to create collection' }, { status: 500 });

  const c = result.value;
  return NextResponse.json(
    { id: c.id, name: c.name, description: c.description, createdAt: c.createdAt.toISOString() },
    { status: 201 },
  );
}
