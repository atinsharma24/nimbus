/**
 * @module api/documents
 * @description HTTP boundary for document upload and listing.
 *
 * POST /api/documents — multipart upload → fire-and-forget ingestion
 * GET  /api/documents — list all documents for the dashboard
 *
 * [INTERVIEW ANCHOR] This is the ONLY place where Result<T> errors are
 * converted to HTTP status codes. Business logic in rag-core never touches
 * HTTP — it returns Result<T> and lets this layer decide the response.
 *
 * [INTERVIEW ANCHOR] HTTP 202 Accepted vs 201 Created:
 * 202 = "I received your request, work is in progress."
 * 201 = "The resource is fully created."
 * Returning 201 here would be wrong — the document isn't indexed yet when we respond.
 */

import { NextRequest, NextResponse } from 'next/server';

// Prevent Next.js from statically evaluating this route at build time.
// Without this, the build tries to run the module which fails because
// DATABASE_URL is not set in the CI/build environment.
export const dynamic = 'force-dynamic';
import { z } from 'zod';
import { createDocument, listDocuments } from '@nimbus/db';
import { ingestDocument } from '@nimbus/rag-core';
import type { NewDocumentRow } from '@nimbus/db';

const MAX_FILE_SIZE_BYTES = 10 * 1024 * 1024; // 10 MB
const SUPPORTED_MIME_TYPES = ['text/markdown', 'text/plain', 'application/pdf'] as const;

// =====================================================================
// GET /api/documents — list all documents
// =====================================================================

export async function GET(): Promise<NextResponse> {
  const result = await listDocuments();

  if (!result.ok) {
    return NextResponse.json({ error: 'Failed to fetch documents' }, { status: 500 });
  }

  return NextResponse.json({
    documents: result.value.map((doc) => ({
      id: doc.id,
      filename: doc.filename,
      status: doc.status,
      mimeType: doc.mimeType,
      errorMessage: doc.errorMessage,
      createdAt: doc.createdAt.toISOString(),
    })),
  });
}

// =====================================================================
// POST /api/documents — upload and start ingestion
// =====================================================================

export async function POST(request: NextRequest): Promise<NextResponse> {
  // 1. Parse multipart form
  let formData: FormData;
  try {
    formData = await request.formData();
  } catch {
    return NextResponse.json({ error: 'Invalid multipart form data' }, { status: 400 });
  }

  const file = formData.get('file');
  if (!(file instanceof File)) {
    return NextResponse.json({ error: 'Missing "file" field in form data' }, { status: 400 });
  }

  // 2. Validate file size
  if (file.size > MAX_FILE_SIZE_BYTES) {
    return NextResponse.json(
      { error: `File too large. Maximum size is ${MAX_FILE_SIZE_BYTES / 1024 / 1024}MB` },
      { status: 413 },
    );
  }

  // 3. Validate MIME type
  const mimeType = file.type;
  const mimeSchema = z.enum(SUPPORTED_MIME_TYPES);
  const mimeValidation = mimeSchema.safeParse(mimeType);
  if (!mimeValidation.success) {
    return NextResponse.json(
      {
        error: `Unsupported file type: "${mimeType}". Supported: ${SUPPORTED_MIME_TYPES.join(', ')}`,
      },
      { status: 415 },
    );
  }

  // 4. Read file bytes
  const arrayBuffer = await file.arrayBuffer();
  const buffer = Buffer.from(arrayBuffer);
  const filename = file.name;

  // 5. Create the document record (status = 'pending') and store raw bytes for re-indexing
  const docResult = await createDocument({
    filename,
    mimeType,
    status: 'pending',
    rawContent: buffer,
  } as NewDocumentRow);

  if (!docResult.ok) {
    console.error('[api/documents] createDocument failed:', docResult.error);
    return NextResponse.json({ error: 'Failed to create document record' }, { status: 500 });
  }

  const document = docResult.value;

  // 6. Fire-and-forget ingestion — we DO NOT await this.
  // The document status transitions pending → processing → indexed|failed asynchronously.
  // The client polls GET /api/documents to observe status changes.
  //
  // [INTERVIEW ANCHOR] void (async () => { ... })() is the idiomatic way to start a
  // background async task in Node.js without blocking the response. The void keyword
  // silences the "floating promise" ESLint rule since we intentionally don't await it.
  void (async () => {
    try {
      await ingestDocument(document.id, buffer, mimeType);
    } catch (err) {
      console.error(`[api/documents] Background ingestion error for ${document.id}:`, err);
    }
  })();

  // 7. Return 202 Accepted immediately
  return NextResponse.json(
    {
      documentId: document.id,
      filename: document.filename,
      status: 'pending',
    },
    { status: 202 },
  );
}
