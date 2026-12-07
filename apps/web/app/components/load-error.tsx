export function LoadError({ message, onRetry, stale = false }: { message: string; onRetry: () => void; stale?: boolean }) {
  return (
    <div role="alert" className="rounded-lg border border-[var(--color-error)] bg-[var(--color-surface)] p-3 text-xs text-[var(--color-text)]">
      <p>{message}</p>
      {stale && <p className="mt-1 text-[var(--color-text-muted)]">Showing previously loaded data.</p>}
      <button onClick={onRetry} className="mt-2 font-medium text-[var(--color-accent)] underline">Try again</button>
    </div>
  );
}
