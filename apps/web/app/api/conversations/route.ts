/**
 * @module api/conversations
 * @description HTTP boundary for conversation list management.
 *
 * GET /api/conversations — list all conversations (for sidebar)
 *
 * Note: conversations are created implicitly by the chat route on the first
 * message. There is no POST /api/conversations — the chat route is the
 * canonical entry point for creating new conversations.
 */

import { NextResponse } from 'next/server';
export const dynamic = 'force-dynamic';

import { listConversations } from '@nimbus/db';

// =====================================================================
// GET /api/conversations — list for conversation sidebar
// =====================================================================

export async function GET(): Promise<NextResponse> {
  const result = await listConversations();

  if (!result.ok) {
    return NextResponse.json({ error: 'Failed to fetch conversations' }, { status: 500 });
  }

  return NextResponse.json({
    conversations: result.value.map((c) => ({
      id: c.id,
      title: c.title,
      createdAt: c.createdAt.toISOString(),
      updatedAt: c.updatedAt.toISOString(),
    })),
  });
}
