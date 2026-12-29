import express from 'express';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Row = Record<string, any>;

const NOW = '2026-11-14T12:00:00Z';
const DAY = 86_400_000;
const daysAgo = (days: number) => new Date(Date.parse(NOW) - days * DAY).toISOString();
const SESSION = '3f2c9d0e-5b1a-4c3d-8e7f-0a1b2c3d4e5f';
const OTHER_SESSION = '9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d';

let db: Record<string, Row[]> = {};
let nextId = 1000;
let beforeUpdate: (() => void) | null = null;   // runs once, right before the next update
let beforeInsert: (() => void) | null = null;   // runs once, right before the next insert
let failNext: { mode: 'update' | 'insert'; table: string } | null = null;   // the next matching write fails once

// A fake Supabase query builder over in-memory tables. If an owner filter is missing,
// a test fails because another users row comes back or changes. review_log enforces the
// unique index on (flashcard_id, session_id) where counted.
function queryBuilder(table: string) {
  const filters: [string, unknown][] = [];
  let mode: 'select' | 'update' | 'insert' = 'select';
  let patch: Row = {};
  let payload: Row[] = [];
  let columns = '*';
  let wantRows = false;
  const matches = () => db[table].filter((row) => filters.every(([column, value]) => String(row[column]) === String(value)));
  const project = (row: Row) => columns === '*'
    ? { ...row }
    : Object.fromEntries(columns.split(',').map((c) => c.trim()).map((c) => [c, row[c]]));
  const run = (): { data: Row[] | null; error: { code: string; message: string } | null } => {
    if (mode !== 'select' && failNext?.mode === mode && failNext.table === table) {
      failNext = null;
      return { data: null, error: { code: 'XX000', message: 'write failed' } };
    }
    if (mode === 'insert') {
      beforeInsert?.();
      beforeInsert = null;
      const rows = payload.map((row) => ({ id: ++nextId, ...row }));
      const taken = (row: Row) => table === 'review_log' && row.counted
        && db[table].some((other) => other.counted && other.flashcard_id === row.flashcard_id && other.session_id === row.session_id);
      if (rows.some(taken)) return { data: null, error: { code: '23505', message: 'duplicate key' } };
      db[table].push(...rows);
      return { data: wantRows ? rows.map(project) : null, error: null };
    }
    if (mode === 'update') {
      beforeUpdate?.();
      beforeUpdate = null;
      const hit = matches();
      hit.forEach((row) => Object.assign(row, patch));
      return { data: wantRows ? hit.map(project) : null, error: null };
    }
    return { data: matches().map(project), error: null };
  };
  const builder: any = {
    select(selected: string) { columns = selected; wantRows = true; return builder; },
    update(values: Row) { mode = 'update'; patch = values; return builder; },
    insert(values: Row | Row[]) { mode = 'insert'; payload = Array.isArray(values) ? values : [values]; return builder; },
    eq(column: string, value: unknown) { filters.push([column, value]); return builder; },
    order() { return builder; },
    limit() { return builder; },
    maybeSingle: async () => {
      const result = run();
      return { data: result.data?.[0] ?? null, error: result.error };
    },
    then: (resolve: (value: unknown) => void) => resolve(run()),
  };
  return builder;
}

const generateFlashcards = vi.fn();
const generateCardsFromText = vi.fn();
const indexNote = vi.fn();
const searchChunks = vi.fn();
vi.mock('../config/supabase.js', () => ({ supabase: { from: (table: string) => queryBuilder(table) } }));
vi.mock('../services/openai.js', () => ({
  generateFlashcards,
  generateCardsFromText,
  hasUsefulText: (value: string | null) => typeof value === 'string' && value.trim().length >= 20,
}));
vi.mock('../services/retrieval.js', () => ({ indexNote, searchChunks }));

const { default: flashcardsRouter } = await import('./flashcards.js');

function appAs(userId: string) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.userId = userId; next(); });
  app.use('/api/flashcards', flashcardsRouter);
  return app;
}

