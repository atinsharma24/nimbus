/**
 * @module api/conversations/[id]
 * @description HTTP boundary for fetching messages in a conversation.
 *
 * GET /api/conversations/[id] — fetch conversation metadata + all messages
 *
 * Used by ChatWindow when the user selects an existing conversation from the
 * sidebar — loads the full message history to display.
 */

import { NextRequest, NextResponse } from 'next/server';
export const dynamic = 'force-dynamic';

import { getConversationById, getMessagesByConversationId } from '@nimbus/db';

// =====================================================================
// GET /api/conversations/[id]
// =====================================================================

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const { id } = await params;

  const [convResult, msgsResult] = await Promise.all([
    getConversationById(id),
    getMessagesByConversationId(id),
  ]);

  if (!convResult.ok || !msgsResult.ok) {
    return NextResponse.json({ error: 'Failed to fetch conversation' }, { status: 500 });
  }

  if (!convResult.value) {
    return NextResponse.json({ error: 'Conversation not found' }, { status: 404 });
  }

  const conv = convResult.value;

  return NextResponse.json({
    id: conv.id,
    title: conv.title,
    createdAt: conv.createdAt.toISOString(),
    messages: msgsResult.value.map((m) => ({
      id: m.id,
      role: m.role,
      content: m.content,
      createdAt: m.createdAt.toISOString(),
    })),
  });
}
