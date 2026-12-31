'use client';

import { useEffect, useState, useCallback } from 'react';
import { Command } from 'cmdk';
import * as DialogPrimitive from '@radix-ui/react-dialog';
import {
  MessageSquarePlus,
  BarChart2,
  MessageSquare,
  FileText,
  Upload,
  FolderPlus,
  Sparkles,
  GitBranch,
  Layers,
  Search,
  Loader2,
} from 'lucide-react';

interface Document {
  id: string;
  filename: string;
  status: 'pending' | 'processing' | 'indexed' | 'failed';
}

interface CommandPaletteProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onNewChat: () => void;
  onSwitchTab: (tab: 'chat' | 'analytics') => void;
  onUpload: () => void;
}

export function CommandPalette({
  open,
  onOpenChange,
  onNewChat,
  onSwitchTab,
  onUpload,
}: CommandPaletteProps) {
  const [documents, setDocuments] = useState<Document[] | null>(null);
  const loadingDocs = documents === null;
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    fetch('/api/documents', { signal: controller.signal, cache: 'no-store' })
      .then(async response => {
        if (!response.ok) throw new Error('Documents unavailable');
        const data = await response.json() as { documents?: Document[] };
        if (!Array.isArray(data.documents)) throw new Error('Invalid response');
        return data.documents;
      })
      .then(value => { if (!controller.signal.aborted) setDocuments(value); })
      .catch(() => { if (!controller.signal.aborted) setDocuments([]); });
    return () => controller.abort();
  }, [open]);

  const run = useCallback((fn: () => void) => {
    fn();
    onOpenChange(false);
  }, [onOpenChange]);

  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm animate-in fade-in-0" />
        <DialogPrimitive.Content
          className="fixed left-1/2 top-[20%] z-50 w-full max-w-lg -translate-x-1/2 animate-in fade-in-0 zoom-in-95"
          aria-describedby={undefined}
        >
          <DialogPrimitive.Title className="sr-only">Command Palette</DialogPrimitive.Title>
          <Command
            className="overflow-hidden rounded-2xl border border-[var(--color-border)] bg-[var(--color-surface)] shadow-2xl"
            loop
          >
            {/* Search input */}
            <div className="flex items-center gap-2.5 border-b border-[var(--color-border)] px-4 py-3">
              <Search className="h-4 w-4 shrink-0 text-[var(--color-text-muted)]" />
              <Command.Input
                placeholder="Search commands and documents…"
                className="flex-1 bg-transparent text-sm text-[var(--color-text)] placeholder-[var(--color-text-muted)] outline-none"
              />
              <kbd className="shrink-0 rounded border border-[var(--color-border)] bg-[var(--color-surface-2)] px-1.5 py-0.5 text-[10px] text-[var(--color-text-muted)] font-mono">
                ESC
              </kbd>
            </div>

            <Command.List className="max-h-[360px] overflow-y-auto p-2">
              <Command.Empty className="py-8 text-center text-sm text-[var(--color-text-muted)]">
                No results found.
              </Command.Empty>

              {/* Navigation */}
              <CommandGroup heading="Navigation">
                <CommandItem
                  icon={<MessageSquare className="h-3.5 w-3.5" />}
                  label="Chat"
                  description="Switch to the chat panel"
                  onSelect={() => run(() => onSwitchTab('chat'))}
                />
                <CommandItem
                  icon={<BarChart2 className="h-3.5 w-3.5" />}
                  label="Analytics"
                  description="View query quality metrics and volume"
                  onSelect={() => run(() => onSwitchTab('analytics'))}
                />
              </CommandGroup>

              {/* Actions */}
              <CommandGroup heading="Actions">
                <CommandItem
                  icon={<MessageSquarePlus className="h-3.5 w-3.5" />}
                  label="New conversation"
                  description="Start a fresh chat session"
                  shortcut="N"
                  onSelect={() => run(onNewChat)}
                />
                <CommandItem
                  icon={<Upload className="h-3.5 w-3.5" />}
                  label="Upload document"
                  description="Open the upload zone"
                  onSelect={() => run(onUpload)}
                />
                <CommandItem
                  icon={<FolderPlus className="h-3.5 w-3.5" />}
                  label="New collection"
                  description="Create a document collection"
                  onSelect={() => run(() => {/* TODO: open collection create */ })}
                />
              </CommandGroup>

              {/* Retrieval modes */}
              <CommandGroup heading="Retrieval Modes">
                <CommandItem
                  icon={<Sparkles className="h-3.5 w-3.5" />}
                  label="HyDE — Hypothetical Document Embeddings"
                  description="Better recall for abstract and indirect questions"
                  onSelect={() => onOpenChange(false)}
                />
                <CommandItem
                  icon={<GitBranch className="h-3.5 w-3.5" />}
                  label="Decompose — Query fan-out"
                  description="Splits multi-hop questions into parallel sub-queries"
                  onSelect={() => onOpenChange(false)}
                />
                <CommandItem
                  icon={<Layers className="h-3.5 w-3.5" />}
                  label="Parent chunks — Small-to-big retrieval"
                  description="Expands matched child chunks to larger context windows"
                  onSelect={() => onOpenChange(false)}
                />
              </CommandGroup>

              {/* Documents */}
              {(documents ?? []).length > 0 && (
                <CommandGroup heading="Documents">
                  {loadingDocs ? (
                    <div className="flex items-center gap-2 px-3 py-2 text-xs text-[var(--color-text-muted)]">
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      Loading documents…
                    </div>
                  ) : (
                    (documents ?? []).map((doc) => (
                      <CommandItem
                        key={doc.id}
                        icon={<FileText className="h-3.5 w-3.5" />}
                        label={doc.filename}
                        description={doc.status === 'indexed' ? 'Ready to query' : doc.status}
                        onSelect={() => onOpenChange(false)}
                        badge={
                          doc.status === 'indexed' ? (
                            <span className="rounded-full bg-emerald-500/10 px-1.5 py-0.5 text-[9px] font-medium text-emerald-500">
                              Ready
                            </span>
                          ) : doc.status === 'processing' ? (
                            <span className="rounded-full bg-amber-500/10 px-1.5 py-0.5 text-[9px] font-medium text-amber-500">
                              Indexing
                            </span>
                          ) : null
                        }
                      />
                    ))
                  )}
                </CommandGroup>
              )}
            </Command.List>

            {/* Footer */}
            <div className="flex items-center justify-between border-t border-[var(--color-border)] px-4 py-2">
              <div className="flex items-center gap-3 text-[10px] text-[var(--color-text-muted)]">
                <span><kbd className="font-mono">↑↓</kbd> navigate</span>
                <span><kbd className="font-mono">↵</kbd> select</span>
                <span><kbd className="font-mono">ESC</kbd> close</span>
              </div>
              <span className="text-[10px] text-[var(--color-text-muted)]">Nimbus</span>
            </div>
          </Command>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}

