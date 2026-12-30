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
let failNext: { mode: 'update' | 'insert' | 'delete'; table: string } | null = null;   // the next matching write fails once

// A fake Supabase query builder over in-memory tables. If an owner filter is missing,
// a test fails because another users row comes back or changes. review_log enforces the
// unique index on (flashcard_id, session_id) where counted.
function queryBuilder(table: string) {
  const filters: [string, unknown][] = [];
  const memberOf: [string, unknown[]][] = [];
  let sortBy: { column: string; ascending: boolean } | null = null;
  let maxRows = Infinity;
  let mode: 'select' | 'update' | 'insert' | 'delete' = 'select';
  let patch: Row = {};
  let payload: Row[] = [];
  let columns = '*';
  let wantRows = false;
  const matches = () => db[table].filter((row) => filters.every(([column, value]) => String(row[column]) === String(value))
    && memberOf.every(([column, values]) => values.some((value) => String(row[column]) === String(value))));
  const project = (row: Row) => columns === '*'
    ? { ...row }
    : Object.fromEntries(columns.split(',').map((c) => c.trim()).map((c) => [c, row[c]]));
  const run = (): { data: Row[] | null; error: { code: string; message: string } | null; count?: number } => {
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
    if (mode === 'delete') {
      const gone = matches();
      db[table] = db[table].filter((row) => !gone.includes(row));
      return { data: null, error: null, count: gone.length };
    }
    if (mode === 'update') {
      beforeUpdate?.();
      beforeUpdate = null;
      const hit = matches();
      hit.forEach((row) => Object.assign(row, patch));
      return { data: wantRows ? hit.map(project) : null, error: null };
    }
    const found = matches();
    if (sortBy) {
      const { column, ascending } = sortBy;
      found.sort((a, b) => (a[column] < b[column] ? -1 : a[column] > b[column] ? 1 : 0) * (ascending ? 1 : -1));
    }
    return { data: found.slice(0, maxRows).map(project), error: null };
  };
  const builder: any = {
    select(selected: string) { columns = selected; wantRows = true; return builder; },
    update(values: Row) { mode = 'update'; patch = values; return builder; },
    delete() { mode = 'delete'; return builder; },
    insert(values: Row | Row[]) { mode = 'insert'; payload = Array.isArray(values) ? values : [values]; return builder; },
    eq(column: string, value: unknown) { filters.push([column, value]); return builder; },
    in(column: string, values: unknown[]) { memberOf.push([column, values]); return builder; },
    order(column: string, options?: { ascending?: boolean }) { sortBy ??= { column, ascending: options?.ascending ?? true }; return builder; },
    limit(count: number) { maxRows = count; return builder; },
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
vi.mock('../services/openai.js', () => ({ generateFlashcards, generateCardsFromText }));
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
const asked = (): number => generateCardsFromText.mock.calls.reduce((sum, [, options]) => sum + options.numCards, 0);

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
    flashcard_sets: [],
    flashcard_set_cards: [],
  };
  generateFlashcards.mockReset();
  generateFlashcards.mockImplementation(async (_classId: number, _ownerId: string, options: { numCards: number }) =>
    Array.from({ length: options.numCards }, (_, i) => ({ front: `Q${i}`, back: `A${i}` })));
  generateCardsFromText.mockReset();
  let written = 0;   // every question is different, as a real model's would be across calls
  generateCardsFromText.mockImplementation(async (text: string, options: { numCards: number }) => ({
    usable: Array.from({ length: options.numCards }, () => ({ front: `Term${++written} defined`, back: `A${written}`, evidence: text.slice(0, 40) })),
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
    expect(asked()).toBe(20);
    for (const [, options] of generateCardsFromText.mock.calls) expect(options.focus).toBe('chapter 4');
    expect(db.flashcards).toHaveLength(20);
    expect(db.flashcards.every((row) => row.owner_id === 'user-a' && row.class_id === 10 && row.note_id === 1 && typeof row.chunk_index === 'number')).toBe(true);
    expect(db.flashcards[0]).toMatchObject({
      stability: 1, difficulty: 5, last_reviewed_at: new Date(NOW).toISOString(), due_at: daysAgo(-1),
    });
  });

  it('remembers the set under its session id, with its cards in order', async () => {
    db.flashcards = [];
    const response = await build('user-a', { classId: 10, prompt: 'chapter 4' });
    expect(db.flashcard_sets).toEqual([{ id: response.body.sessionId, owner_id: 'user-a', class_id: 10, prompt: 'chapter 4' }]);
    expect(db.flashcard_set_cards.map((row) => [row.set_id, row.owner_id, row.position, row.flashcard_id]))
      .toEqual(response.body.cards.map((item: Row, position: number) => [response.body.sessionId, 'user-a', position, item.id]));
  });

  it('still gives the student the set when it cannot be remembered', async () => {
    db.flashcards = [];
    failNext = { mode: 'insert', table: 'flashcard_sets' };
    const response = await build('user-a', { classId: 10 });
    expect(response.status).toBe(200);
    expect(response.body.cards).toHaveLength(20);
    expect(db.flashcard_sets).toHaveLength(0);
    expect(db.flashcard_set_cards).toHaveLength(0);
  });

  it('puts a card the student struggled with in the set instead of making a new one', async () => {
    db.flashcards = [card({ id: 7, front: 'Hard one', stability: 1, last_reviewed_at: daysAgo(30), due_at: daysAgo(29) })];
    const response = await build('user-a', { classId: 10 });
    expect(response.body.cards[0]).toEqual({ id: 7, front: 'Hard one', back: 'Back' });
    expect(response.body.cards).toHaveLength(20);
    expect(asked()).toBe(19);
    for (const [, options] of generateCardsFromText.mock.calls) expect(options.excludeFronts).toEqual(['Hard one']);
  });

  it('serves a card from an abandoned set before making new ones', async () => {
    // made yesterday in a set that was never opened, so it was never answered
    db.flashcards = [card({ id: 8, front: 'Unseen', reps: 0, stability: 1, last_reviewed_at: daysAgo(1), due_at: NOW })];
    const response = await build('user-a', { classId: 10 });
    expect(response.body.cards[0]).toEqual({ id: 8, front: 'Unseen', back: 'Back' });
    expect(response.body.cards).toHaveLength(20);
    expect(asked()).toBe(19);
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
    for (const [text] of generateCardsFromText.mock.calls) expect(text).not.toContain('z'.repeat(40));
    expect(db.flashcards.every((row) => row.note_id === 1)).toBe(true);
  });

  it('follows the size in the request, kept between 10 and 40', async () => {
    db.flashcards = [];
    await build('user-a', { classId: 10, size: 12 });
    expect(asked()).toBe(12);
    generateCardsFromText.mockClear();
    db.flashcards = [];
    await build('user-a', { classId: 10, size: 3 });
    expect(asked()).toBe(10);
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
    expect(response.body.error).toBe('The AI service had a problem. Try again in a moment.');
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
    const response = await build('user-a', { classId: 10, prompt: 'alpha', size: 10 });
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
    await build('user-a', { classId: 10 });
    expect(db.flashcards.map((row) => row.chunk_index)).toEqual([0, 1, 0, 1, 0, 1]);
  });

  it('only sends passages that still have cards to give', async () => {
    db.note_chunks = [chunkRow(), chunkRow({ chunk_index: 1, content: passage('Beta') })];
    db.flashcards = [1, 2, 3].map((id) => card({ id, chunk_index: 0, reps: 2, last_reviewed_at: NOW, due_at: daysAgo(-30), stability: 60 }));
    await build('user-a', { classId: 10 });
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

  it('says why in the log when the model answers but no card survives, without logging card text', async () => {
    db.flashcards = [];
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    generateCardsFromText.mockResolvedValue({ usable: [], requested: 20, ungrounded: 17, unseenContext: 2, repeated: 1, rejected: [{ front: 'PRIVATE QUESTION' }] });
    const response = await build('user-a', { classId: 10 });
    expect(response.status).toBe(502);
    expect(response.body.error).toContain('did not match your sources');
    expect(logged).toHaveBeenCalledWith('Flashcard generation kept no cards:', { requested: 20, ungrounded: 17, unseenContext: 2, repeated: 1 });
    expect(JSON.stringify(logged.mock.calls)).not.toContain('PRIVATE QUESTION');
    logged.mockRestore();
  });

  it.each([
    ['questions about numbered exercises', { ungrounded: 2, unseenContext: 15, repeated: 1 }, 'numbered exercises or figures'],
    ['cards the student already has', { ungrounded: 1, unseenContext: 2, repeated: 17 }, 'cards you already have'],
    ['quotes that are not in the notes', { ungrounded: 14, unseenContext: 3, repeated: 3 }, 'did not match your sources'],
  ])('tells the student when the empty set was because of %s', async (_label, counts, words) => {
    db.flashcards = [];
    vi.spyOn(console, 'error').mockImplementation(() => {});
    generateCardsFromText.mockResolvedValue({ usable: [], requested: 20, ...counts, rejected: [] });
    const response = await build('user-a', { classId: 10 });
    expect(response.status).toBe(502);
    expect(response.body.error).toContain(words);
    vi.restoreAllMocks();
  });

  describe('a scanned PDF, whose only text is page markers', () => {
    const MARKERS = '-- 1 of 2 -- -- 2 of 2 --';
    beforeEach(() => {
      db.flashcards = [];
      db.notes = [{ id: 6, class_id: 10, owner_id: 'user-a', file_type: 'application/pdf', extracted_text: MARKERS }];
    });

    it('is read by OCR as a whole note, never offered to the model as a passage', async () => {
      db.note_chunks = [chunkRow({ note_id: 6, content: MARKERS })];
      const response = await build('user-a', { classId: 10 });
      expect(response.status).toBe(200);
      expect(generateCardsFromText).not.toHaveBeenCalled();
      expect(generateFlashcards).toHaveBeenCalledWith(10, 'user-a', expect.objectContaining({ noteId: 6, numCards: 10 }));
      expect(indexNote).not.toHaveBeenCalled();
      expect(db.flashcards.every((row) => row.note_id === 6 && row.chunk_index === null)).toBe(true);
    });

    it('does not use the old passages of a note whose text was cleared, so it is read again', async () => {
      db.note_chunks = [chunkRow({ note_id: 6, content: passage('STALE') })];
      const response = await build('user-a', { classId: 10 });
      expect(response.status).toBe(200);
      expect(generateCardsFromText).not.toHaveBeenCalled();
      expect(generateFlashcards).toHaveBeenCalledWith(10, 'user-a', expect.objectContaining({ noteId: 6 }));
    });

    it('is split into passages again once OCR has saved its text, replacing the marker chunk', async () => {
      db.notes[0].extracted_text = NOTE_TEXT;
      db.note_chunks = [chunkRow({ note_id: 6, content: MARKERS })];
      const response = await build('user-a', { classId: 10 });
      expect(response.status).toBe(200);
      expect(indexNote).toHaveBeenCalledWith({ id: 6, class_id: 10, owner_id: 'user-a', extracted_text: NOTE_TEXT });
      expect(generateFlashcards).not.toHaveBeenCalled();
      expect(sentText()).not.toContain(MARKERS);
      expect(sentText()).toContain('Fact number');
    });
  });

  it('makes cards from an image note as a whole, with no passage', async () => {
    db.flashcards = [];
    db.notes = [{ id: 5, class_id: 10, owner_id: 'user-a', file_type: 'image/png', extracted_text: null }];
    const response = await build('user-a', { classId: 10 });
    expect(response.status).toBe(200);
    expect(generateFlashcards).toHaveBeenCalledWith(10, 'user-a', expect.objectContaining({ noteId: 5, numCards: 10 }));
    expect(generateCardsFromText).not.toHaveBeenCalled();
    expect(db.flashcards.every((row) => row.note_id === 5 && row.chunk_index === null)).toBe(true);
  });
});

describe('POST /api/flashcards/sets when the student asks for a size', () => {
  const smallNote = (chars: number) => ({
    id: 1, class_id: 10, owner_id: 'user-a', file_type: 'application/pdf',
    extracted_text: Array.from({ length: 200 }, (_, i) => `Fact ${i} about cells.`).join(' ').slice(0, chars),
  });
  const build = (user: string, body: Row) => request(appAs(user)).post('/api/flashcards/sets').send(body);
  beforeEach(() => { db.flashcards = []; });

  it('asks for the cards the student wanted from one small source, not the 3 that 800 characters apiece would allow', async () => {
    db.notes = [smallNote(2_000)];
    const response = await build('user-a', { classId: 10, size: 11 });
    expect(response.status).toBe(200);
    expect(generateCardsFromText.mock.calls[0][1].numCards).toBe(11);
    expect(db.flashcards).toHaveLength(11);
  });

  it('leaves the size alone when the student gave none, so Auto still follows the content', async () => {
    db.notes = [smallNote(2_000)];
    await build('user-a', { classId: 10 });
    expect(generateCardsFromText.mock.calls[0][1].numCards).toBe(3);
  });

  it('never asks for more cards than the source has room for, so a short note cannot be padded', async () => {
    db.notes = [smallNote(300)];
    await build('user-a', { classId: 10, size: 40 });
    expect(generateCardsFromText.mock.calls[0][1].numCards).toBe(2);
  });

  it('counts the cards already made from a passage against what it can still give', async () => {
    db.notes = [smallNote(2_000)];
    db.flashcards = [1, 2, 3, 4].map((id) => card({ id, chunk_index: null, reps: 2, last_reviewed_at: NOW, due_at: daysAgo(-30), stability: 60 }));
    await build('user-a', { classId: 10, size: 11 });
    expect(generateCardsFromText.mock.calls[0][1].numCards).toBeLessThanOrEqual(10);
  });

  it('asks for the requested number from an unread scan too, up to the largest set', async () => {
    db.notes = [{ id: 5, class_id: 10, owner_id: 'user-a', file_type: 'image/png', extracted_text: null }];
    await build('user-a', { classId: 10, size: 14 });
    expect(generateFlashcards).toHaveBeenCalledWith(10, 'user-a', expect.objectContaining({ noteId: 5, numCards: 14 }));
  });

  it('keeps the old guess for an unread scan when the student gave no size', async () => {
    db.notes = [{ id: 5, class_id: 10, owner_id: 'user-a', file_type: 'image/png', extracted_text: null }];
    await build('user-a', { classId: 10 });
    expect(generateFlashcards).toHaveBeenCalledWith(10, 'user-a', expect.objectContaining({ noteId: 5, numCards: 10 }));
  });
});

let counterForDrops = 0;
describe('POST /api/flashcards/sets from a long source', () => {
  const build = (user: string, body: Row) => request(appAs(user)).post('/api/flashcards/sets').send(body);
  const MANY = 12;
  beforeEach(() => {
    db.flashcards = [];
    db.note_chunks = Array.from({ length: MANY }, (_, i) => chunkRow({ chunk_index: i, content: passage(`Topic${i}`) }));
    let counter = 0;
    generateCardsFromText.mockImplementation(async (text: string, options: { numCards: number }) => ({
      usable: Array.from({ length: options.numCards }, () => ({ front: `Term${++counter} defined`, back: 'Answer', evidence: text.slice(0, 40) })),
      requested: options.numCards, ungrounded: 0, unseenContext: 0, repeated: 0, rejected: [],
    }));
  });

  it('rejects a size above the largest set instead of quietly shrinking it, and never calls the model', async () => {
    const response = await build('user-a', { classId: 10, size: 41 });
    expect(response.status).toBe(400);
    expect(response.body.error).toMatch(/too many/i);
    expect(response.body.error).toContain('40');
    expect(generateCardsFromText).not.toHaveBeenCalled();
    expect((await build('user-a', { classId: 10, size: 40 })).status).toBe(200);
  });

  it('writes a large set in several small calls, so no call carries the whole source or more than a few cards', async () => {
    const response = await build('user-a', { classId: 10, size: 30 });
    expect(response.status).toBe(200);
    expect(response.body.cards).toHaveLength(30);
    expect(generateCardsFromText.mock.calls.length).toBeGreaterThanOrEqual(3);
    for (const [text, options] of generateCardsFromText.mock.calls) {
      expect(text.length).toBeLessThanOrEqual(12_000);
      expect(options.numCards).toBeLessThanOrEqual(10);
    }
    expect(generateCardsFromText.mock.calls.reduce((sum, [, options]) => sum + options.numCards, 0)).toBe(30);
  });

  it('asks each call for a few spare cards, to cover the ones the checks will reject', async () => {
    await build('user-a', { classId: 10, size: 30 });
    for (const [, options] of generateCardsFromText.mock.calls) expect(options.spareCards).toBeGreaterThanOrEqual(2);
  });

  it('keeps the cards from the other calls when one call fails', async () => {
    let call = 0;
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    const original = generateCardsFromText.getMockImplementation()!;
    generateCardsFromText.mockImplementation(async (text: string, options: { numCards: number }) => {
      if (++call === 2) throw new Error('model down');
      return original(text, options);
    });
    const response = await build('user-a', { classId: 10, size: 30 });
    logged.mockRestore();
    expect(response.status).toBe(200);
    expect(response.body.cards.length).toBeGreaterThan(0);
    expect(response.body.cards.length).toBeLessThan(30);
    expect(response.body.notice).toMatch(/fewer/i);
  });

  it('drops a card whose question another call already wrote', async () => {
    generateCardsFromText.mockImplementation(async (text: string, options: { numCards: number }) => ({
      usable: Array.from({ length: options.numCards }, (_, i) => ({ front: i === 0 ? 'What is the topic?' : `Term${++counterForDrops} defined`, back: 'Answer', evidence: text.slice(0, 40) })),
      requested: options.numCards, ungrounded: 0, unseenContext: 0, repeated: 0, rejected: [],
    }));
    const response = await build('user-a', { classId: 10, size: 30 });
    const fronts = response.body.cards.map((c: { front: string }) => c.front);
    expect(fronts.filter((front: string) => front === 'What is the topic?')).toHaveLength(1);
  });

  it('drops a question another note in the class already has, as when the same file is uploaded twice', async () => {
    db.notes.push({ id: 9, class_id: 10, owner_id: 'user-a', file_type: 'application/pdf', extracted_text: NOTE_TEXT });
    db.note_chunks = [
      ...Array.from({ length: 6 }, (_, i) => chunkRow({ chunk_index: i, content: passage(`Same${i}`) })),
      ...Array.from({ length: 6 }, (_, i) => chunkRow({ note_id: 9, chunk_index: i, content: passage(`Same${i}`) })),
    ];
    // both copies read the same, so they ask the same questions
    generateCardsFromText.mockImplementation(async (text: string, options: { numCards: number }) => ({
      usable: Array.from({ length: options.numCards }, (_, i) => ({ front: `${text.slice(0, 5)} detail${i} defined`, back: 'Answer', evidence: text.slice(0, 40) })),
      requested: options.numCards, ungrounded: 0, unseenContext: 0, repeated: 0, rejected: [],
    }));
    const response = await build('user-a', { classId: 10, size: 20 });
    const fronts = response.body.cards.map((c: { front: string }) => c.front);
    expect(new Set(fronts).size).toBe(fronts.length);
  });

  it('tries once more for the cards the checks rejected, and asks the model not to repeat the ones it already has', async () => {
    const original = generateCardsFromText.getMockImplementation()!;
    // the first round loses half of what it writes, the second round (which sends fronts to avoid) loses nothing
    generateCardsFromText.mockImplementation(async (text: string, options: { numCards: number; excludeFronts?: string[] }) => {
      const result = await original(text, options);
      return options.excludeFronts?.length ? result : { ...result, usable: result.usable.slice(0, Math.floor(options.numCards / 2)) };
    });
    const response = await build('user-a', { classId: 10, size: 30 });
    expect(response.status).toBe(200);
    expect(response.body.cards).toHaveLength(30);
    expect(response.body.notice).toBeUndefined();
    const second = generateCardsFromText.mock.calls.filter(([, options]) => options.excludeFronts?.length);
    expect(second.length).toBeGreaterThan(0);
    expect(second[0][1].excludeFronts[0]).toMatch(/defined$/);
  });

  it('does not try again when the model calls themselves are failing', async () => {
    generateCardsFromText.mockRejectedValue(new Error('down'));
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    const response = await build('user-a', { classId: 10, size: 30 });
    logged.mockRestore();
    expect(response.status).toBe(502);
    expect(response.body.error).toMatch(/AI service had a problem/);
    const batches = generateCardsFromText.mock.calls.length;
    expect(batches).toBeLessThanOrEqual(6);
  });

  it('says so when the checks left fewer new cards than were planned, and says nothing when the set is full', async () => {
    const full = await build('user-a', { classId: 10, size: 30 });
    expect(full.body.notice).toBeUndefined();

    db.flashcards = [];
    const original = generateCardsFromText.getMockImplementation()!;
    // always loses 30%, so the retry cannot close the gap
    generateCardsFromText.mockImplementation(async (text: string, options: { numCards: number }) => {
      const result = await original(text, options);
      return { ...result, usable: result.usable.slice(0, Math.floor(options.numCards * 0.7)) };
    });
    const short = await build('user-a', { classId: 10, size: 30 });
    expect(short.status).toBe(200);
    expect(short.body.cards.length).toBeLessThan(30);
    expect(short.body.notice).toMatch(/did not match your sources/);
  });

  describe('when a set would have fewer than 10 cards', () => {
    it('says there is not enough content, and keeps what was written for next time', async () => {
      db.note_chunks = [chunkRow({ chunk_index: 0, content: passage('Alpha').slice(0, 300) })];
      const response = await build('user-a', { classId: 10 });
      expect(response.status).toBe(409);
      expect(response.body.error).toMatch(/not enough content/i);
      expect(response.body.error).toContain('at least 10');
      expect(db.flashcards.length).toBeGreaterThan(0);
    });

    it('serves what was kept the next time, ahead of new cards', async () => {
      db.note_chunks = [chunkRow({ chunk_index: 0, content: passage('Alpha').slice(0, 300) })];
      await build('user-a', { classId: 10 });
      const kept = db.flashcards.length;
      db.note_chunks = [chunkRow({ chunk_index: 0, content: passage('Alpha').slice(0, 300) }), ...Array.from({ length: 6 }, (_, i) => chunkRow({ chunk_index: i + 1, content: passage(`More${i}`) }))];
      const second = await build('user-a', { classId: 10, size: 10 });
      expect(second.status).toBe(200);
      expect(second.body.cards.length).toBeGreaterThanOrEqual(10);
      expect(second.body.cards.slice(0, kept).every((c: { id: number }) => c.id > 1000)).toBe(true);
    });

    it('blames the prompt, not the sources, when the prompt narrowed the material', async () => {
      db.note_chunks = [chunkRow(), chunkRow({ chunk_index: 1, content: passage('Beta') })];
      searchChunks.mockResolvedValue([{ id: 9, noteId: 1, chunkIndex: 1, content: passage('Beta'), score: 1 }]);
      const response = await build('user-a', { classId: 10, prompt: 'beta' });
      expect(response.status).toBe(409);
      expect(response.body.error).toMatch(/matches that prompt/);
    });

    it('says the AI fell short, not that content is missing, when the checks rejected the cards', async () => {
      generateCardsFromText.mockImplementation(async (text: string, options: { numCards: number }) => ({
        usable: [{ front: 'Only one defined', back: 'Answer', evidence: text.slice(0, 40) }],
        requested: options.numCards, ungrounded: options.numCards - 1, unseenContext: 0, repeated: 0, rejected: [],
      }));
      const response = await build('user-a', { classId: 10, size: 30 });
      expect(response.status).toBe(502);
      expect(response.body.error).toMatch(/could only write/);
      expect(response.body.error).toMatch(/try again/);
    });

    it('builds a set of exactly 10 when the sources can support it', async () => {
      const response = await build('user-a', { classId: 10, size: 10 });
      expect(response.status).toBe(200);
      expect(response.body.cards).toHaveLength(10);
    });
  });
});

const SET_A = '11111111-1111-4111-8111-111111111111';
const SET_B = '22222222-2222-4222-8222-222222222222';
const SET_FOREIGN = '33333333-3333-4333-8333-333333333333';
const setRow = (id: string, over: Row = {}): Row => ({ id, owner_id: 'user-a', class_id: 10, prompt: null, created_at: NOW, ...over });
const member = (set_id: string, flashcard_id: number, position: number, over: Row = {}): Row => ({ set_id, flashcard_id, position, owner_id: 'user-a', ...over });
const answer = (id: number, session_id: string, flashcard_id: number, grade: string, counted = true, over: Row = {}): Row =>
  ({ id, owner_id: 'user-a', session_id, flashcard_id, grade, counted, ...over });

describe('GET /api/flashcards/class/:classId/sets', () => {
  const list = (user: string, classId: number | string) => request(appAs(user)).get(`/api/flashcards/class/${classId}/sets`);

  it('returns 404 for another users class, the same as a missing one', async () => {
    db.flashcard_sets = [setRow(SET_A)];
    const foreign = await list('user-b', 10);
    const missing = await list('user-b', 999);
    expect(foreign.status).toBe(404);
    expect(foreign.body).toEqual(missing.body);
  });

  it('rejects a malformed class id', async () => {
    expect((await list('user-a', 'abc')).status).toBe(400);
  });

  it('lists the newest set first with how many cards it has and how many were answered', async () => {
    db.flashcards = [card({ id: 1 }), card({ id: 2 }), card({ id: 3 })];
    db.flashcard_sets = [
      setRow(SET_A, { created_at: daysAgo(2), prompt: 'chapter 4' }),
      setRow(SET_B, { created_at: daysAgo(1) }),
    ];
    db.flashcard_set_cards = [member(SET_A, 1, 0), member(SET_A, 2, 1), member(SET_B, 3, 0)];
    db.review_log = [
      answer(1, SET_A, 1, 'again'),
      answer(2, SET_A, 1, 'good', false),   // a card coming back is still one answered card
      answer(3, SET_A, 2, 'easy'),
    ];
    const response = await list('user-a', 10);
    expect(response.status).toBe(200);
    expect(response.body.sets).toEqual([
      { id: SET_B, prompt: null, createdAt: daysAgo(1), size: 1, answered: 0 },
      { id: SET_A, prompt: 'chapter 4', createdAt: daysAgo(2), size: 2, answered: 2 },
    ]);
  });

  it('shows only the ten newest sets', async () => {
    db.flashcard_sets = Array.from({ length: 12 }, (_, i) => setRow(`00000000-0000-4000-8000-0000000000${String(i).padStart(2, '0')}`, { created_at: daysAgo(12 - i) }));
    db.flashcard_set_cards = db.flashcard_sets.map((set) => member(set.id, 1, 0));
    const response = await list('user-a', 10);
    expect(response.body.sets).toHaveLength(10);
    expect(response.body.sets[0].id).toBe('00000000-0000-4000-8000-000000000011');
  });

  it('never lists another users sets or another class, and skips a set whose cards are gone', async () => {
    db.flashcard_sets = [
      setRow(SET_A),
      setRow(SET_FOREIGN, { owner_id: 'user-b', class_id: 10 }),
      setRow(SET_B, { class_id: 30 }),
      setRow('44444444-4444-4444-8444-444444444444'),
    ];
    db.flashcard_set_cards = [
      member(SET_A, 1, 0), member(SET_FOREIGN, 1, 0, { owner_id: 'user-b' }), member(SET_B, 1, 0),
    ];
    const response = await list('user-a', 10);
    expect(response.body.sets.map((set: Row) => set.id)).toEqual([SET_A]);
  });
});

describe('GET /api/flashcards/class/:classId/sets/:setId', () => {
  const open = (user: string, classId: number | string, setId: string) =>
    request(appAs(user)).get(`/api/flashcards/class/${classId}/sets/${setId}`);

  it('returns 404 for another users set, the same as a missing one', async () => {
    db.flashcard_sets = [setRow(SET_A)];
    db.flashcard_set_cards = [member(SET_A, 1, 0)];
    const foreign = await open('user-b', 20, SET_A);
    const foreignInOwnersClass = await open('user-b', 10, SET_A);
    const missing = await open('user-b', 20, SET_B);
    expect(foreign.status).toBe(404);
    expect(foreignInOwnersClass.status).toBe(404);
    expect(foreign.body).toEqual(missing.body);
    expect(foreignInOwnersClass.body).toEqual(missing.body);
  });

  it('returns 404 when the set belongs to a different class of the same user', async () => {
    db.flashcard_sets = [setRow(SET_A)];
    expect((await open('user-a', 30, SET_A)).status).toBe(404);
  });

  it('rejects a malformed id', async () => {
    expect((await open('user-a', 10, 'not-a-uuid')).status).toBe(400);
    expect((await open('user-a', 'abc', SET_A)).status).toBe(400);
  });

  it('returns the cards in set order, each with every answer given to it in this set and no other set', async () => {
    db.flashcards = [card({ id: 1, front: 'F1', back: 'B1' }), card({ id: 2, front: 'F2', back: 'B2' }), card({ id: 3, front: 'F3', back: 'B3' })];
    db.flashcard_sets = [setRow(SET_A, { prompt: 'limits' })];
    db.flashcard_set_cards = [member(SET_A, 3, 0), member(SET_A, 1, 2), member(SET_A, 2, 1)];
    db.review_log = [
      answer(1, SET_A, 1, 'again'),
      answer(2, SET_A, 1, 'again', false),
      answer(3, SET_A, 1, 'good', false),
      answer(4, SET_A, 2, 'hard'),
      answer(5, OTHER_SESSION, 3, 'easy'),
      answer(6, SET_A, 3, 'easy', true, { owner_id: 'user-b' }),
    ];
    const response = await open('user-a', 10, SET_A);
    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      id: SET_A, prompt: 'limits', createdAt: NOW,
      cards: [
        { id: 3, front: 'F3', back: 'B3', answers: [] },
        { id: 2, front: 'F2', back: 'B2', answers: ['hard'] },
        { id: 1, front: 'F1', back: 'B1', answers: ['again', 'again', 'good'] },
      ],
    });
  });

  it('leaves out a card that no longer exists', async () => {
    db.flashcards = [card({ id: 1 })];
    db.flashcard_sets = [setRow(SET_A)];
    db.flashcard_set_cards = [member(SET_A, 1, 0), member(SET_A, 99, 1)];
    const response = await open('user-a', 10, SET_A);
    expect(response.body.cards.map((item: Row) => item.id)).toEqual([1]);
  });
});

