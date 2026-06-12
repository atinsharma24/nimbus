'use client';

import { useEffect, useState, useCallback } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { toast } from 'sonner';
import { Trash2, RefreshCw, FileText, Loader2 } from 'lucide-react';
import { AlertDialog, AlertDialogContent, AlertDialogTrigger } from './ui/alert-dialog';

interface DocumentItem {
  id: string;
  filename: string;
  status: 'pending' | 'processing' | 'indexed' | 'failed';
  mimeType: string;
  errorMessage?: string | null;
  createdAt: string;
}

const STATUS_CONFIG: Record<
  DocumentItem['status'],
  { label: string; className: string; dotClass?: string; pulse?: boolean }
> = {
  pending: {
    label: 'Pending',
    className: 'bg-[var(--color-surface-2)] text-[var(--color-text-muted)] border-[var(--color-border)]',
  },
  processing: {
    label: 'Indexing',
    className: 'bg-amber-500/10 text-amber-500 border-amber-500/30',
    dotClass: 'bg-amber-500',
    pulse: true,
  },
  indexed: {
    label: 'Ready',
    className: 'bg-emerald-500/10 text-emerald-500 border-emerald-500/30',
  },
  failed: {
    label: 'Failed',
    className: 'bg-red-500/10 text-red-500 border-red-500/30',
  },
};

