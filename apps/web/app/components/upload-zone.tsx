'use client';

import { useState, useRef, useCallback } from 'react';
import { toast } from 'sonner';
import { Upload, CheckCircle2, XCircle, FileUp, RotateCcw } from 'lucide-react';

type UploadState = 'idle' | 'uploading' | 'success' | 'error';

interface UploadZoneProps {
  onUploadComplete?: () => void;
}

const SUPPORTED_TYPES = ['text/markdown', 'text/plain', 'application/pdf'];
const SUPPORTED_EXTS = '.md,.txt,.pdf';

export function UploadZone({ onUploadComplete }: UploadZoneProps) {
  const [state, setState] = useState<UploadState>('idle');
  const [isDragging, setIsDragging] = useState(false);
  const [filename, setFilename] = useState('');
  const [progress, setProgress] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const progressRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const startProgressAnimation = () => {
    setProgress(0);
    progressRef.current = setInterval(() => {
      setProgress((p) => {
        if (p >= 85) {
          if (progressRef.current) clearInterval(progressRef.current);
          return 85;
        }
        return p + Math.random() * 12;
      });
    }, 200);
  };

  const finishProgress = () => {
    if (progressRef.current) clearInterval(progressRef.current);
    setProgress(100);
  };

  const uploadFile = useCallback(
    async (file: File) => {
      if (!SUPPORTED_TYPES.includes(file.type)) {
        toast.error('Unsupported file type', {
          description: `Use PDF, Markdown, or TXT. Got: ${file.type || 'unknown'}`,
        });
        setState('error');
        return;
      }
      if (file.size > 10 * 1024 * 1024) {
        toast.error('File too large', { description: 'Maximum file size is 10 MB' });
        setState('error');
        return;
      }

      setFilename(file.name);
      setState('uploading');
      startProgressAnimation();

      const toastId = `upload-${file.name}`;
      toast.loading(`Uploading ${file.name}…`, { id: toastId });

      const form = new FormData();
      form.append('file', file);

      try {
        const res = await fetch('/api/documents', { method: 'POST', body: form });
        if (!res.ok) {
          const data = (await res.json()) as { error?: string };
          throw new Error(data.error ?? `HTTP ${res.status}`);
        }
        finishProgress();
        setState('success');
        toast.success(`${file.name} uploaded`, {
          id: toastId,
          description: 'Indexing started — ready to query soon',
        });
        onUploadComplete?.();
      } catch (err) {
        if (progressRef.current) clearInterval(progressRef.current);
        setProgress(0);
        setState('error');
        const msg = err instanceof Error ? err.message : 'Upload failed';
        toast.error('Upload failed', { id: toastId, description: msg });
      }
    },
    [onUploadComplete],
  );

  const handleDrop = useCallback(
    (e: React.DragEvent) => {
      e.preventDefault();
      setIsDragging(false);
      const file = e.dataTransfer.files[0];
      if (file) uploadFile(file);
    },
    [uploadFile],
  );

  const handleChange = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      if (file) uploadFile(file);
      e.target.value = '';
    },
    [uploadFile],
  );

  const reset = () => {
    setState('idle');
    setFilename('');
    setProgress(0);
  };

  const borderClass =
    isDragging
      ? 'border-[var(--color-accent)] bg-[var(--color-accent-dim)] scale-[1.01]'
      : state === 'error'
        ? 'border-[var(--color-error)] bg-red-500/5'
        : state === 'success'
          ? 'border-[var(--color-success)] bg-emerald-500/5'
          : 'border-[var(--color-border)] bg-[var(--color-surface-2)] hover:border-[var(--color-accent)] hover:bg-[var(--color-accent-dim)]';

  return (
    <div
      role="button"
      tabIndex={0}
      aria-label="Upload a document"
      className={`relative rounded-xl border-2 border-dashed p-5 text-center transition-all duration-200 cursor-pointer select-none ${borderClass}`}
      onClick={() => state === 'idle' && inputRef.current?.click()}
      onKeyDown={(e) => e.key === 'Enter' && state === 'idle' && inputRef.current?.click()}
      onDragOver={(e) => { e.preventDefault(); setIsDragging(true); }}
      onDragLeave={() => setIsDragging(false)}
      onDrop={handleDrop}
    >
      <input ref={inputRef} type="file" accept={SUPPORTED_EXTS} className="sr-only" onChange={handleChange} />

      {state === 'idle' && (
        <>
          <div className="mb-2.5 flex justify-center">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-[var(--color-surface)] border border-[var(--color-border)]">
              <Upload className="h-4.5 w-4.5 text-[var(--color-text-muted)]" />
            </div>
          </div>
          <p className="text-xs font-medium text-[var(--color-text)]">Drop a file or click to upload</p>
          <p className="mt-1 text-[10px] text-[var(--color-text-muted)]">PDF · Markdown · TXT — max 10 MB</p>
        </>
      )}

      {state === 'uploading' && (
        <>
          <div className="mb-2 flex justify-center">
            <FileUp className="h-5 w-5 animate-bounce text-[var(--color-accent)]" />
          </div>
          <p className="text-xs font-medium text-[var(--color-text)] truncate max-w-full">{filename}</p>
          <div className="mt-3 h-1 w-full overflow-hidden rounded-full bg-[var(--color-border)]">
            <div
              className="h-full rounded-full bg-[var(--color-accent)] transition-all duration-300"
              style={{ width: `${Math.min(progress, 100)}%` }}
            />
          </div>
          <p className="mt-1.5 text-[10px] text-[var(--color-text-muted)]">Uploading…</p>
        </>
      )}

      {state === 'success' && (
        <>
          <div className="mb-1.5 flex justify-center">
            <CheckCircle2 className="h-6 w-6 text-[var(--color-success)]" />
          </div>
          <p className="text-xs font-medium text-[var(--color-success)] truncate">{filename}</p>
          <p className="mt-0.5 text-[10px] text-[var(--color-text-muted)]">Indexing in progress…</p>
          <button
            onClick={(e) => { e.stopPropagation(); reset(); }}
            className="mt-2.5 inline-flex items-center gap-1 text-[10px] text-[var(--color-text-muted)] underline hover:text-[var(--color-text)] transition-colors"
          >
            <RotateCcw className="h-2.5 w-2.5" />
            Upload another
          </button>
        </>
      )}

      {state === 'error' && (
        <>
          <div className="mb-1.5 flex justify-center">
            <XCircle className="h-6 w-6 text-[var(--color-error)]" />
          </div>
          <p className="text-xs font-medium text-[var(--color-error)]">Upload failed</p>
          <button
            onClick={(e) => { e.stopPropagation(); reset(); }}
            className="mt-2.5 inline-flex items-center gap-1 text-[10px] text-[var(--color-text-muted)] underline hover:text-[var(--color-text)] transition-colors"
          >
            <RotateCcw className="h-2.5 w-2.5" />
            Try again
          </button>
        </>
      )}
    </div>
  );
}