// distinct sentences, so every passage of the note reads differently
const NOTE_TEXT = Array.from({ length: 500 }, (_, i) => `Fact number ${i} is about cells.`).join(' ');
const passage = (word: string) => `${word} fact. `.repeat(Math.ceil(2_400 / (word.length + 7))).slice(0, 2_400);
const chunkRow = (over: Row = {}): Row => ({ note_id: 1, class_id: 10, owner_id: 'user-a', chunk_index: 0, content: passage('Alpha'), ...over });
const sentText = (call = 0): string => generateCardsFromText.mock.calls[call][0];

const card = (over: Row = {}): Row => ({
  id: 1, owner_id: 'user-a', class_id: 10, note_id: 1, chunk_index: null, front: 'Front', back: 'Back',
  stability: 4, difficulty: 5, last_reviewed_at: daysAgo(4), due_at: NOW, reps: 3, lapses: 0, last_lapse_at: null,
  ...over,
});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  nextId = 1000;
  beforeUpdate = null;
  beforeInsert = null;
  failNext = null;
  db = {
    classes: [
      { id: 10, owner_id: 'user-a', exam_date: null },
      { id: 20, owner_id: 'user-b', exam_date: null },
      { id: 30, owner_id: 'user-a', exam_date: null },
    ],
    notes: [
      { id: 1, class_id: 10, owner_id: 'user-a', file_type: 'application/pdf', extracted_text: NOTE_TEXT },
      { id: 2, class_id: 20, owner_id: 'user-b', file_type: 'application/pdf', extracted_text: 'y'.repeat(16_000) },
    ],
    flashcards: [card()],
    review_log: [],
    note_chunks: [],
  };
  generateFlashcards.mockReset();
  generateFlashcards.mockImplementation(async (_classId: number, _ownerId: string, options: { numCards: number }) =>
    Array.from({ length: options.numCards }, (_, i) => ({ front: `Q${i}`, back: `A${i}` })));
  generateCardsFromText.mockReset();
  generateCardsFromText.mockImplementation(async (text: string, options: { numCards: number }) => ({
    usable: Array.from({ length: options.numCards }, (_, i) => ({ front: `Q${i}`, back: `A${i}`, evidence: text.slice(0, 40) })),
  }));
  indexNote.mockReset();
  indexNote.mockResolvedValue(0);
  searchChunks.mockReset();
  searchChunks.mockResolvedValue([]);
});

afterEach(() => vi.useRealTimers());

