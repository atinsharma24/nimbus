'use client';

import { useState, useCallback } from 'react';
import { useRemoteData } from './use-remote-data';
import { LoadError } from './load-error';
import { toast } from 'sonner';
import { Layers, FolderOpen, Plus, Loader2, X } from 'lucide-react';

interface CollectionItem {
  id: string;
  name: string;
  description?: string | null;
}

interface CollectionPickerProps {
  activeId: string | null;
  onSelect: (id: string | null) => void;
  refreshTrigger?: number;
}

const validCollections = (value: { collections: CollectionItem[] }) => Array.isArray(value?.collections) && value.collections.every((c) => c && typeof c.id === 'string' && typeof c.name === 'string');

export function CollectionPicker({ activeId, onSelect, refreshTrigger }: CollectionPickerProps) {
  const { data, setData, loading, error, reload } = useRemoteData('/api/collections', validCollections, refreshTrigger);
  const collections = data?.collections ?? [];
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState('');
  const [showCreate, setShowCreate] = useState(false);

  const handleCreate = useCallback(async () => {
    const name = newName.trim();
    if (!name || creating) return;
    setCreating(true);
    try {
      const res = await fetch('/api/collections', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name }),
      });
      if (res.ok) {
        const data = (await res.json()) as CollectionItem;
        setData((prev) => ({ collections: [data, ...(prev?.collections ?? [])] }));
        setNewName('');
        setShowCreate(false);
        onSelect(data.id);
        toast.success(`Collection "${name}" created`);
      } else {
        toast.error('Failed to create collection');
      }
    } catch {
      toast.error('Failed to create collection');
    } finally {
      setCreating(false);
    }
  }, [newName, onSelect, creating, setData]);

  if (loading && !data) {
    return <div role="status" aria-label="Loading collections" className="h-6 w-full rounded-md skeleton" />;
  }

  return (
    <div className="space-y-1">
      {error && <LoadError message="Could not load collections." onRetry={reload} stale={!!data} />}
      {/* All documents */}
      <CollectionButton
        active={activeId === null}
        onClick={() => onSelect(null)}
        icon={<Layers className="h-3 w-3 shrink-0" />}
        label="All documents"
      />

      {collections.map((c) => (
        <CollectionButton
          key={c.id}
          active={activeId === c.id}
          onClick={() => onSelect(c.id)}
          icon={<FolderOpen className="h-3 w-3 shrink-0" />}
          label={c.name}
          title={c.description ?? undefined}
        />
      ))}

      {!error && collections.length === 0 && <p className="px-2 py-1 text-[10px] text-[var(--color-text-muted)]">No collections yet. All ready documents are available for chat.</p>}
      {/* Create */}
      {showCreate ? (
        <div className="flex gap-1 pt-0.5">
          <input
            type="text"
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') handleCreate();
              if (e.key === 'Escape') { setShowCreate(false); setNewName(''); }
            }}
            aria-label="Collection name"
            maxLength={100}
            disabled={creating}
            placeholder="Collection name"
            autoFocus
            className="min-w-0 flex-1 rounded-md border border-[var(--color-border)] bg-[var(--color-surface-2)] px-2 py-1 text-xs text-[var(--color-text)] outline-none focus:border-[var(--color-accent)] transition-colors"
          />
          <button
            onClick={handleCreate}
            disabled={creating || !newName.trim()}
            className="flex items-center justify-center rounded-md bg-[var(--color-accent)] px-2 py-1 text-xs text-white disabled:opacity-40 transition-opacity"
          >
            {creating ? <Loader2 className="h-3 w-3 animate-spin" /> : 'Add'}
          </button>
          <button
            aria-label="Cancel new collection"
            disabled={creating}
            onClick={() => { setShowCreate(false); setNewName(''); }}
            className="flex items-center justify-center rounded-md border border-[var(--color-border)] px-2 py-1 text-[var(--color-text-muted)] hover:text-[var(--color-text)] transition-colors"
          >
            <X className="h-3 w-3" />
          </button>
        </div>
      ) : (
        <button
          onClick={() => setShowCreate(true)}
          className="flex w-full items-center gap-2 rounded-md border border-dashed border-[var(--color-border)] px-3 py-1.5 text-xs text-[var(--color-text-muted)] transition-colors hover:border-[var(--color-accent)] hover:text-[var(--color-accent)]"
        >
          <Plus className="h-3 w-3 shrink-0" />
          New collection
        </button>
      )}
    </div>
  );
}

function CollectionButton({
  active,
  onClick,
  icon,
  label,
  title,
}: {
  active: boolean;
  onClick: () => void;
  icon: React.ReactNode;
  label: string;
  title?: string;
}) {
  return (
    <button
      onClick={onClick}
      aria-pressed={active}
      title={title}
      className={`flex w-full items-center gap-2 rounded-md px-3 py-1.5 text-xs transition-colors ${
        active
          ? 'bg-[var(--color-accent-dim)] text-[var(--color-accent)] font-medium'
          : 'text-[var(--color-text-muted)] hover:bg-[var(--color-surface-2)] hover:text-[var(--color-text)]'
      }`}
    >
      {icon}
      <span className="truncate">{label}</span>
    </button>
  );
}
