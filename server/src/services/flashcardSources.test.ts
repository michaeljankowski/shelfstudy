import { describe, expect, it } from 'vitest';
import { batchPassages, chunkSources, limitToNotes, passageOf } from './flashcardSources.js';

const chunk = (note_id: number, chunk_index: number, length = 2_400) => ({ note_id, chunk_index, content: 'a'.repeat(length) });
const capacities = (sources: { noteId: number; chunkIndex: number; capacity: number }[]) =>
  sources.map(({ noteId, chunkIndex, capacity }) => `${noteId}:${chunkIndex}=${capacity}`);

describe('chunkSources', () => {
  it('gives each passage one card per 800 characters, in note and passage order', () => {
    const sources = chunkSources([chunk(2, 0), chunk(1, 1, 500), chunk(1, 0)], [], 800);
    expect(capacities(sources)).toEqual(['1:0=3', '1:1=1', '2:0=3']);
  });

  it('takes a card from the passage it was made from', () => {
    const sources = chunkSources([chunk(1, 0), chunk(1, 1)], [{ note_id: 1, chunk_index: 1 }, { note_id: 1, chunk_index: 1 }], 800);
    expect(capacities(sources)).toEqual(['1:0=3', '1:1=1']);
  });

  it('never goes below zero', () => {
    const cards = Array.from({ length: 5 }, () => ({ note_id: 1, chunk_index: 0 }));
    expect(capacities(chunkSources([chunk(1, 0)], cards, 800))).toEqual(['1:0=0']);
  });

  it('counts cards with no passage against the note, first passage first', () => {
    const cards = Array.from({ length: 4 }, () => ({ note_id: 1, chunk_index: null }));
    expect(capacities(chunkSources([chunk(1, 0), chunk(1, 1), chunk(2, 0)], cards, 800))).toEqual(['1:0=0', '1:1=2', '2:0=3']);
  });

  it('treats a card whose passage was removed by a re-index like a card with no passage', () => {
    const sources = chunkSources([chunk(1, 0), chunk(1, 1)], [{ note_id: 1, chunk_index: 7 }], 800);
    expect(capacities(sources)).toEqual(['1:0=2', '1:1=3']);
  });

  it('ignores cards whose note was deleted', () => {
    expect(capacities(chunkSources([chunk(1, 0)], [{ note_id: null, chunk_index: null }], 800))).toEqual(['1:0=3']);
  });
});

describe('limitToNotes', () => {
  it('keeps the passages of the notes with the most left, and drops notes with nothing left', () => {
    const sources = [
      { noteId: 1, capacity: 1 }, { noteId: 2, capacity: 3 }, { noteId: 2, capacity: 3 },
      { noteId: 3, capacity: 4 }, { noteId: 4, capacity: 0 },
    ];
    expect(limitToNotes(sources, 2).map((s) => s.noteId)).toEqual([2, 2, 3]);
    expect(limitToNotes(sources, 10).map((s) => s.noteId)).toEqual([1, 2, 2, 3]);
  });
});

describe('passageOf', () => {
  const passages = [
    { chunkIndex: 0, content: 'Mitochondria make ATP.' },
    { chunkIndex: 1, content: 'The  Krebs cycle runs in the matrix.' },
  ];

  it('finds the passage that holds the quote, ignoring spacing and case', () => {
    expect(passageOf('the krebs cycle runs in the matrix', passages)).toBe(1);
  });

  it('falls back to the first passage when no single passage holds the quote', () => {
    expect(passageOf('ATP. The Krebs', passages)).toBe(0);
    expect(passageOf('anything', [])).toBeNull();
  });
});

describe('batchPassages', () => {
  const target = (chunkIndex: number, count: number, length = 2_400) => ({ chunkIndex, content: 'a'.repeat(length), count });

  it('closes a call once it has enough cards, keeping passages in order', () => {
    const batches = batchPassages([0, 1, 2, 3, 4, 5].map((i) => target(i, 3)), { maxCards: 8, maxChars: 100_000 });
    expect(batches.map((batch) => batch.map((t) => t.chunkIndex))).toEqual([[0, 1, 2], [3, 4, 5]]);
  });

  it('closes a call before it would pass the character limit', () => {
    const batches = batchPassages([0, 1, 2, 3].map((i) => target(i, 1)), { maxCards: 100, maxChars: 5_000 });
    expect(batches.map((batch) => batch.length)).toEqual([2, 2]);
  });

  it('still sends a passage that is bigger than the limit, alone', () => {
    const batches = batchPassages([target(0, 1, 9_000), target(1, 1)], { maxCards: 8, maxChars: 5_000 });
    expect(batches.map((batch) => batch.map((t) => t.chunkIndex))).toEqual([[0], [1]]);
  });

  it('gives no batches for no passages, and keeps every passage exactly once', () => {
    expect(batchPassages([], { maxCards: 8, maxChars: 1_000 })).toEqual([]);
    const all = Array.from({ length: 11 }, (_, i) => target(i, 2));
    expect(batchPassages(all, { maxCards: 8, maxChars: 12_000 }).flat().map((t) => t.chunkIndex)).toEqual(all.map((t) => t.chunkIndex));
  });
});