describe('POST /api/flashcards/:id/review', () => {
  const review = (user: string, id: number | string, body: Row) =>
    request(appAs(user)).post(`/api/flashcards/${id}/review`).send(body);

  it('returns 404 for another users card, the same as a missing one, and changes nothing', async () => {
    const foreign = await review('user-b', 1, { grade: 'good', sessionId: SESSION });
    const missing = await review('user-b', 999, { grade: 'good', sessionId: SESSION });
    expect(foreign.status).toBe(404);
    expect(foreign.body).toEqual(missing.body);
    expect(db.flashcards[0]).toMatchObject({ stability: 4, reps: 3 });
    expect(db.review_log).toHaveLength(0);
  });

  it('updates the card for its owner and logs the answer', async () => {
    const response = await review('user-a', 1, { grade: 'good', sessionId: SESSION, responseMs: 1800 });
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({ counted: true, requeueAfter: null });
    expect(Object.keys(response.body).sort()).toEqual(['counted', 'dueAt', 'requeueAfter']);
    expect(db.flashcards[0].stability).toBeCloseTo(6.88, 2);
    expect(db.flashcards[0]).toMatchObject({ reps: 4, difficulty: 5, last_reviewed_at: new Date(NOW).toISOString() });
    expect(db.review_log).toHaveLength(1);
    expect(db.review_log[0]).toMatchObject({
      owner_id: 'user-a', flashcard_id: 1, session_id: SESSION, grade: 'good', counted: true, response_ms: 1800,
      stability_before: 4,
    });
    expect(db.review_log[0].recall_before).toBeCloseTo(0.9, 5);
    expect(new Date(response.body.dueAt).getTime()).toBeGreaterThan(Date.parse(NOW));
  });

  it('treats the first answer to a card from an abandoned set like a first look, however late it is', async () => {
    db.flashcards[0] = card({ reps: 0, stability: 1, last_reviewed_at: daysAgo(5), due_at: daysAgo(4) });
    const response = await review('user-a', 1, { grade: 'good', sessionId: SESSION });
    expect(response.body.counted).toBe(true);
    expect(db.flashcards[0].stability).toBeCloseTo(1.6, 5);   // same as answering it the day it was made
    expect(db.flashcards[0].reps).toBe(1);
    expect(db.review_log[0].recall_before).toBe(1);
  });

  it('only lets the first answer in a set change the card', async () => {
    await review('user-a', 1, { grade: 'again', sessionId: SESSION });
    const stabilityAfterFirst = db.flashcards[0].stability;
    const second = await review('user-a', 1, { grade: 'again', sessionId: SESSION });
    expect(second.body.counted).toBe(false);
    expect(db.flashcards[0].stability).toBe(stabilityAfterFirst);
    expect(db.flashcards[0].reps).toBe(4);
    expect(db.review_log.map((row) => row.counted)).toEqual([true, false]);
  });

  it('does not overwrite the card when another answer got there first', async () => {
    // another request saves its answer after this one reads the card but before it writes
    beforeUpdate = () => Object.assign(db.flashcards[0], { reps: 4, stability: 9 });
    const response = await review('user-a', 1, { grade: 'good', sessionId: SESSION });
    expect(response.body.counted).toBe(false);
    expect(db.flashcards[0]).toMatchObject({ reps: 4, stability: 9 });
    expect(db.review_log.map((row) => row.counted)).toEqual([false]);
    expect(db.review_log[0].stability_after).toBe(4);   // the log says the card stayed as it was
  });

  it('lets only one of two simultaneous answers count', async () => {
    // the other request claims the first answer after this one checked and before it inserts
    beforeInsert = () => db.review_log.push({
      id: 500, owner_id: 'user-a', flashcard_id: 1, session_id: SESSION, grade: 'good', counted: true,
    });
    const response = await review('user-a', 1, { grade: 'good', sessionId: SESSION });
    expect(response.status).toBe(200);
    expect(response.body.counted).toBe(false);
    expect(db.flashcards[0]).toMatchObject({ reps: 3, stability: 4 });
    expect(db.review_log.map((row) => row.counted)).toEqual([true, false]);
  });

  it('leaves the card alone when the log cannot be written, so a retry counts once', async () => {
    failNext = { mode: 'insert', table: 'review_log' };
    const failed = await review('user-a', 1, { grade: 'good', sessionId: SESSION });
    expect(failed.status).toBe(500);
    expect(db.flashcards[0]).toMatchObject({ reps: 3, stability: 4 });
    expect(db.review_log).toHaveLength(0);

    const retry = await review('user-a', 1, { grade: 'good', sessionId: SESSION });
    expect(retry.body.counted).toBe(true);
    expect(db.flashcards[0].reps).toBe(4);
    expect(db.review_log.map((row) => row.counted)).toEqual([true]);
  });

  it('takes the counted mark back when the card update fails', async () => {
    failNext = { mode: 'update', table: 'flashcards' };
    const failed = await review('user-a', 1, { grade: 'good', sessionId: SESSION });
    expect(failed.status).toBe(500);
    expect(db.flashcards[0]).toMatchObject({ reps: 3, stability: 4 });
    expect(db.review_log.map((row) => row.counted)).toEqual([false]);

    const retry = await review('user-a', 1, { grade: 'good', sessionId: SESSION });
    expect(retry.body.counted).toBe(true);
    expect(db.flashcards[0].reps).toBe(4);
  });

  it('counts the first answer again in a new set', async () => {
    await review('user-a', 1, { grade: 'good', sessionId: SESSION });
    const next = await review('user-a', 1, { grade: 'good', sessionId: OTHER_SESSION });
    expect(next.body.counted).toBe(true);
    expect(db.flashcards[0].reps).toBe(5);
  });

  it('brings a missed card back 3 cards later, then 2', async () => {
    const first = await review('user-a', 1, { grade: 'again', sessionId: SESSION });
    const second = await review('user-a', 1, { grade: 'again', sessionId: SESSION });
    const right = await review('user-a', 1, { grade: 'good', sessionId: SESSION });
    expect([first.body.requeueAfter, second.body.requeueAfter, right.body.requeueAfter]).toEqual([3, 2, null]);
  });

  it('cuts the next review short before an upcoming exam', async () => {
    db.classes[0].exam_date = '2026-11-24';
    db.flashcards[0] = card({ stability: 100, last_reviewed_at: daysAgo(100), reps: 5 });
    const response = await review('user-a', 1, { grade: 'good', sessionId: SESSION });
    const days = (Date.parse(response.body.dueAt) - Date.parse(NOW)) / DAY;
    expect(days).toBeLessThanOrEqual(10);
  });

  it('ignores an exam date that has already passed', async () => {
    db.classes[0].exam_date = '2026-11-01';
    db.flashcards[0] = card({ stability: 100, last_reviewed_at: daysAgo(100), reps: 5 });
    const response = await review('user-a', 1, { grade: 'good', sessionId: SESSION });
    const days = (Date.parse(response.body.dueAt) - Date.parse(NOW)) / DAY;
    expect(days).toBeGreaterThan(100);
  });

  it.each([
    ['grade', { grade: 'perfect', sessionId: SESSION }],
    ['no grade', { sessionId: SESSION }],
    ['session id', { grade: 'good', sessionId: 'not-a-uuid' }],
    ['no session id', { grade: 'good' }],
    ['negative time', { grade: 'good', sessionId: SESSION, responseMs: -5 }],
    ['fractional time', { grade: 'good', sessionId: SESSION, responseMs: 1.5 }],
  ])('rejects a bad %s', async (_label, body) => {
    const response = await review('user-a', 1, body);
    expect(response.status).toBe(400);
    expect(db.flashcards[0].reps).toBe(3);
    expect(db.review_log).toHaveLength(0);
  });

  it('rejects a bad card id', async () => {
    expect((await review('user-a', 'abc', { grade: 'good', sessionId: SESSION })).status).toBe(400);
    expect((await review('user-a', 0, { grade: 'good', sessionId: SESSION })).status).toBe(400);
  });
});

