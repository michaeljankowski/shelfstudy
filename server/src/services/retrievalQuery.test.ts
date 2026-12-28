import { describe, expect, it } from 'vitest';
import { buildChunkContext, buildTsQuery, fuseRankings, RetrievedChunk } from './retrievalQuery.js';

describe('buildTsQuery', () => {
  it('ORs the meaningful terms and drops short words and stop words', () => {
    expect(buildTsQuery(['What is a join in the notes?'])).toBe('join');
    expect(buildTsQuery(['third normal form and BCNF'])).toBe('third | normal | form | bcnf');
  });

  it('puts earlier parts first and de-duplicates across parts', () => {
    expect(buildTsQuery(['indexes', 'joins and indexes'])).toBe('indexes | joins');
  });

  it('caps the number of terms, keeping the earliest', () => {
    const words = Array.from({ length: 40 }, (_, i) => `term${i}`).join(' ');
    expect(buildTsQuery([words], 5)).toBe('term0 | term1 | term2 | term3 | term4');
  });

  it('cannot carry tsquery syntax through', () => {
    const query = buildTsQuery(["'; drop table notes; -- & !x | (y) <-> z:*"])!;
    expect(query).toMatch(/^[a-z0-9]+( \| [a-z0-9]+)*$/);
  });

  it('returns null when nothing is searchable', () => {
    expect(buildTsQuery(['a', 'it', '??', undefined])).toBeNull();
    expect(buildTsQuery([])).toBeNull();
  });
});

describe('buildChunkContext', () => {
  const chunk = (id: number, noteId: number, chunkIndex: number, content: string) => ({ id, noteId, chunkIndex, content, score: 1 });
  const names = new Map<number, string | null>([[1, 'joins.pdf'], [2, null]]);

  it('labels each chunk with its note and part, in rank order', () => {
    const text = buildChunkContext([chunk(5, 1, 0, 'First.'), chunk(6, 2, 3, 'Second.')], names);
    expect(text).toBe('[Source: joins.pdf, part 1]\nFirst.\n\n---\n\n[Source: Untitled, part 4]\nSecond.');
  });

  it('stops at the character budget, cutting the last chunk to fit', () => {
    const text = buildChunkContext([chunk(1, 1, 0, 'a'.repeat(100)), chunk(2, 1, 1, 'b'.repeat(100))], names, 150);
    expect(text.length).toBeLessThanOrEqual(150 + 8);   // the separator between chunks is not counted in the budget
    expect(text).toContain('a'.repeat(100));
    expect(text).not.toContain('b'.repeat(100));
  });

  it('is empty without chunks', () => {
    expect(buildChunkContext([], names)).toBe('');
  });
});

describe('fuseRankings', () => {
  const c = (id: number): RetrievedChunk => ({ id, noteId: 1, chunkIndex: id, content: `chunk ${id}`, score: 0 });

  it('ranks a chunk found by both searches above one found by only one', () => {
    const fused = fuseRankings([[c(1), c(2), c(3)], [c(9), c(3)]], 5);
    expect(fused[0].id).toBe(3);   // rank 3 in one list, rank 2 in the other beats any single-list hit
  });

  it('keeps a strong hit that only one search found', () => {
    const fused = fuseRankings([[c(1), c(2)], [c(7), c(8)]], 4);
    expect(fused.map((chunk) => chunk.id).sort()).toEqual([1, 2, 7, 8]);
    expect(fused.slice(0, 2).map((chunk) => chunk.id).sort()).toEqual([1, 7]);   // both rank-1 hits lead
  });

  it('works with one empty list and respects the limit', () => {
    expect(fuseRankings([[], [c(1), c(2), c(3)]], 2).map((chunk) => chunk.id)).toEqual([1, 2]);
    expect(fuseRankings([], 5)).toEqual([]);
  });
});