describe('DELETE /api/flashcards/class/:classId (reset)', () => {
  const reset = (user: string, classId: number | string) => request(appAs(user)).delete(`/api/flashcards/class/${classId}`);

  it('returns 404 for another users class, the same as a missing one, and deletes nothing', async () => {
    const foreign = await reset('user-b', 10);
    const missing = await reset('user-b', 999);
    expect(foreign.status).toBe(404);
    expect(foreign.body).toEqual(missing.body);
    expect(db.flashcards).toHaveLength(1);
  });

  it('deletes only the callers cards in that class, even when another user has a card with the same class id', async () => {
    db.flashcards = [
      card({ id: 1 }), card({ id: 2, reps: 0 }),
      card({ id: 3, class_id: 30 }),
      card({ id: 4, owner_id: 'user-b', class_id: 10 }),
    ];
    const response = await reset('user-a', 10);
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ deleted: 2 });
    expect(db.flashcards.map((row) => row.id)).toEqual([3, 4]);
  });

  it('keeps the review history, which the scheduler numbers are fitted on', async () => {
    db.review_log = [{ id: 1, owner_id: 'user-a', flashcard_id: 1, session_id: SESSION, grade: 'good', counted: true }];
    await reset('user-a', 10);
    expect(db.review_log).toHaveLength(1);
  });

  it('forgets the earlier sets of that class and keeps other classes and other users', async () => {
    db.flashcard_sets = [setRow(SET_A), setRow(SET_B, { class_id: 30 }), setRow(SET_FOREIGN, { owner_id: 'user-b' })];
    await reset('user-a', 10);
    expect(db.flashcard_sets.map((set) => set.id)).toEqual([SET_B, SET_FOREIGN]);
  });

  it('still resets the cards when the sets cannot be cleared', async () => {
    failNext = { mode: 'delete', table: 'flashcard_sets' };
    const response = await reset('user-a', 10);
    expect(response.status).toBe(200);
    expect(db.flashcards).toHaveLength(0);
  });

  it('answers with zero when there is nothing to delete', async () => {
    db.flashcards = [];
    const response = await reset('user-a', 10);
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ deleted: 0 });
  });

  it('rejects a malformed class id before touching the database', async () => {
    expect((await reset('user-a', 'abc')).status).toBe(400);
    expect((await reset('user-a', 0)).status).toBe(400);
    expect(db.flashcards).toHaveLength(1);
  });

  it('means the next set is made entirely from new cards, with none of the old ones coming back', async () => {
    db.flashcards = [card({ id: 8, front: 'Old unseen', reps: 0, stability: 1, last_reviewed_at: daysAgo(1) })];
    await reset('user-a', 10);
    const response = await request(appAs('user-a')).post('/api/flashcards/sets').send({ classId: 10 });
    expect(response.status).toBe(200);
    expect(response.body.cards.some((item: Row) => item.front === 'Old unseen')).toBe(false);
    expect(asked()).toBe(20);
    for (const [, options] of generateCardsFromText.mock.calls) expect(options.excludeFronts).toEqual([]);
  });
});
