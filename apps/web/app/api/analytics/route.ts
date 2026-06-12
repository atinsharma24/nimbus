/**
 * @module api/analytics
 * @description Aggregate RAG quality and usage metrics for the analytics dashboard.
 *
 * GET /api/analytics
 *
 * Returns latency percentiles, LLM-judge quality averages, query volume, and
 * top documents — all sourced from the query_logs table.
 */

import { NextResponse } from 'next/server';
export const dynamic = 'force-dynamic';

import { getQueryStats } from '@nimbus/db';

export async function GET(): Promise<NextResponse> {
  const result = await getQueryStats();
  if (!result.ok) return NextResponse.json({ error: 'Failed to fetch analytics' }, { status: 500 });

  const s = result.value;
  return NextResponse.json({
    totalQueries: s.totalQueries,
    p50LatencyMs: s.p50LatencyMs,
    p95LatencyMs: s.p95LatencyMs,
    avgFaithfulness: s.avgFaithfulness !== null ? Math.round(s.avgFaithfulness * 100) / 100 : null,
    avgRelevance: s.avgRelevance !== null ? Math.round(s.avgRelevance * 100) / 100 : null,
    dailyCounts: s.dailyCounts,
    topCitedDocuments: s.topCitedDocuments,
    recentQueries: s.recentQueries.map((q) => ({
      id: q.id,
      query: q.query.slice(0, 120),
      latencyMs: q.latencyMs,
      faithfulness: q.faithfulness !== null ? Math.round(q.faithfulness * 100) / 100 : null,
      relevance: q.relevance !== null ? Math.round(q.relevance * 100) / 100 : null,
      createdAt: q.createdAt.toISOString(),
    })),
  });
}
