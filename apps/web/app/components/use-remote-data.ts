'use client';

import { useCallback, useEffect, useState } from 'react';

import { fetchJson } from './frontend-request';

export function useRemoteData<T>(url: string, validate: (value: T) => boolean, refreshTrigger?: number) {
  const [data, setData] = useState<T | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  const reload = useCallback(() => setRevision((n) => n + 1), []);
  useEffect(() => {
    const controller = new AbortController();
    queueMicrotask(() => {
      if (!controller.signal.aborted) { setLoading(true); setError(null); }
    });
    fetchJson<T>(url, controller.signal).then((value) => {
      if (!validate(value)) throw new Error('Unexpected server response. Please try again.');
      if (!controller.signal.aborted) setData(value);
    }).catch((err: unknown) => {
      if (!controller.signal.aborted) setError(err instanceof Error ? err.message : 'Unable to load data.');
    }).finally(() => {
      if (!controller.signal.aborted) setLoading(false);
    });
    return () => controller.abort();
  }, [url, validate, refreshTrigger, revision]);
  return { data, setData, loading, error, reload };
}
