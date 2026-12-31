/**
 * @module parsers
 * @description File parsers for document ingestion — extracts plain text from raw file bytes.
 *
 * PATTERN: Strategy — each parser is a function, composed via a MIME-type router.
 * Adding a new format (e.g. DOCX) means adding a case to the router, nothing else.
 *
 * [INTERVIEW ANCHOR] We route on the upload's client-supplied MIME type rather than
 * file extension. Note that MIME type comes from the upload request and is not
 * verified from file bytes here; the PDF parser still rejects non-PDF payloads.
 *
 * Supported types:
 *   text/plain       → PlainTextParser (identity transform)
 *   text/markdown    → MarkdownParser (strips YAML frontmatter)
 *   application/pdf  → PDFParser (pdf-parse text extraction)
 *
 * Known limitation: PDFParser cannot handle image-only (scanned) PDFs.
 * Upgrade path: detect zero-text pages → route to OCR via Tesseract.js or AWS Textract.
 */

import pdfParse from 'pdf-parse';
import type { Result } from '@nimbus/config';

// =====================================================================
// Individual parsers
// =====================================================================

/**
 * PlainTextParser — identity transform.
 * Accepts Buffer or string; returns the content as a string.
 */
function parsePlainText(content: Buffer | string): Result<string> {
  const text = Buffer.isBuffer(content) ? content.toString('utf-8') : content;
  return { ok: true, value: text };
}

/**
 * MarkdownParser — strips YAML frontmatter and returns body text.
 *
 * Frontmatter is the block between the first and second `---` delimiters
 * at the start of the file. It's metadata (title, date, tags) and not
 * useful for semantic search.
 *
 * @example
 * ---
 * title: My Post
 * ---
 * # Content starts here   ← this is returned
 */
function parseMarkdown(content: Buffer | string): Result<string> {
  const raw = Buffer.isBuffer(content) ? content.toString('utf-8') : content;

  // Strip YAML frontmatter: match `---\n...\n---\n` at start of file
  const stripped = raw.replace(/^---\n[\s\S]*?\n---\n/, '').trim();
  return { ok: true, value: stripped };
}

/**
 * PDFParser — extracts text from a PDF buffer using pdf-parse.
 *
 * Limitation: image-only (scanned) PDFs have no embedded text; this parser
 * returns an empty string for them. Upgrade path: detect via `result.numpages`
 * and `result.text.length === 0`, then route to an OCR stage.
 *
 * @param content - Raw PDF bytes as a Buffer
 */
async function parsePDF(content: Buffer | string): Promise<Result<string>> {
  try {
    const buffer = Buffer.isBuffer(content) ? content : Buffer.from(content);
    // Copy into a standalone Uint8Array so pdf-parse/pdf.js does not read
    // pooled Node Buffer backing ArrayBuffers across byteOffset boundaries.
    const parseBytes = pdfParse as (data: Uint8Array) => ReturnType<typeof pdfParse>;
    const result = await parseBytes(new Uint8Array(buffer));
    return { ok: true, value: result.text };
  } catch (cause) {
    return {
      ok: false,
      error: { code: 'PARSER_PDF_ERROR', message: 'pdf-parse failed to extract text', cause },
    };
  }
}

// =====================================================================
// MIME router
// =====================================================================

const SUPPORTED_MIME_TYPES = ['text/plain', 'text/markdown', 'application/pdf'] as const;
export type SupportedMimeType = (typeof SUPPORTED_MIME_TYPES)[number];

/**
 * Route raw file content to the correct parser based on MIME type.
 *
 * @param content - Raw file bytes (Buffer) or pre-decoded string
 * @param mimeType - MIME type string from the upload request
 * @returns Result<string> — extracted plain text ready for the Chunker stage
 */
export async function parseDocument(
  content: Buffer | string,
  mimeType: string,
): Promise<Result<string>> {
  if (process.env['NODE_ENV'] === 'development') console.time('[parser] parseDocument');
  try {
    switch (mimeType) {
      case 'text/plain':
        return parsePlainText(content);

      case 'text/markdown':
        return parseMarkdown(content);

      case 'application/pdf':
        return await parsePDF(content);

      default:
        return {
          ok: false,
          error: {
            code: 'UNSUPPORTED_MIME_TYPE',
            message: `Unsupported MIME type: "${mimeType}". Supported: ${SUPPORTED_MIME_TYPES.join(', ')}`,
          },
        };
    }
  } finally {
    if (process.env['NODE_ENV'] === 'development') console.timeEnd('[parser] parseDocument');
  }
}
