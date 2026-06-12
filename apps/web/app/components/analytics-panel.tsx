'use client';

import { useEffect, useState, useCallback } from 'react';

interface AnalyticsData {
  totalQueries: number;
  p50LatencyMs: number | null;
  p95LatencyMs: number | null;
  avgFaithfulness: number | null;
  avgRelevance: number | null;
  dailyCounts: Array<{ date: string; count: number }>;
  topCitedDocuments: Array<{ documentId: string; filename: string; citationCount: number }>;
  recentQueries: Array<{
    id: string;
    query: string;
    latencyMs: number | null;
    faithfulness: number | null;
    relevance: number | null;
    createdAt: string;
  }>;
}

function MetricCard({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="rounded-lg border border-[var(--color-border)] bg-[var(--color-surface-2)] px-4 py-3">
      <p className="text-xs text-[var(--color-text-muted)]">{label}</p>
      <p className="mt-1 text-xl font-semibold text-[var(--color-text)]">{value}</p>
      {sub && <p className="mt-0.5 text-xs text-[var(--color-text-muted)]">{sub}</p>}
    </div>
  );
}

function ScoreBar({ score, label }: { score: number; label: string }) {
  const pct = Math.round(score * 100);
  const color = pct >= 70 ? 'var(--color-success)' : pct >= 40 ? '#eab308' : 'var(--color-error)';
  return (
    <div className="flex items-center gap-2">
      <span className="w-24 shrink-0 text-xs text-[var(--color-text-muted)]">{label}</span>
      <div className="h-1.5 flex-1 rounded-full bg-[var(--color-surface)]">
        <div
          className="h-1.5 rounded-full transition-all"
          style={{ width: `${pct}%`, backgroundColor: color }}
        />
      </div>
      <span className="w-8 text-right text-xs font-medium" style={{ color }}>
        {pct}%
      </span>
    </div>
  );
}

function DailyBarChart({ data }: { data: Array<{ date: string; count: number }> }) {
  // Pad to 7 days if fewer results
  const today = new Date();
  const days = Array.from({ length: 7 }, (_, i) => {
    const d = new Date(today);
    d.setDate(d.getDate() - (6 - i));
    const key = d.toISOString().slice(0, 10);
    const match = data.find((r) => r.date === key);
    return { date: key, count: match?.count ?? 0, label: d.toLocaleDateString('en', { weekday: 'short' }) };
  });

  const max = Math.max(...days.map((d) => d.count), 1);

  return (
    <div className="flex h-20 items-end gap-1.5">
      {days.map((day) => {
        const heightPct = (day.count / max) * 100;
        return (
          <div key={day.date} className="flex flex-1 flex-col items-center gap-1">
            <div
              className="w-full rounded-t-sm"
              style={{
                height: `${Math.max(heightPct, 4)}%`,
                backgroundColor: 'var(--color-accent)',
                opacity: 0.7,
                minHeight: day.count > 0 ? '4px' : '2px',
              }}
              title={`${day.count} queries`}
            />
            <span className="text-[9px] text-[var(--color-text-muted)]">{day.label}</span>
          </div>
        );
      })}
    </div>
  );
}

