import { NextResponse } from 'next/server';

/** Allowlisted guidance only; never serialize causes, provider bodies, SQL or content. */
export function runtimeError(code: string, status = 503): NextResponse {
  if (code === 'INGESTION_TOO_LARGE') return NextResponse.json({
    error: 'Document exceeds the 8,192-token extracted-text limit. Split it into smaller documents and upload again.',
    code: 'DOCUMENT_TOO_LARGE',
  }, { status: 413, headers: { 'Cache-Control': 'no-store' } });
  if (code === 'INGESTION_TIMEOUT') return NextResponse.json({
    error: 'Indexing exceeded its time limit. Try a smaller readable TXT or Markdown document, check provider connectivity and retry.',
    code: 'PROCESSING_TIMEOUT',
  }, { status: 504, headers: { 'Cache-Control': 'no-store' } });
  const error = code.startsWith('DB_')
    ? 'Database operation failed. Check /api/health/readiness and the disposable database schema.'
    : code.startsWith('PARSER_') || code.startsWith('CHUNKER_') || code === 'UNSUPPORTED_MIME_TYPE'
      ? 'Document could not be parsed. Try a small UTF-8 TXT or Markdown file with readable text.'
      : 'Provider or indexing operation failed. Check server credentials, model access, quota and connectivity, then retry.';
  return NextResponse.json({ error, code: code.startsWith('DB_') ? 'DATABASE_UNAVAILABLE' :
    code.startsWith('PARSER_') || code.startsWith('CHUNKER_') ? 'DOCUMENT_INVALID' : 'PROCESSING_UNAVAILABLE' },
  { status, headers: { 'Cache-Control': 'no-store' } });
}
