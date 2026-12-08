import express from 'express';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';

type Row = Record<string, unknown>;

const tables: Record<string, Row[]> = { classes: [], assignments: [] };
let nextId = 100;

function seed() {
  tables.classes = [
    { id: 10, owner_id: 'user-a', name: 'Databases' },
    { id: 20, owner_id: 'user-b', name: 'Biology' },
  ];
  tables.assignments = [
    { id: 1, owner_id: 'user-a', class_id: 10, title: 'Homework 3', due_date: '2026-12-10', done: false, created_at: '2026-12-01T00:00:00Z' },
    { id: 2, owner_id: 'user-a', class_id: 10, title: 'ER diagram', due_date: '2026-12-05', done: true, created_at: '2026-12-02T00:00:00Z' },
    { id: 3, owner_id: 'user-b', class_id: 20, title: 'Lab report', due_date: '2026-12-08', done: false, created_at: '2026-12-03T00:00:00Z' },
  ];
}

// A fake Supabase query builder over in-memory tables. Mutations only touch rows that match every
// filter, so a missing owner filter shows up as a test failure instead of a silent cross-user write.
function queryBuilder(table: string) {
  const filters: [string, unknown][] = [];
  const orders: string[] = [];
  let mode: 'select' | 'insert' | 'update' | 'delete' = 'select';
  let columns = '*';
  let payload: Row = {};

  const matching = () => tables[table].filter((row) => filters.every(([column, value]) => String(row[column]) === String(value)));
  const project = (row: Row) => columns === '*'
    ? row
    : Object.fromEntries(columns.split(',').map((c) => c.trim()).map((c) => [c, row[c]]));

  // run the operation once, at the point the caller awaits a result
  const run = () => {
    if (mode === 'insert') {
      const row = { id: nextId++, done: false, created_at: '2026-12-06T00:00:00Z', ...payload };
      tables[table].push(row);
      return [row];
    }
    const rows = matching();
    if (mode === 'update') rows.forEach((row) => Object.assign(row, payload));
    if (mode === 'delete') tables[table] = tables[table].filter((row) => !rows.includes(row));
    if (mode === 'select') {
      for (const column of [...orders].reverse()) rows.sort((a, b) => String(a[column]).localeCompare(String(b[column]), undefined, { numeric: true }));
    }
    return rows;
  };

  const builder: any = {
    select(selected = '*') { columns = selected; return builder; },
    insert(row: Row) { mode = 'insert'; payload = row; return builder; },
    update(row: Row) { mode = 'update'; payload = row; return builder; },
    delete() { mode = 'delete'; return builder; },
    eq(column: string, value: unknown) { filters.push([column, value]); return builder; },
    order(column: string) { orders.push(column); return builder; },
    maybeSingle: async () => { const rows = run(); return { data: rows[0] ? project(rows[0]) : null, error: null }; },
    single: async () => { const rows = run(); return rows[0] ? { data: project(rows[0]), error: null } : { data: null, error: { message: 'no rows' } }; },
    then: (resolve: (value: unknown) => void) => resolve({ data: run().map(project), error: null }),
  };
  return builder;
}

vi.mock('../config/supabase.js', () => ({ supabase: { from: (table: string) => queryBuilder(table) } }));

const { default: assignmentsRouter } = await import('./assignments.js');

function appAs(userId: string) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.userId = userId; next(); });
  app.use('/api/assignments', assignmentsRouter);
  return app;
}

const valid = { classId: 10, title: 'Essay draft', dueDate: '2026-12-20' };

beforeEach(seed);

describe('GET /api/assignments', () => {
  it("lists only the caller's assignments, soonest due date first", async () => {
    const response = await request(appAs('user-a')).get('/api/assignments');
    expect(response.status).toBe(200);
    expect(response.body.map((row: Row) => row.id)).toEqual([2, 1]);
    expect(response.body[0]).not.toHaveProperty('owner_id');
  });

  it("returns nothing of user A's for user B", async () => {
    const response = await request(appAs('user-b')).get('/api/assignments?classId=10');
    expect(response.status).toBe(200);
    expect(response.body).toEqual([]);
  });

  it('filters by class', async () => {
    tables.assignments.push({ id: 4, owner_id: 'user-a', class_id: 11, title: 'Other class', due_date: '2026-12-01', done: false, created_at: 'x' });
    const response = await request(appAs('user-a')).get('/api/assignments?classId=10');
    expect(response.body.map((row: Row) => row.id)).toEqual([2, 1]);
  });

  it('rejects a malformed class id', async () => {
    expect((await request(appAs('user-a')).get('/api/assignments?classId=abc')).status).toBe(400);
  });
});

