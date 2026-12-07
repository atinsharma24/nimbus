import { NextRequest, NextResponse } from 'next/server';
import { authorizeDemo } from './lib/server/access';
import { configurationIssues } from '../../packages/config/src/env';

export async function middleware(request: NextRequest) {
  if (request.nextUrl.pathname === '/api/health') return NextResponse.next();
  const denied = await authorizeDemo(request, process.env);
  if (denied) return NextResponse.json({
    error: denied === 503 ? 'Configure NIMBUS_DEMO_USER and a NIMBUS_DEMO_PASSWORD of at least 24 characters.' :
      denied === 403 ? 'Cross-origin writes are forbidden.' : 'Demo credentials required.',
    code: denied === 503 ? 'ACCESS_NOT_CONFIGURED' : denied === 403 ? 'ORIGIN_FORBIDDEN' : 'AUTH_REQUIRED',
  }, { status: denied, headers: {
    'Cache-Control': 'no-store',
    ...(denied === 401 ? { 'WWW-Authenticate': 'Basic realm="Nimbus private demo", charset="UTF-8"' } : {}),
  } });
  if (request.nextUrl.pathname.startsWith('/api/') && request.nextUrl.pathname !== '/api/health/readiness') {
    const issues = configurationIssues();
    if (issues.length) return NextResponse.json({ error: 'Configure the listed server environment variables, then retry.', code: 'CONFIGURATION_REQUIRED', issues }, { status: 503, headers: { 'Cache-Control': 'no-store' } });
  }
  const response = NextResponse.next();
  response.headers.set('Cache-Control', 'no-store');
  return response;
}

// Protect pages as well as every API route. Assets contain no demo data or secrets.
export const config = { matcher: ['/((?!_next/static|_next/image|favicon.ico).*)'] };
