import express from 'express';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Row = Record<string, unknown>;

const tables: Record<string, Row[]> = { classes: [], study_sessions: [] };
let nextId = 100;

const HOUR = 3_600_000;
const NOW = new Date('2026-12-07T15:00:00.000Z');

function seed() {
  tables.classes = [
    { id: 10, owner_id: 'user-a', name: 'Databases' },
    { id: 20, owner_id: 'user-b', name: 'Biology' },
  ];
  tables.study_sessions = [
    { id: 1, owner_id: 'user-a', class_id: 10, started_at: '2026-12-05T10:00:00.000Z', ended_at: '2026-12-05T11:00:00.000Z', paused_at: null, paused_ms: 0 },
    { id: 2, owner_id: 'user-a', class_id: null, started_at: '2026-12-06T10:00:00.000Z', ended_at: '2026-12-06T10:30:00.000Z', paused_at: null, paused_ms: 0 },
    { id: 3, owner_id: 'user-b', class_id: 20, started_at: '2026-12-06T09:00:00.000Z', ended_at: '2026-12-06T09:45:00.000Z', paused_at: null, paused_ms: 0 },
  ];
}

// A fake Supabase query builder over in-memory tables. Mutations only touch rows that match every
// filter, so a missing owner filter shows up as a test failure instead of a silent cross-user write.
// Inserting a second running session for one owner fails like the unique index in 0008 does.
function queryBuilder(table: string) {
  const filters: ((row: Row) => boolean)[] = [];
  const orders: [string, boolean][] = [];
  let mode: 'select' | 'insert' | 'update' | 'delete' = 'select';
  let columns = '*';
  let payload: Row = {};
  let max = Infinity;

  const matching = () => tables[table].filter((row) => filters.every((test) => test(row)));
  const project = (row: Row) => columns === '*'
    ? row
    : Object.fromEntries(columns.split(',').map((c) => c.trim()).map((c) => [c, row[c]]));

  const run = (): { rows: Row[]; error: { code?: string; message: string } | null } => {
    if (mode === 'insert') {
      const running = table === 'study_sessions' && payload.ended_at == null
        && tables[table].some((row) => row.owner_id === payload.owner_id && row.ended_at == null);
      if (running) return { rows: [], error: { code: '23505', message: 'duplicate key value violates unique constraint' } };
      const row = { id: nextId++, ended_at: null, paused_at: null, paused_ms: 0, ...payload };
      tables[table].push(row);
      return { rows: [row], error: null };
    }
    const rows = matching();
    if (mode === 'update') rows.forEach((row) => Object.assign(row, payload));
    if (mode === 'delete') tables[table] = tables[table].filter((row) => !rows.includes(row));
    if (mode === 'select') {
      for (const [column, ascending] of [...orders].reverse()) {
        rows.sort((a, b) => String(a[column]).localeCompare(String(b[column]), undefined, { numeric: true }) * (ascending ? 1 : -1));
      }
    }
    return { rows: rows.slice(0, max), error: null };
  };

  const builder: any = {
    select(selected = '*') { columns = selected; return builder; },
    insert(row: Row) { mode = 'insert'; payload = row; return builder; },
    update(row: Row) { mode = 'update'; payload = row; return builder; },
    delete() { mode = 'delete'; return builder; },
    eq(column: string, value: unknown) { filters.push((row) => String(row[column]) === String(value)); return builder; },
    is(column: string, value: null) { filters.push((row) => (row[column] ?? null) === value); return builder; },
    order(column: string, options?: { ascending?: boolean }) { orders.push([column, options?.ascending !== false]); return builder; },
    limit(count: number) { max = count; return builder; },
    maybeSingle: async () => { const { rows, error } = run(); return { data: rows[0] ? project(rows[0]) : null, error }; },
    single: async () => {
      const { rows, error } = run();
      if (error) return { data: null, error };
      return rows[0] ? { data: project(rows[0]), error: null } : { data: null, error: { message: 'no rows' } };
    },
    then: (resolve: (value: unknown) => void) => { const { rows, error } = run(); resolve({ data: rows.map(project), error }); },
  };
  return builder;
}

vi.mock('../config/supabase.js', () => ({ supabase: { from: (table: string) => queryBuilder(table) } }));

const { default: studySessionsRouter, MAX_SESSION_MS } = await import('./studySessions.js');

function appAs(userId: string) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.userId = userId; next(); });
  app.use('/api/study-sessions', studySessionsRouter);
  return app;
}

const running = (overrides: Row = {}) => ({ id: 50, owner_id: 'user-a', class_id: null, started_at: new Date(NOW.getTime() - HOUR).toISOString(), ended_at: null, paused_at: null, paused_ms: 0, ...overrides });

beforeEach(() => { seed(); vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(NOW); });
afterEach(() => vi.useRealTimers());