function CommandGroup({ heading, children }: { heading: string; children: React.ReactNode }) {
  return (
    <Command.Group
      heading={heading}
      className="[&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:py-1.5 [&_[cmdk-group-heading]]:text-[10px] [&_[cmdk-group-heading]]:font-semibold [&_[cmdk-group-heading]]:uppercase [&_[cmdk-group-heading]]:tracking-widest [&_[cmdk-group-heading]]:text-[var(--color-text-muted)]"
    >
      {children}
    </Command.Group>
  );
}

function CommandItem({
  icon,
  label,
  description,
  shortcut,
  badge,
  onSelect,
}: {
  icon: React.ReactNode;
  label: string;
  description?: string;
  shortcut?: string;
  badge?: React.ReactNode;
  onSelect: () => void;
}) {
  return (
    <Command.Item
      onSelect={onSelect}
      className="flex cursor-pointer items-center gap-3 rounded-lg px-3 py-2.5 text-sm outline-none transition-colors aria-selected:bg-[var(--color-surface-2)] aria-selected:text-[var(--color-text)] data-[selected=true]:bg-[var(--color-accent-dim)]"
    >
      <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md border border-[var(--color-border)] bg-[var(--color-surface-2)] text-[var(--color-text-muted)]">
        {icon}
      </span>
      <div className="flex flex-1 flex-col min-w-0">
        <span className="truncate text-xs font-medium text-[var(--color-text)]">{label}</span>
        {description && (
          <span className="truncate text-[10px] text-[var(--color-text-muted)]">{description}</span>
        )}
      </div>
      {badge && <span className="shrink-0">{badge}</span>}
      {shortcut && (
        <kbd className="shrink-0 rounded border border-[var(--color-border)] bg-[var(--color-surface-2)] px-1.5 py-0.5 text-[9px] font-mono text-[var(--color-text-muted)]">
          {shortcut}
        </kbd>
      )}
    </Command.Item>
  );
}
