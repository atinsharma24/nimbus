'use client';

import { useEffect, useState, useCallback } from 'react';
import { Plus, MessageSquare } from 'lucide-react';

interface ConversationItem {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
}

interface ConversationListProps {
  activeId: string | null;
  onSelect: (id: string) => void;
  onNewChat: () => void;
  refreshTrigger?: number;
}

function SkeletonItem() {
  return <div className="h-7 w-full rounded-md skeleton" />;
}

export function ConversationList({
  activeId,
  onSelect,
  onNewChat,
  refreshTrigger,
}: ConversationListProps) {
  const [conversations, setConversations] = useState<ConversationItem[]>([]);
  const [loading, setLoading] = useState(true);

  const fetchConversations = useCallback(async () => {
    try {
      const res = await fetch('/api/conversations');
      if (!res.ok) return;
      const data = (await res.json()) as { conversations: ConversationItem[] };
      setConversations(data.conversations);
    } catch {
      // silent
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchConversations();
  }, [fetchConversations, refreshTrigger]);

  if (loading) {
    return (
      <div className="space-y-1.5">
        <SkeletonItem />
        <SkeletonItem />
        <SkeletonItem />
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-1">
      {/* New Chat */}
      <button
        onClick={onNewChat}
        className="flex w-full items-center gap-2 rounded-md border border-dashed border-[var(--color-border)] px-3 py-1.5 text-xs text-[var(--color-text-muted)] transition-colors hover:border-[var(--color-accent)] hover:text-[var(--color-accent)]"
      >
        <Plus className="h-3.5 w-3.5 shrink-0" />
        New chat
      </button>

      {conversations.length === 0 ? (
        <p className="py-3 text-center text-[10px] text-[var(--color-text-muted)]">
          No conversations yet
        </p>
      ) : (
        conversations.map((conv) => (
          <button
            key={conv.id}
            onClick={() => onSelect(conv.id)}
            className={`group flex w-full items-center gap-2 rounded-md px-3 py-1.5 text-left text-xs transition-colors ${
              activeId === conv.id
                ? 'bg-[var(--color-accent-dim)] text-[var(--color-accent)] font-medium'
                : 'text-[var(--color-text-muted)] hover:bg-[var(--color-surface-2)] hover:text-[var(--color-text)]'
            }`}
            title={conv.title}
          >
            <MessageSquare className="h-3 w-3 shrink-0 opacity-60" />
            <span className="truncate">{conv.title}</span>
          </button>
        ))
      )}
    </div>
  );
}