describe('GET /api/study-sessions', () => {
  it("lists only the caller's sessions, newest first, without owner_id", async () => {
    const response = await request(appAs('user-a')).get('/api/study-sessions');
    expect(response.status).toBe(200);
    expect(response.body.map((row: Row) => row.id)).toEqual([2, 1]);
    expect(response.body[0]).not.toHaveProperty('owner_id');
  });

  it("returns nothing of user A's for a user with no sessions", async () => {
    expect((await request(appAs('user-c')).get('/api/study-sessions')).body).toEqual([]);
  });
});

describe('POST /api/study-sessions/start', () => {
  it('starts a running session stamped with the server clock, linked to a class', async () => {
    const response = await request(appAs('user-a')).post('/api/study-sessions/start').send({ classId: 10 });
    expect(response.status).toBe(201);
    expect(response.body).toMatchObject({ class_id: 10, started_at: NOW.toISOString(), ended_at: null });
    expect(response.body).not.toHaveProperty('owner_id');
    expect(tables.study_sessions.at(-1)).toMatchObject({ owner_id: 'user-a' });
  });

  it('ignores a client-supplied start time or end time', async () => {
    const response = await request(appAs('user-a')).post('/api/study-sessions/start')
      .send({ started_at: '2020-01-01T00:00:00.000Z', ended_at: '2020-01-02T00:00:00.000Z', ownerId: 'user-b' });
    expect(response.status).toBe(201);
    expect(response.body).toMatchObject({ started_at: NOW.toISOString(), ended_at: null });
    expect(tables.study_sessions.at(-1)).toMatchObject({ owner_id: 'user-a' });
  });

  it('starts without a class', async () => {
    const response = await request(appAs('user-a')).post('/api/study-sessions/start').send({});
    expect(response.status).toBe(201);
    expect(response.body.class_id).toBeNull();
  });

  it("refuses another user's class with 404 and writes nothing", async () => {
    const before = tables.study_sessions.length;
    const response = await request(appAs('user-a')).post('/api/study-sessions/start').send({ classId: 20 });
    expect(response.status).toBe(404);
    expect(tables.study_sessions).toHaveLength(before);
  });

  it('rejects a malformed class id', async () => {
    expect((await request(appAs('user-a')).post('/api/study-sessions/start').send({ classId: 'abc' })).status).toBe(400);
    expect((await request(appAs('user-a')).post('/api/study-sessions/start').send({ classId: -3 })).status).toBe(400);
  });

  it('answers 409 when a session is already running, and leaves it alone', async () => {
    tables.study_sessions.push(running());
    const response = await request(appAs('user-a')).post('/api/study-sessions/start').send({});
    expect(response.status).toBe(409);
    expect(tables.study_sessions.filter((row) => row.owner_id === 'user-a' && row.ended_at === null)).toHaveLength(1);
  });

  it("does not let another user's running session block this user", async () => {
    tables.study_sessions.push(running({ owner_id: 'user-b' }));
    expect((await request(appAs('user-a')).post('/api/study-sessions/start').send({})).status).toBe(201);
  });
});

describe('POST /api/study-sessions/:id/stop', () => {
  it('ends the session at the server time', async () => {
    tables.study_sessions.push(running());
    const response = await request(appAs('user-a')).post('/api/study-sessions/50/stop');
    expect(response.status).toBe(200);
    expect(response.body.ended_at).toBe(NOW.toISOString());
  });

  it('clamps a forgotten timer to the maximum session length', async () => {
    const started = new Date(NOW.getTime() - 3 * 24 * HOUR).toISOString();
    tables.study_sessions.push(running({ started_at: started }));
    const response = await request(appAs('user-a')).post('/api/study-sessions/50/stop');
    expect(response.status).toBe(200);
    expect(new Date(response.body.ended_at).getTime() - new Date(started).getTime()).toBe(MAX_SESSION_MS);
  });

  it('counts only time studied toward the limit, so a long break does not shorten the session', async () => {
    // 3 days on the clock, 2.9 of them paused: 2.4 hours studied, well under the limit
    const started = new Date(NOW.getTime() - 3 * 24 * HOUR).toISOString();
    tables.study_sessions.push(running({ started_at: started, paused_ms: 2.9 * 24 * HOUR }));
    const response = await request(appAs('user-a')).post('/api/study-sessions/50/stop');
    expect(response.body.ended_at).toBe(NOW.toISOString());
  });

  it('ends a paused session where the pause began, not at the time of the click', async () => {
    const pausedAt = new Date(NOW.getTime() - 30 * 60_000).toISOString();
    tables.study_sessions.push(running({ paused_at: pausedAt }));
    const response = await request(appAs('user-a')).post('/api/study-sessions/50/stop');
    expect(response.body).toMatchObject({ ended_at: pausedAt, paused_at: null });
  });

  it('never ends before it started, even if the clock moved back', async () => {
    const started = new Date(NOW.getTime() + HOUR).toISOString();
    tables.study_sessions.push(running({ started_at: started }));
    const response = await request(appAs('user-a')).post('/api/study-sessions/50/stop');
    expect(response.body.ended_at).toBe(started);
  });

  it('is idempotent: stopping again keeps the first end time', async () => {
    tables.study_sessions.push(running());
    await request(appAs('user-a')).post('/api/study-sessions/50/stop');
    vi.setSystemTime(new Date(NOW.getTime() + HOUR));
    const again = await request(appAs('user-a')).post('/api/study-sessions/50/stop');
    expect(again.status).toBe(200);
    expect(again.body.ended_at).toBe(NOW.toISOString());
  });

  it("gives another user's session the same 404 as a missing one, and leaves it running", async () => {
    tables.study_sessions.push(running({ owner_id: 'user-b' }));
    const foreign = await request(appAs('user-a')).post('/api/study-sessions/50/stop');
    const missing = await request(appAs('user-a')).post('/api/study-sessions/999/stop');
    expect(foreign.status).toBe(404);
    expect(foreign.body).toEqual(missing.body);
    expect(tables.study_sessions.find((row) => row.id === 50)?.ended_at).toBeNull();
  });

  it('rejects a malformed id', async () => {
    expect((await request(appAs('user-a')).post('/api/study-sessions/abc/stop')).status).toBe(400);
  });
});

