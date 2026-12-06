import express from 'express';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';

type Row = Record<string, unknown>;

let classes: Row[] = [];

// A fake Supabase query builder over an in-memory list of classes.
// If the owner filter is missing, a test fails because the data leaks.
function queryBuilder() {
  const filters: [string, unknown][] = [];
  let patch: Row | null = null;
  const matches = () => classes.filter((row) => filters.every(([column, value]) => String(row[column]) === String(value)));
  const apply = () => { if (patch) matches().forEach((row) => Object.assign(row, patch)); };
  const builder: any = {
    select() { return builder; },
    update(values: Row) { patch = values; return builder; },
    eq(column: string, value: unknown) { filters.push([column, value]); return builder; },
    maybeSingle: async () => { apply(); return { data: matches()[0] ?? null, error: null }; },
  };
  return builder;
}

vi.mock('../config/supabase.js', () => ({ supabase: { from: () => queryBuilder() } }));

const { default: classesRouter } = await import('./classes.js');

function appAs(userId: string) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.userId = userId; next(); });
  app.use('/api/classes', classesRouter);
  return app;
}

beforeEach(() => {
  classes = [{ id: 10, owner_id: 'user-a', name: 'Bio', exam_date: null }];
});

describe('PUT /api/classes/:id exam_date', () => {
  it('lets the owner set and clear an exam date', async () => {
    const set = await request(appAs('user-a')).put('/api/classes/10').send({ exam_date: '2026-12-15' });
    expect(set.status).toBe(200);
    expect(classes[0].exam_date).toBe('2026-12-15');

    const cleared = await request(appAs('user-a')).put('/api/classes/10').send({ exam_date: null });
    expect(cleared.status).toBe(200);
    expect(classes[0].exam_date).toBeNull();
  });

  it('returns 404 for another users class and changes nothing', async () => {
    const foreign = await request(appAs('user-b')).put('/api/classes/10').send({ exam_date: '2026-12-15' });
    const missing = await request(appAs('user-b')).put('/api/classes/999').send({ exam_date: '2026-12-15' });
    expect(foreign.status).toBe(404);
    expect(foreign.body).toEqual(missing.body);
    expect(classes[0].exam_date).toBeNull();
  });

  it.each(['tomorrow', '2026-13-45', '2026-02-30', '12/15/2026', 20261215, ''])('rejects %s', async (bad) => {
    const response = await request(appAs('user-a')).put('/api/classes/10').send({ exam_date: bad });
    expect(response.status).toBe(400);
    expect(classes[0].exam_date).toBeNull();
  });
});
