// What each passage of a class still has to give the set builder. Plain functions, no database.
import { normalizeEvidence } from './flashcardChecks.js';

export interface ChunkRow {
  note_id: number;
  chunk_index: number;
  content: string;
}

export interface CardOrigin {
  note_id: number | null;
  chunk_index: number | null;
}

export interface ChunkSource {
  noteId: number;
  chunkIndex: number;
  content: string;
  capacity: number;   // cards still left to make from this passage
}

const key = (noteId: number, chunkIndex: number) => `${noteId}:${chunkIndex}`;

// A passage gives one card per charsPerCard characters, minus the cards already made from it.
// Cards with no passage (made before passages were recorded, or from a passage that a re-index
// removed) use up their note's passages in order: a model given a whole note mostly asks about
// its start.
export function chunkSources(chunks: ChunkRow[], cards: CardOrigin[], charsPerCard: number): ChunkSource[] {
  const sources = [...chunks]
    .sort((a, b) => a.note_id - b.note_id || a.chunk_index - b.chunk_index)
    .map((chunk) => ({
      noteId: chunk.note_id,
      chunkIndex: chunk.chunk_index,
      content: chunk.content,
      capacity: Math.ceil(chunk.content.length / charsPerCard),
    }));
  const byKey = new Map(sources.map((source) => [key(source.noteId, source.chunkIndex), source]));

  const withoutPassage = new Map<number, number>();
  for (const card of cards) {
    if (card.note_id === null) continue;
    const source = card.chunk_index === null ? undefined : byKey.get(key(card.note_id, card.chunk_index));
    if (source) source.capacity = Math.max(0, source.capacity - 1);
    else withoutPassage.set(card.note_id, (withoutPassage.get(card.note_id) ?? 0) + 1);
  }
  for (const source of sources) {
    const left = withoutPassage.get(source.noteId) ?? 0;
    const used = Math.min(left, source.capacity);
    source.capacity -= used;
    withoutPassage.set(source.noteId, left - used);
  }
  return sources;
}

// Each note in a set is one model call, so only the passages of the few notes with the most left
// to ask are offered.
export function limitToNotes<T extends { noteId: number; capacity: number }>(sources: T[], maxNotes: number): T[] {
  const left = new Map<number, number>();
  for (const source of sources) left.set(source.noteId, (left.get(source.noteId) ?? 0) + source.capacity);
  const kept = new Set(
    [...left].filter(([, capacity]) => capacity > 0)
      .sort((a, b) => b[1] - a[1] || a[0] - b[0])
      .slice(0, maxNotes)
      .map(([noteId]) => noteId),
  );
  return sources.filter((source) => kept.has(source.noteId));
}

// The passage a card came from: the first one holding its evidence quote. Generation has already
// dropped cards whose quote is in none of them, so the fallback is only for a quote split across two.
export function passageOf(evidence: string, passages: { chunkIndex: number; content: string }[]): number | null {
  const quote = normalizeEvidence(evidence);
  const hit = passages.find((passage) => normalizeEvidence(passage.content).includes(quote));
  return (hit ?? passages[0])?.chunkIndex ?? null;
}

export interface PassageTarget {
  chunkIndex: number;
  content: string;
  count: number;   // new cards to make from this passage
}

// A model that is handed a whole chapter copies its evidence quotes less reliably and writes about
// the start of it. Passages are grouped into calls of a few cards over a few thousand characters,
// in order, and a passage is never split.
export function batchPassages(targets: PassageTarget[], limits: { maxCards: number; maxChars: number }): PassageTarget[][] {
  const batches: PassageTarget[][] = [];
  let current: PassageTarget[] = [];
  let cards = 0;
  let chars = 0;
  for (const target of targets) {
    if (current.length > 0 && (cards >= limits.maxCards || chars + target.content.length > limits.maxChars)) {
      batches.push(current);
      current = [];
      cards = 0;
      chars = 0;
    }
    current.push(target);
    cards += target.count;
    chars += target.content.length;
  }
  if (current.length > 0) batches.push(current);
  return batches;
}
