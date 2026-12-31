import { NextResponse } from 'next/server';
export const dynamic = 'force-dynamic';

// Protected by the same access boundary as every data API; no credentials returned.
export async function GET() {
  const provider = process.env['AI_PROVIDER'] ?? 'gemini';
  const gemini = provider === 'gemini';
  const groqAvailable = Boolean(process.env['GROQ_API_KEY']?.trim());
  return NextResponse.json({
    provider,
    generationModel: gemini ? (process.env['GEMINI_MODEL'] ?? 'gemini-3.5-flash-lite') : provider === 'anthropic' ? (process.env['ANTHROPIC_MODEL'] ?? 'claude-sonnet-4-6') : 'llama-3.3-70b-versatile',
    embeddingModel: gemini ? 'gemini-embedding-001' : 'text-embedding-3-small',
    embeddingDimensions: 1536,
    features: { hyde: !gemini && groqAvailable, decomposition: !gemini && groqAvailable, parentChild: false, evaluation: !gemini && groqAvailable },
  }, { headers: { 'Cache-Control': 'no-store' } });
}
