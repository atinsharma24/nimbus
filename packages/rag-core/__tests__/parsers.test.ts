import { readFileSync } from 'node:fs';
import { describe, it, expect } from 'vitest';
import { parseDocument } from '../src/parsers';

describe('parseDocument', () => {
  describe('text/plain', () => {
    it('returns content as-is for a string', async () => {
      const result = await parseDocument('hello world', 'text/plain');
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.value).toBe('hello world');
    });

    it('returns content as-is for a Buffer', async () => {
      const result = await parseDocument(Buffer.from('buffered text'), 'text/plain');
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.value).toBe('buffered text');
    });
  });

  describe('text/markdown', () => {
    it('returns body text for markdown without frontmatter', async () => {
      const md = '# Heading\n\nParagraph text.';
      const result = await parseDocument(md, 'text/markdown');
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.value).toContain('# Heading');
    });

    it('strips YAML frontmatter and returns body', async () => {
      const md = '---\ntitle: My Doc\ndate: 2026-06-11\n---\n# Body starts here\n\nContent.';
      const result = await parseDocument(md, 'text/markdown');
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.value).not.toContain('title: My Doc');
      expect(result.value).toContain('# Body starts here');
    });
  });

  describe('application/pdf', () => {
    it('returns error for empty/invalid buffer', async () => {
      // pdf-parse throws on non-PDF bytes — we expect PARSER_PDF_ERROR
      const result = await parseDocument(Buffer.from('not a pdf'), 'application/pdf');
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.error.code).toBe('PARSER_PDF_ERROR');
    });
  });

  it('extracts a valid synthetic PDF after an invalid upload and on repeated parses', async () => {
    await parseDocument(Buffer.from('invalid synthetic PDF'), 'application/pdf');
    const bytes = readFileSync(new URL('./fixtures/invented-nimbus.pdf', import.meta.url));
    for (let attempt = 0; attempt < 3; attempt++) {
      const result = await parseDocument(bytes, 'application/pdf');
      expect(result.ok).toBe(true);
      if (!result.ok) throw new Error(result.error.message);
      expect(result.value).toContain('Invented Nimbus Test Document');
      expect(result.value).toContain('The invented Nimbus mascot is a blue kite.');
    }

    const offsetBuffer = Buffer.concat([Buffer.from('prefix-noise'), bytes]).subarray(12);
    const offsetResult = await parseDocument(offsetBuffer, 'application/pdf');
    expect(offsetResult.ok).toBe(true);
    if (!offsetResult.ok) throw new Error(offsetResult.error.message);
    expect(offsetResult.value).toContain('Invented Nimbus Test Document');
  });

  describe('unknown MIME type', () => {
    it('returns UNSUPPORTED_MIME_TYPE error', async () => {
      const result = await parseDocument('data', 'application/vnd.ms-excel');
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.error.code).toBe('UNSUPPORTED_MIME_TYPE');
    });

    it('error message lists supported types', async () => {
      const result = await parseDocument('data', 'image/png');
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.error.message).toContain('text/plain');
      expect(result.error.message).toContain('application/pdf');
    });
  });
});
