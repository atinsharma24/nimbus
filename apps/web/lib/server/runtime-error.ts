import { NextResponse } from 'next/server';

/** Allowlisted guidance only; never serialize causes, provider bodies, SQL or content. */
export function runtimeError(code: string, status = 503): NextResponse {
  const error = code.startsWith('DB_')
    ? 'Database operation failed. Check /api/health/readiness and the disposable database schema.'
    : code.startsWith('PARSER_') || code.startsWith('CHUNKER_') || code === 'UNSUPPORTED_MIME_TYPE'
      ? 'Document could not be parsed. Try a small UTF-8 TXT or Markdown file with readable text.'
      : 'Provider or indexing operation failed. Check server credentials, model access, quota and connectivity, then retry.';
  return NextResponse.json({ error, code: code.startsWith('DB_') ? 'DATABASE_UNAVAILABLE' :
    code.startsWith('PARSER_') || code.startsWith('CHUNKER_') ? 'DOCUMENT_INVALID' : 'PROCESSING_UNAVAILABLE' },
  { status, headers: { 'Cache-Control': 'no-store' } });
}
