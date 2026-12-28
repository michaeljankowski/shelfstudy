import { describe, expect, it } from 'vitest';
import { chunkText } from './chunker.js';

const sentence = (n: number) => `Sentence number ${n} explains one idea about databases in some detail.`;
const paragraph = (start: number, count: number) => Array.from({ length: count }, (_, i) => sentence(start + i)).join(' ');

describe('chunkText', () => {
  it('returns nothing for empty text and one chunk for short text', () => {
    expect(chunkText('')).toEqual([]);
    expect(chunkText('   \n\n  ')).toEqual([]);
    expect(chunkText('Joins combine rows.')).toEqual([{ index: 0, content: 'Joins combine rows.' }]);
  });

  it('splits long text into indexed chunks that stay under the maximum', () => {
    const text = Array.from({ length: 40 }, (_, i) => paragraph(i * 5, 5)).join('\n\n');
    const chunks = chunkText(text);
    expect(chunks.length).toBeGreaterThan(3);
    expect(chunks.map((chunk) => chunk.index)).toEqual(chunks.map((_, i) => i));
    for (const chunk of chunks) expect(chunk.content.length).toBeLessThanOrEqual(3_200);
  });

  it('loses no sentence', () => {
    const text = Array.from({ length: 40 }, (_, i) => paragraph(i * 5, 5)).join('\n\n');
    const joined = chunkText(text).map((chunk) => chunk.content).join('\n');
    for (let n = 0; n < 200; n++) expect(joined).toContain(sentence(n));
  });

  it('repeats the end of one chunk at the start of the next', () => {
    const text = Array.from({ length: 30 }, (_, i) => paragraph(i * 5, 5)).join('\n\n');
    const [first, second] = chunkText(text);
    const lastWords = first.content.split(/\s+/).slice(-4).join(' ');
    expect(second.content.startsWith(first.content.slice(-300).slice(first.content.slice(-300).search(/\s/)).trim())).toBe(true);
    expect(second.content).toContain(lastWords);
  });

  it('breaks one huge paragraph on sentences, and an unbroken run anywhere', () => {
    const huge = paragraph(0, 200);   // one paragraph, ~13,000 characters
    const chunks = chunkText(huge);
    expect(chunks.length).toBeGreaterThan(3);
    expect(chunks.every((chunk) => chunk.content.length <= 3_200)).toBe(true);
    const run = chunkText('a'.repeat(10_000));
    expect(run.length).toBeGreaterThan(2);
    expect(run.every((chunk) => chunk.content.length <= 3_200)).toBe(true);
  });

  it('chunks text with no blank lines by line', () => {
    const text = Array.from({ length: 120 }, (_, i) => sentence(i)).join('\n');
    const chunks = chunkText(text);
    expect(chunks.length).toBeGreaterThan(2);
    expect(chunks[0].content).toContain(sentence(0));
  });
});