describe('POST /api/assignments', () => {
  it("refuses another user's class with 404 and writes nothing", async () => {
    const response = await request(appAs('user-b')).post('/api/assignments').send(valid);
    expect(response.status).toBe(404);
    expect(tables.assignments).toHaveLength(3);
  });

  it('gives a foreign class and a missing class the identical response', async () => {
    const foreign = await request(appAs('user-b')).post('/api/assignments').send(valid);
    const missing = await request(appAs('user-a')).post('/api/assignments').send({ ...valid, classId: 999 });
    expect(foreign.status).toBe(missing.status);
    expect(foreign.body).toEqual(missing.body);
  });

  it('creates an assignment for the owner, trims the title and hides owner_id', async () => {
    const response = await request(appAs('user-a')).post('/api/assignments').send({ ...valid, title: '  Essay draft  ' });
    expect(response.status).toBe(201);
    expect(response.body).toMatchObject({ class_id: 10, title: 'Essay draft', due_date: '2026-12-20', done: false });
    expect(response.body).not.toHaveProperty('owner_id');
    expect(tables.assignments.at(-1)).toMatchObject({ owner_id: 'user-a' });
  });

  it('takes the owner from the session, never from the body', async () => {
    await request(appAs('user-a')).post('/api/assignments').send({ ...valid, owner_id: 'user-b' });
    expect(tables.assignments.at(-1)).toMatchObject({ owner_id: 'user-a' });
  });

  it.each([
    ['a missing title', { ...valid, title: '   ' }],
    ['a title over 200 characters', { ...valid, title: 'x'.repeat(201) }],
    ['a non-string title', { ...valid, title: 5 }],
    ['a missing due date', { ...valid, dueDate: undefined }],
    ['a date that does not exist', { ...valid, dueDate: '2026-02-31' }],
    ['a date with a time', { ...valid, dueDate: '2026-12-20T10:00:00Z' }],
    ['a bad class id', { ...valid, classId: 'ten' }],
  ])('rejects %s before touching the database', async (_label, body) => {
    const response = await request(appAs('user-a')).post('/api/assignments').send(body);
    expect(response.status).toBe(400);
    expect(tables.assignments).toHaveLength(3);
  });
});

describe('PATCH /api/assignments/:id', () => {
  it("returns 404 for another user's assignment and leaves it unchanged", async () => {
    const response = await request(appAs('user-b')).patch('/api/assignments/1').send({ done: true, title: 'hijacked' });
    expect(response.status).toBe(404);
    expect(tables.assignments[0]).toMatchObject({ title: 'Homework 3', done: false });
  });

  it('gives a foreign assignment and a missing one the identical response', async () => {
    const foreign = await request(appAs('user-b')).patch('/api/assignments/1').send({ done: true });
    const missing = await request(appAs('user-a')).patch('/api/assignments/999').send({ done: true });
    expect(foreign.status).toBe(missing.status);
    expect(foreign.body).toEqual(missing.body);
  });

  it('checks an assignment off and back on', async () => {
    const on = await request(appAs('user-a')).patch('/api/assignments/1').send({ done: true });
    expect(on.status).toBe(200);
    expect(on.body.done).toBe(true);
    const off = await request(appAs('user-a')).patch('/api/assignments/1').send({ done: false });
    expect(off.body.done).toBe(false);
  });

  it('edits the title and due date', async () => {
    const response = await request(appAs('user-a')).patch('/api/assignments/1').send({ title: ' Homework 4 ', dueDate: '2026-12-12' });
    expect(response.body).toMatchObject({ title: 'Homework 4', due_date: '2026-12-12' });
  });

  it('cannot move an assignment to another class or owner', async () => {
    await request(appAs('user-a')).patch('/api/assignments/1').send({ done: true, classId: 20, class_id: 20, owner_id: 'user-b' });
    expect(tables.assignments[0]).toMatchObject({ class_id: 10, owner_id: 'user-a' });
  });

  it.each([
    ['an empty body', {}],
    ['a non-boolean done', { done: 'yes' }],
    ['an empty title', { title: '' }],
    ['an impossible date', { dueDate: '2026-13-01' }],
  ])('rejects %s', async (_label, body) => {
    expect((await request(appAs('user-a')).patch('/api/assignments/1').send(body)).status).toBe(400);
  });

  it('rejects a malformed id', async () => {
    expect((await request(appAs('user-a')).patch('/api/assignments/abc').send({ done: true })).status).toBe(400);
  });
});

describe('DELETE /api/assignments/:id', () => {
  it("returns 404 for another user's assignment and keeps it", async () => {
    const response = await request(appAs('user-b')).delete('/api/assignments/1');
    expect(response.status).toBe(404);
    expect(tables.assignments.map((row) => row.id)).toContain(1);
  });

  it('deletes the owner\'s own assignment', async () => {
    const response = await request(appAs('user-a')).delete('/api/assignments/1');
    expect(response.status).toBe(200);
    expect(tables.assignments.map((row) => row.id)).toEqual([2, 3]);
  });

  it('rejects a malformed id', async () => {
    expect((await request(appAs('user-a')).delete('/api/assignments/0')).status).toBe(400);
  });
});
