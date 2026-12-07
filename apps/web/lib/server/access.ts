/** Shared credential boundary for one trusted demo group, not multi-tenant auth. */
export function accessConfigured(source: Record<string, string | undefined>): boolean {
  return Boolean(source.NIMBUS_DEMO_USER?.trim() && (source.NIMBUS_DEMO_PASSWORD?.length ?? 0) >= 24);
}

export async function authorizeDemo(request: Request, source: Record<string, string | undefined>): Promise<number | null> {
  const required = source.NODE_ENV === 'production' || Boolean(source.VERCEL) ||
    Boolean(source.NIMBUS_DEMO_USER || source.NIMBUS_DEMO_PASSWORD);
  if (!required) return null;
  if (!accessConfigured(source)) return 503;
  const header = request.headers.get('authorization') ?? '';
  let supplied = '';
  try { if (header.startsWith('Basic ')) supplied = atob(header.slice(6)); } catch { /* reject malformed input */ }
  // Compare fixed-length digests rather than short-circuiting on secret characters.
  const digest = async (text: string) => new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
  const [actual, expected] = await Promise.all([
    digest(supplied), digest(`${source.NIMBUS_DEMO_USER}:${source.NIMBUS_DEMO_PASSWORD}`),
  ]);
  let difference = 0;
  for (let i = 0; i < expected.length; i++) difference |= actual[i]! ^ expected[i]!;
  if (difference !== 0) return 401;
  if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method)) {
    const origin = request.headers.get('origin');
    const site = request.headers.get('sec-fetch-site');
    if ((origin && origin !== new URL(request.url).origin) || site === 'cross-site') return 403;
  }
  return null;
}
