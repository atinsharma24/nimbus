import { NextResponse } from 'next/server';
import { configurationIssues } from '@nimbus/config';
import { checkDatabaseReadiness } from '@nimbus/db';
export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET() {
  const issues = configurationIssues();
  const database = issues.length ? 'not_checked' : await checkDatabaseReadiness();
  const ready = issues.length === 0 && database === 'ready';
  return NextResponse.json({
    status: ready ? 'ready' : 'not_ready', issues, database,
    provider: 'not_probed',
    action: ready ? 'Run an authorized synthetic upload and question to verify provider access.' :
      'Check server environment, database connectivity, pgvector and disposable schema setup.',
  }, { status: ready ? 200 : 503, headers: { 'Cache-Control': 'no-store' } });
}