describe('POST /api/flashcards/sets', () => {
  const build = (user: string, body: Row) => request(appAs(user)).post('/api/flashcards/sets').send(body);

  it('returns 404 for another users class and never calls the model', async () => {
    const foreign = await build('user-b', { classId: 10 });
    const missing = await build('user-b', { classId: 999 });
    expect(foreign.status).toBe(404);
    expect(foreign.body).toEqual(missing.body);
    expect(generateFlashcards).not.toHaveBeenCalled();
    expect(generateCardsFromText).not.toHaveBeenCalled();
    expect(indexNote).not.toHaveBeenCalled();
    expect(searchChunks).not.toHaveBeenCalled();
    expect(db.flashcards).toHaveLength(1);
  });

  it('makes new cards from the notes, saves them for the caller and sends back only id, front and back', async () => {
    db.flashcards = [];
    const response = await build('user-a', { classId: 10, prompt: 'chapter 4' });
    expect(response.status).toBe(200);
    expect(response.body.cards).toHaveLength(20);
    expect(response.body.sessionId).toMatch(/^[0-9a-f-]{36}$/);
    for (const item of response.body.cards) expect(Object.keys(item).sort()).toEqual(['back', 'front', 'id']);
    expect(generateCardsFromText).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ numCards: 20, focus: 'chapter 4' }));
    expect(db.flashcards).toHaveLength(20);
    expect(db.flashcards.every((row) => row.owner_id === 'user-a' && row.class_id === 10 && row.note_id === 1 && row.chunk_index === 0)).toBe(true);
    expect(db.flashcards[0]).toMatchObject({
      stability: 1, difficulty: 5, last_reviewed_at: new Date(NOW).toISOString(), due_at: daysAgo(-1),
    });
  });

  it('puts a card the student struggled with in the set instead of making a new one', async () => {
    db.flashcards = [card({ id: 7, front: 'Hard one', stability: 1, last_reviewed_at: daysAgo(30), due_at: daysAgo(29) })];
    const response = await build('user-a', { classId: 10 });
    expect(response.body.cards[0]).toEqual({ id: 7, front: 'Hard one', back: 'Back' });
    expect(response.body.cards).toHaveLength(20);
    expect(generateCardsFromText).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ numCards: 19, excludeFronts: ['Hard one'] }));
  });

  it('serves a card from an abandoned set before making new ones', async () => {
    // made yesterday in a set that was never opened, so it was never answered
    db.flashcards = [card({ id: 8, front: 'Unseen', reps: 0, stability: 1, last_reviewed_at: daysAgo(1), due_at: NOW })];
    const response = await build('user-a', { classId: 10 });
    expect(response.body.cards[0]).toEqual({ id: 8, front: 'Unseen', back: 'Back' });
    expect(response.body.cards).toHaveLength(20);
    expect(generateCardsFromText).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ numCards: 19 }));
  });

  it('never uses another users card, even one that carries this class id', async () => {
    db.flashcards = [card({ id: 66, owner_id: 'user-b', front: 'FOREIGN', stability: 1, last_reviewed_at: daysAgo(30) })];
    const response = await build('user-a', { classId: 10 });
    expect(response.status).toBe(200);
    expect(response.body.cards.some((item: Row) => item.front === 'FOREIGN')).toBe(false);
    expect(generateCardsFromText.mock.calls[0][1].excludeFronts).toEqual([]);
  });

  it('never makes cards from another users note, even one that carries this class id', async () => {
    db.flashcards = [];
    db.notes.push({ id: 3, class_id: 10, owner_id: 'user-b', file_type: 'application/pdf', extracted_text: 'z'.repeat(80_000) });
    const response = await build('user-a', { classId: 10 });
    expect(response.status).toBe(200);
    expect(generateCardsFromText).toHaveBeenCalledTimes(1);
    expect(sentText()).not.toContain('z'.repeat(40));
    expect(db.flashcards.every((row) => row.note_id === 1)).toBe(true);
  });

  it('follows the size in the request, kept between 10 and 40', async () => {
    db.flashcards = [];
    await build('user-a', { classId: 10, size: 12 });
    expect(generateCardsFromText.mock.calls[0][1].numCards).toBe(12);
    generateCardsFromText.mockClear();
    db.flashcards = [];
    await build('user-a', { classId: 10, size: 3 });
    expect(generateCardsFromText.mock.calls[0][1].numCards).toBe(10);
  });

  it('answers 409 when there is nothing to study', async () => {
    const response = await build('user-a', { classId: 30 });
    expect(response.status).toBe(409);
    expect(generateFlashcards).not.toHaveBeenCalled();
    expect(generateCardsFromText).not.toHaveBeenCalled();
  });

  it('answers 502 when the model fails and there is nothing to reuse', async () => {
    db.flashcards = [];
    generateCardsFromText.mockRejectedValue(Object.assign(new Error('signed https://x/y?token=secret'), { status: 500 }));
    const response = await build('user-a', { classId: 10 });
    expect(response.status).toBe(502);
    expect(JSON.stringify(response.body)).not.toContain('secret');
    expect(db.flashcards).toHaveLength(0);
  });

  it.each([
    ['class id', { classId: 'abc' }],
    ['no class id', {}],
    ['size', { classId: 10, size: 2.5 }],
    ['size of zero', { classId: 10, size: 0 }],
    ['prompt', { classId: 10, prompt: 'x'.repeat(501) }],
    ['prompt type', { classId: 10, prompt: 42 }],
  ])('rejects a bad %s', async (_label, body) => {
    const response = await build('user-a', body);
    expect(response.status).toBe(400);
    expect(generateFlashcards).not.toHaveBeenCalled();
    expect(generateCardsFromText).not.toHaveBeenCalled();
  });
});

