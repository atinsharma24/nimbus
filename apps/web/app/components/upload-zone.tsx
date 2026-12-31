'use client';

import { useState, useRef, useEffect } from 'react';
import { Upload, Loader2, CheckCircle2 } from 'lucide-react';
import { uploadMime } from './chat-stream';

interface UploadZoneProps {
  onUploadComplete?: () => void;
  inputRef?: React.RefObject<HTMLInputElement | null>;
}

export function UploadZone({ onUploadComplete, inputRef: externalRef }: UploadZoneProps) {
  const localRef = useRef<HTMLInputElement>(null);
  const inputRef = externalRef ?? localRef;
  const busyRef = useRef(false);
  const controllerRef = useRef<AbortController | null>(null);
  const [state, setState] = useState<'idle' | 'uploading' | 'success' | 'error'>('idle');
  const [filename, setFilename] = useState('');
  const [error, setError] = useState('');
  const [dragging, setDragging] = useState(false);
  useEffect(() => () => controllerRef.current?.abort(), []);

  const upload = async (files: FileList | null) => {
    if (busyRef.current || !files?.length) return;
    setError('');
    setFilename(files[0].name);
    try {
      if (files.length !== 1) throw new Error('Upload one document at a time.');
      const file = files[0];
      const mime = uploadMime(file);
      busyRef.current = true;
      setState('uploading');
      const controller = new AbortController();
      controllerRef.current = controller;
      const form = new FormData();
      // Browsers sometimes report Markdown as an empty or generic MIME type.
      form.append('file', new File([file], file.name, { type: mime }));
      const res = await fetch('/api/documents', { method: 'POST', body: form, signal: controller.signal });
      if (!res.ok) {
        const body = await res.json().catch(() => null);
        throw new Error(typeof body?.error === 'string' ? body.error : `Upload failed (${res.status}). Try again.`);
      }
      if (!controller.signal.aborted) {
        setState('success');
        onUploadComplete?.();
      }
    } catch (err) {
      if (!controllerRef.current?.signal.aborted) {
        setError(err instanceof Error ? err.message : 'Upload failed. Try again.');
        setState('error');
      }
    } finally {
      busyRef.current = false;
    }
  };

  return (
    <div
      onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
      onDragLeave={() => setDragging(false)}
      onDrop={(e) => { e.preventDefault(); setDragging(false); void upload(e.dataTransfer.files); }}
      className={`rounded-xl border-2 border-dashed p-4 text-center ${dragging ? 'border-[var(--color-accent)] bg-[var(--color-accent-dim)]' : 'border-[var(--color-border)] bg-[var(--color-surface-2)]'}`}
      aria-busy={state === 'uploading'}
    >
      <input ref={inputRef} type="file" aria-label="Choose a document" accept=".md,.txt,.pdf" className="sr-only" disabled={state === 'uploading'} onChange={(e) => { void upload(e.target.files); e.target.value = ''; }} />
      <div role="status" className="text-xs text-[var(--color-text)]">
        {state === 'uploading' ? <Loader2 className="mx-auto mb-2 h-5 w-5 animate-spin text-[var(--color-accent)]" /> : state === 'success' ? <CheckCircle2 className="mx-auto mb-2 h-5 w-5 text-[var(--color-success)]" /> : <Upload className="mx-auto mb-2 h-5 w-5 text-[var(--color-accent)]" />}
        {filename && <p className="mb-1 break-words font-medium">{filename}</p>}
        <p>{state === 'uploading' ? 'Uploading and indexing… Keep this page open.' : state === 'success' ? 'Document indexed. Ready for questions.' : 'Drop a file or choose a document'}</p>
      </div>
      {error && <p role="alert" className="mt-2 text-xs text-[var(--color-error)]">{error}</p>}
      <button disabled={state === 'uploading'} onClick={() => inputRef.current?.click()} className="mt-3 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-3 py-2 text-xs font-medium text-[var(--color-accent)] disabled:opacity-50">
        {state === 'success' ? 'Upload another' : state === 'error' ? 'Choose another or retry' : 'Choose file'}
      </button>
      <p className="mt-2 text-[10px] text-[var(--color-text-muted)]">PDF · Markdown · TXT — max 4 MiB and 8,192 extracted tokenizer tokens</p>
    </div>
  );
}