describe('POST /api/study-sessions/:id/pause', () => {
  it('pauses a running session at the server time', async () => {
    tables.study_sessions.push(running());
    const response = await request(appAs('user-a')).post('/api/study-sessions/50/pause');
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({ paused_at: NOW.toISOString(), ended_at: null, paused_ms: 0 });
  });

  it('is idempotent: pausing again keeps the first pause time', async () => {
    tables.study_sessions.push(running());
    await request(appAs('user-a')).post('/api/study-sessions/50/pause');
    vi.setSystemTime(new Date(NOW.getTime() + HOUR));
    const again = await request(appAs('user-a')).post('/api/study-sessions/50/pause');
    expect(again.body.paused_at).toBe(NOW.toISOString());
  });

  it('leaves a finished session alone', async () => {
    const response = await request(appAs('user-a')).post('/api/study-sessions/1/pause');
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({ ended_at: '2026-12-05T11:00:00.000Z', paused_at: null });
  });

  it("gives another user's session the same 404 as a missing one, and does not pause it", async () => {
    tables.study_sessions.push(running({ owner_id: 'user-b' }));
    const foreign = await request(appAs('user-a')).post('/api/study-sessions/50/pause');
    const missing = await request(appAs('user-a')).post('/api/study-sessions/999/pause');
    expect(foreign.status).toBe(404);
    expect(foreign.body).toEqual(missing.body);
    expect(tables.study_sessions.find((row) => row.id === 50)?.paused_at).toBeNull();
  });
});

describe('POST /api/study-sessions/:id/resume', () => {
  it('adds the length of the pause to paused_ms and clears paused_at', async () => {
    const pausedAt = new Date(NOW.getTime() - 10 * 60_000).toISOString();
    tables.study_sessions.push(running({ paused_at: pausedAt, paused_ms: 5 * 60_000 }));
    const response = await request(appAs('user-a')).post('/api/study-sessions/50/resume');
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({ paused_at: null, paused_ms: 15 * 60_000 });
  });

  it('is idempotent: resuming a session that is not paused changes nothing', async () => {
    tables.study_sessions.push(running({ paused_ms: 60_000 }));
    const response = await request(appAs('user-a')).post('/api/study-sessions/50/resume');
    expect(response.body).toMatchObject({ paused_at: null, paused_ms: 60_000 });
  });

  it('resuming twice adds the pause once', async () => {
    const pausedAt = new Date(NOW.getTime() - 10 * 60_000).toISOString();
    tables.study_sessions.push(running({ paused_at: pausedAt }));
    await request(appAs('user-a')).post('/api/study-sessions/50/resume');
    vi.setSystemTime(new Date(NOW.getTime() + HOUR));
    const again = await request(appAs('user-a')).post('/api/study-sessions/50/resume');
    expect(again.body.paused_ms).toBe(10 * 60_000);
  });

  it("gives another user's session the same 404 as a missing one, and does not change it", async () => {
    const pausedAt = new Date(NOW.getTime() - 60_000).toISOString();
    tables.study_sessions.push(running({ owner_id: 'user-b', paused_at: pausedAt }));
    const foreign = await request(appAs('user-a')).post('/api/study-sessions/50/resume');
    const missing = await request(appAs('user-a')).post('/api/study-sessions/999/resume');
    expect(foreign.status).toBe(404);
    expect(foreign.body).toEqual(missing.body);
    expect(tables.study_sessions.find((row) => row.id === 50)).toMatchObject({ paused_at: pausedAt, paused_ms: 0 });
  });
});

describe('DELETE /api/study-sessions/:id', () => {
  it('deletes the caller’s own session', async () => {
    const response = await request(appAs('user-a')).delete('/api/study-sessions/1');
    expect(response.status).toBe(200);
    expect(tables.study_sessions.some((row) => row.id === 1)).toBe(false);
  });

  it("returns 404 for another user's session and keeps it", async () => {
    const response = await request(appAs('user-a')).delete('/api/study-sessions/3');
    expect(response.status).toBe(404);
    expect(tables.study_sessions.some((row) => row.id === 3)).toBe(true);
  });
});
