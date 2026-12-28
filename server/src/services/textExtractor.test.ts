import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { extractTextFromBuffer } from './textExtractor.js';

// Tiny hand-built files, one per extractor library. They exist because upgrading a parser can
// change its API without breaking a type check or any other test.
const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url));

describe('extractTextFromBuffer', () => {
  it('reads a Word document', async () => {
    const text = await extractTextFromBuffer(fixture('t.docx'), 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
    expect(text).toContain('Docx says hamster clause');
  });

  it('reads a PowerPoint deck', async () => {
    const text = await extractTextFromBuffer(fixture('t.pptx'), 'application/vnd.openxmlformats-officedocument.presentationml.presentation');
    expect(text).toContain('Slide says normalization');
  });

  it('reads a PDF', async () => {
    const text = await extractTextFromBuffer(fixture('t.pdf'), 'application/pdf');
    expect(text).toContain('Pdf says index scan');
  });

  it('reads plain text and strips scripts from HTML', async () => {
    expect(await extractTextFromBuffer(Buffer.from('plain notes'), 'text/plain')).toBe('plain notes');
    const html = await extractTextFromBuffer(Buffer.from('<p>Joins</p><script>alert(1)</script>'), 'text/html');
    expect(html).toContain('Joins');
    expect(html).not.toContain('alert');
  });

  it('rejects a type it has no extractor for', async () => {
    await expect(extractTextFromBuffer(Buffer.from('x'), 'application/zip')).rejects.toThrow(/No text extractor/);
  });
});