describe('POST /api/flashcards/sets by passage', () => {
  const build = (user: string, body: Row) => request(appAs(user)).post('/api/flashcards/sets').send(body);

  it('never reads another users passages, even ones that carry this class id', async () => {
    db.flashcards = [];
    db.note_chunks = [
      chunkRow(),
      chunkRow({ note_id: 2, owner_id: 'user-b', content: passage('FOREIGN') }),
    ];
    const response = await build('user-a', { classId: 10, prompt: 'alpha' });
    expect(response.status).toBe(200);
    expect(sentText()).not.toContain('FOREIGN');
    expect(searchChunks).toHaveBeenCalledWith('user-a', 10, 'alpha', undefined, expect.any(Number));
    expect(indexNote).not.toHaveBeenCalled();
  });

  it('splits a note into passages the first time, for the caller only', async () => {
    db.flashcards = [];
    const response = await build('user-a', { classId: 10 });
    expect(response.status).toBe(200);
    expect(indexNote).toHaveBeenCalledTimes(1);
    expect(indexNote).toHaveBeenCalledWith({ id: 1, class_id: 10, owner_id: 'user-a', extracted_text: NOTE_TEXT });
  });

  it('still makes cards when saving the passages fails', async () => {
    db.flashcards = [];
    indexNote.mockRejectedValue(new Error('note_chunks is missing'));
    const response = await build('user-a', { classId: 10 });
    expect(response.status).toBe(200);
    expect(response.body.cards).toHaveLength(20);
  });

  it('records the passage each new card came from', async () => {
    db.flashcards = [];
    db.note_chunks = [chunkRow(), chunkRow({ chunk_index: 1, content: passage('Beta') })];
    generateCardsFromText.mockImplementation(async (_text: string, options: { numCards: number }) => ({
      usable: Array.from({ length: options.numCards }, (_, i) => ({ front: `Q${i}`, back: `A${i}`, evidence: i % 2 ? 'beta fact' : 'Alpha fact.' })),
    }));
    await build('user-a', { classId: 10, size: 6 });
    expect(db.flashcards.map((row) => row.chunk_index)).toEqual([0, 1, 0, 1, 0, 1]);
  });

  it('only sends passages that still have cards to give', async () => {
    db.note_chunks = [chunkRow(), chunkRow({ chunk_index: 1, content: passage('Beta') })];
    db.flashcards = [1, 2, 3].map((id) => card({ id, chunk_index: 0, reps: 2, last_reviewed_at: NOW, due_at: daysAgo(-30), stability: 60 }));
    await build('user-a', { classId: 10, size: 10 });
    expect(sentText()).toContain('Beta fact.');
    expect(sentText()).not.toContain('Alpha fact.');
  });

  it('makes new cards only from passages that match the prompt', async () => {
    db.flashcards = [];
    db.note_chunks = [chunkRow(), chunkRow({ chunk_index: 1, content: passage('Beta') })];
    searchChunks.mockResolvedValue([{ id: 9, noteId: 1, chunkIndex: 1, content: passage('Beta'), score: 1 }]);
    await build('user-a', { classId: 10, prompt: 'beta' });
    expect(sentText()).toContain('Beta fact.');
    expect(sentText()).not.toContain('Alpha fact.');
  });

  it('uses every passage when nothing matches the prompt', async () => {
    db.flashcards = [];
    db.note_chunks = [chunkRow(), chunkRow({ chunk_index: 1, content: passage('Beta') })];
    await build('user-a', { classId: 10, prompt: 'gamma' });
    expect(sentText()).toContain('Alpha fact.');
    expect(sentText()).toContain('Beta fact.');
  });

  it('makes cards from an image note as a whole, with no passage', async () => {
    db.flashcards = [];
    db.notes = [{ id: 5, class_id: 10, owner_id: 'user-a', file_type: 'image/png', extracted_text: null }];
    const response = await build('user-a', { classId: 10 });
    expect(response.status).toBe(200);
    expect(generateFlashcards).toHaveBeenCalledWith(10, 'user-a', expect.objectContaining({ noteId: 5, numCards: 5 }));
    expect(generateCardsFromText).not.toHaveBeenCalled();
    expect(db.flashcards.every((row) => row.note_id === 5 && row.chunk_index === null)).toBe(true);
  });
});