function StatusBadge({ status }: { status: DocumentItem['status'] }) {
  const { label, className, dotClass, pulse } = STATUS_CONFIG[status];
  return (
    <span className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-medium ${className}`}>
      {pulse && dotClass && (
        <span className="relative flex h-1.5 w-1.5 shrink-0">
          <span className={`absolute inline-flex h-full w-full animate-ping rounded-full opacity-75 ${dotClass}`} />
          <span className={`relative inline-flex h-1.5 w-1.5 rounded-full ${dotClass}`} />
        </span>
      )}
      {label}
    </span>
  );
}

function SkeletonRow() {
  return (
    <div className="flex items-center gap-2 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-3 py-2.5">
      <div className="h-4 w-4 rounded skeleton shrink-0" />
      <div className="flex-1 space-y-1.5">
        <div className="h-3 w-3/4 rounded skeleton" />
        <div className="h-2 w-1/3 rounded skeleton" />
      </div>
      <div className="h-5 w-12 rounded-full skeleton shrink-0" />
    </div>
  );
}

interface DocumentListProps {
  refreshTrigger?: number;
}

export function DocumentList({ refreshTrigger }: DocumentListProps) {
  const [documents, setDocuments] = useState<DocumentItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [retryingId, setRetryingId] = useState<string | null>(null);

  const fetchDocuments = useCallback(async () => {
    try {
      const res = await fetch('/api/documents');
      if (!res.ok) return;
      const data = (await res.json()) as { documents: DocumentItem[] };
      setDocuments((prev) => {
        data.documents.forEach((doc) => {
          const existing = prev.find((d) => d.id === doc.id);
          if (existing?.status === 'processing' && doc.status === 'indexed') {
            toast.success(`${doc.filename} is ready to query`);
          } else if (existing?.status === 'processing' && doc.status === 'failed') {
            toast.error(`Indexing failed`, { description: doc.errorMessage ?? doc.filename });
          }
        });
        return data.documents;
      });
    } catch {
      // silent
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchDocuments();
  }, [fetchDocuments, refreshTrigger]);

  useEffect(() => {
    const hasActive = documents.some((d) => d.status === 'pending' || d.status === 'processing');
    if (!hasActive) return;
    const interval = setInterval(fetchDocuments, 3000);
    return () => clearInterval(interval);
  }, [documents, fetchDocuments]);

  const handleDelete = useCallback(async (doc: DocumentItem) => {
    setDeletingId(doc.id);
    setDocuments((prev) => prev.filter((d) => d.id !== doc.id));
    try {
      const res = await fetch(`/api/documents/${doc.id}`, { method: 'DELETE' });
      if (res.ok || res.status === 204) {
        toast.success('Deleted', { description: `${doc.filename} removed` });
      } else {
        setDocuments((prev) => [doc, ...prev]);
        toast.error('Delete failed', { description: `Could not delete ${doc.filename}` });
      }
    } catch {
      setDocuments((prev) => [doc, ...prev]);
      toast.error('Delete failed');
    } finally {
      setDeletingId(null);
    }
  }, []);

  const handleReindex = useCallback(async (doc: DocumentItem) => {
    setRetryingId(doc.id);
    const toastId = `reindex-${doc.id}`;
    toast.loading(`Re-indexing ${doc.filename}…`, { id: toastId });
    try {
      const res = await fetch(`/api/documents/${doc.id}/reindex`, { method: 'POST' });
      if (res.ok) {
        setDocuments((prev) => prev.map((d) => d.id === doc.id ? { ...d, status: 'pending' } : d));
        toast.success('Re-index started', { id: toastId, description: doc.filename });
      } else {
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        toast.error('Re-index failed', { id: toastId, description: data.error ?? doc.filename });
      }
    } catch {
      toast.error('Re-index failed', { id: toastId });
    } finally {
      setRetryingId(null);
    }
  }, []);

  if (loading) {
    return (
      <div className="space-y-2">
        <SkeletonRow />
        <SkeletonRow />
      </div>
    );
  }

  if (documents.length === 0) {
    return (
      <div className="flex flex-col items-center gap-1.5 py-6 text-center">
        <FileText className="h-6 w-6 text-[var(--color-border)]" />
        <p className="text-xs text-[var(--color-text-muted)]">No documents yet</p>
        <p className="text-[10px] text-[var(--color-text-muted)]">Upload one above to get started</p>
      </div>
    );
  }

  return (
    <ul className="space-y-1.5">
      <AnimatePresence initial={false}>
        {documents.map((doc) => (
          <motion.li
            key={doc.id}
            layout
            initial={{ opacity: 0, y: -6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, x: -20, transition: { duration: 0.18 } }}
            transition={{ duration: 0.22 }}
            className="group rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-3 py-2.5 transition-colors hover:border-[var(--color-accent-dim)]"
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex min-w-0 flex-1 items-center gap-2">
                <FileText className="h-3.5 w-3.5 shrink-0 text-[var(--color-text-muted)]" />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-xs font-medium text-[var(--color-text)]" title={doc.filename}>
                    {doc.filename}
                  </p>
                  {doc.status === 'failed' && doc.errorMessage && (
                    <p className="truncate text-[10px] text-[var(--color-error)]" title={doc.errorMessage}>
                      {doc.errorMessage}
                    </p>
                  )}
                </div>
              </div>

              <div className="flex shrink-0 items-center gap-1">
                <StatusBadge status={doc.status} />

                {doc.status !== 'processing' && (
                  <button
                    onClick={() => handleReindex(doc)}
                    disabled={retryingId === doc.id}
                    title="Re-index document"
                    className="rounded-md p-1 text-[var(--color-text-muted)] opacity-0 transition-all group-hover:opacity-100 hover:bg-[var(--color-surface-2)] hover:text-[var(--color-text)] disabled:cursor-not-allowed disabled:opacity-30"
                  >
                    {retryingId === doc.id ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <RefreshCw className="h-3.5 w-3.5" />
                    )}
                  </button>
                )}

                {/* Delete with AlertDialog confirmation */}
                <AlertDialog>
                  <AlertDialogTrigger asChild>
                    <button
                      disabled={deletingId === doc.id || doc.status === 'processing'}
                      title={doc.status === 'processing' ? 'Cannot delete while indexing' : 'Delete document'}
                      className="rounded-md p-1 text-[var(--color-text-muted)] opacity-0 transition-all group-hover:opacity-100 hover:bg-red-500/10 hover:text-[var(--color-error)] disabled:cursor-not-allowed disabled:opacity-30"
                    >
                      {deletingId === doc.id ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Trash2 className="h-3.5 w-3.5" />
                      )}
                    </button>
                  </AlertDialogTrigger>
                  <AlertDialogContent
                    title="Delete document?"
                    description={`"${doc.filename}" will be permanently removed along with all its indexed chunks. This cannot be undone.`}
                    confirmLabel="Delete"
                    confirmVariant="destructive"
                    onConfirm={() => handleDelete(doc)}
                  />
                </AlertDialog>
              </div>
            </div>
          </motion.li>
        ))}
      </AnimatePresence>
    </ul>
  );
}