export function AnalyticsPanel() {
  const [data, setData] = useState<AnalyticsData | null>(null);
  const [loading, setLoading] = useState(true);

  const fetchAnalytics = useCallback(async () => {
    try {
      const res = await fetch('/api/analytics');
      if (!res.ok) return;
      const json = (await res.json()) as AnalyticsData;
      setData(json);
    } catch {
      // silent
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchAnalytics();
  }, [fetchAnalytics]);

  if (loading) {
    return (
      <div className="flex items-center justify-center h-full text-[var(--color-text-muted)] text-sm">
        Loading analytics…
      </div>
    );
  }

  if (!data) {
    return (
      <div className="flex items-center justify-center h-full text-[var(--color-text-muted)] text-sm">
        Failed to load analytics.
      </div>
    );
  }

  const hasFaithfulness = data.avgFaithfulness !== null && data.avgFaithfulness >= 0;
  const hasRelevance = data.avgRelevance !== null && data.avgRelevance >= 0;

  return (
    <div className="flex-1 overflow-y-auto p-5 space-y-6">
      {/* Summary cards */}
      <div>
        <h2 className="mb-3 text-xs font-semibold uppercase tracking-wider text-[var(--color-text-muted)]">
          Overview
        </h2>
        <div className="grid grid-cols-3 gap-3">
          <MetricCard label="Total queries" value={String(data.totalQueries)} />
          <MetricCard
            label="p50 latency"
            value={data.p50LatencyMs !== null ? `${data.p50LatencyMs}ms` : '—'}
            sub={data.p95LatencyMs !== null ? `p95: ${data.p95LatencyMs}ms` : undefined}
          />
          <MetricCard
            label="Avg quality"
            value={hasFaithfulness ? `${Math.round((data.avgFaithfulness! + (data.avgRelevance ?? 0)) / 2 * 100)}%` : '—'}
            sub="faithfulness + relevance"
          />
        </div>
      </div>

      {/* Quality scores */}
      {(hasFaithfulness || hasRelevance) && (
        <div>
          <h2 className="mb-3 text-xs font-semibold uppercase tracking-wider text-[var(--color-text-muted)]">
            LLM-as-Judge Quality
          </h2>
          <div className="rounded-lg border border-[var(--color-border)] bg-[var(--color-surface-2)] px-4 py-3 space-y-3">
            {hasFaithfulness && (
              <>
                <ScoreBar score={data.avgFaithfulness!} label="Faithfulness" />
                <p className="text-xs text-[var(--color-text-muted)]">
                  Are all claims grounded in the retrieved context?
                </p>
              </>
            )}
            {hasRelevance && (
              <>
                <ScoreBar score={data.avgRelevance!} label="Relevance" />
                <p className="text-xs text-[var(--color-text-muted)]">
                  Does the answer address the question?
                </p>
              </>
            )}
          </div>
        </div>
      )}

      {/* Daily query volume */}
      <div>
        <h2 className="mb-3 text-xs font-semibold uppercase tracking-wider text-[var(--color-text-muted)]">
          Query Volume — Last 7 Days
        </h2>
        <div className="rounded-lg border border-[var(--color-border)] bg-[var(--color-surface-2)] px-4 py-3">
          <DailyBarChart data={data.dailyCounts} />
        </div>
      </div>

      {/* Top documents */}
      {data.topCitedDocuments.length > 0 && (
        <div>
          <h2 className="mb-3 text-xs font-semibold uppercase tracking-wider text-[var(--color-text-muted)]">
            Most Indexed Documents
          </h2>
          <div className="rounded-lg border border-[var(--color-border)] bg-[var(--color-surface-2)] divide-y divide-[var(--color-border)]">
            {data.topCitedDocuments.map((doc) => (
              <div key={doc.documentId} className="flex items-center justify-between px-4 py-2.5">
                <span className="truncate text-sm text-[var(--color-text)]">{doc.filename}</span>
                <span className="ml-3 shrink-0 text-xs text-[var(--color-text-muted)]">
                  {doc.citationCount} chunks
                </span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Recent queries */}
      {data.recentQueries.length > 0 && (
        <div>
          <h2 className="mb-3 text-xs font-semibold uppercase tracking-wider text-[var(--color-text-muted)]">
            Recent Queries
          </h2>
          <div className="rounded-lg border border-[var(--color-border)] bg-[var(--color-surface-2)] divide-y divide-[var(--color-border)]">
            {data.recentQueries.map((q) => (
              <div key={q.id} className="px-4 py-2.5">
                <p className="text-sm text-[var(--color-text)] truncate">{q.query}</p>
                <div className="mt-1 flex items-center gap-3 text-xs text-[var(--color-text-muted)]">
                  {q.latencyMs !== null && <span>{q.latencyMs}ms</span>}
                  {q.faithfulness !== null && q.faithfulness >= 0 && (
                    <span>F:{Math.round(q.faithfulness * 100)}%</span>
                  )}
                  {q.relevance !== null && q.relevance >= 0 && (
                    <span>R:{Math.round(q.relevance * 100)}%</span>
                  )}
                  <span className="ml-auto">{new Date(q.createdAt).toLocaleTimeString()}</span>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {data.totalQueries === 0 && (
        <div className="flex flex-col items-center justify-center py-12 text-center">
          <p className="text-2xl mb-2">📊</p>
          <p className="text-sm font-medium text-[var(--color-text)]">No queries yet</p>
          <p className="mt-1 text-xs text-[var(--color-text-muted)]">
            Chat with your documents to see quality metrics here
          </p>
        </div>
      )}
    </div>
  );
}
