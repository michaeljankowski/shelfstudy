import express from 'express';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';

type Row = Record<string, unknown>;

let notes: Row[] = [];
const seedNotes = (): Row[] => [{
  id: 1,
  class_id: 10,
  owner_id: 'user-a',
  image_url: 'user-a/10/1700-a.pdf',
  file_type: 'application/pdf',
  filename: 'a.pdf',
  extracted_text: 'text',
  created_at: '2026-01-01T00:00:00Z',
}, {
  id: 2,
  class_id: 11,
  owner_id: 'user-a',
  image_url: 'user-a/11/1700-b.html',
  file_type: 'text/html',
  filename: 'b.html',
  extracted_text: 'note',
  created_at: '2026-01-01T00:00:00Z',
}];

// A fake Supabase query builder that uses an in-memory list of notes.
// If the owner filter is missing, a test fails because the data leaks or changes.
function queryBuilder() {
  const filters: [string, unknown][] = [];
  let columns = '*';
  let mode: 'select' | 'update' | 'delete' = 'select';
  let patch: Row = {};
  const matches = () => notes.filter((row) => filters.every(([column, value]) => String(row[column]) === String(value)));
  const project = (row: Row) => columns === '*'
    ? row
    : Object.fromEntries(columns.split(',').map((c) => c.trim()).map((c) => [c, row[c]]));
  const builder: any = {
    select(selected: string) { columns = selected; return builder; },
    update(values: Row) { mode = 'update'; patch = values; return builder; },
    delete() { mode = 'delete'; return builder; },
    eq(column: string, value: unknown) { filters.push([column, value]); return builder; },
    order() { return builder; },
    maybeSingle: async () => {
      const hit = matches()[0];
      if (hit && mode === 'update') Object.assign(hit, patch);
      return { data: hit ? project(hit) : null, error: null };
    },
    single: async () => matches()[0]
      ? { data: project(matches()[0]), error: null }
      : { data: null, error: { message: 'no rows' } },
    then: (resolve: (value: unknown) => void) => {
      if (mode === 'delete') {
        const gone = new Set(matches());
        notes = notes.filter((row) => !gone.has(row));
        return resolve({ data: null, error: null });
      }
      return resolve({ data: matches().map(project), error: null });
    },
  };
  return builder;
}

const signSourceUrl = vi.fn();
const deleteImage = vi.fn();
const readSourceWithVision = vi.fn();
vi.mock('../config/supabase.js', () => ({ supabase: { from: () => queryBuilder() }, STORAGE_BUCKET: 'note-images' }));
vi.mock('../services/storage.js', () => ({
  BROWSER_URL_TTL_SECONDS: 300,
  signSourceUrl,
  deleteImage,
  downloadSource: vi.fn(),
  uploadSource: vi.fn(),
}));
vi.mock('../services/openai.js', () => ({ readSourceWithVision }));
vi.mock('../services/officePreview.js', () => ({ createOfficePreview: vi.fn() }));
vi.mock('../services/sourceIngestion.js', () => ({ prepareSource: vi.fn() }));
vi.mock('../services/sourceValidation.js', () => ({ validateUploadedSource: vi.fn() }));

const { default: notesRouter } = await import('./notes.js');

beforeEach(() => {
  notes = seedNotes();
  deleteImage.mockReset();
  readSourceWithVision.mockReset();
  readSourceWithVision.mockImplementation(async (source: { id: number }) => {
    const row = notes.find((note) => note.id === source.id)!;
    row.extracted_text = 'Read by vision: $e^{-\\lambda t}$';
    return row.extracted_text;
  });
});

function appAs(userId: string) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.userId = userId; next(); });
  app.use('/api/notes', notesRouter);
  return app;
}

describe('GET /api/notes/:id/file', () => {
  beforeEach(() => {
    signSourceUrl.mockReset();
    signSourceUrl.mockResolvedValue('https://signed.example/token');
  });

  it('signs a short-lived URL for the owner and marks it uncacheable', async () => {
    const response = await request(appAs('user-a')).get('/api/notes/1/file');
    expect(response.status).toBe(200);
    expect(response.body.url).toBe('https://signed.example/token');
    expect(response.body.expiresIn).toBe(300);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(signSourceUrl).toHaveBeenCalledWith('user-a/10/1700-a.pdf', 300);
  });

  it('returns 404 for another user and never signs', async () => {
    const response = await request(appAs('user-b')).get('/api/notes/1/file');
    expect(response.status).toBe(404);
    expect(signSourceUrl).not.toHaveBeenCalled();
  });

  it('gives a foreign note and a missing note the identical response', async () => {
    const foreign = await request(appAs('user-b')).get('/api/notes/1/file');
    const missing = await request(appAs('user-a')).get('/api/notes/999/file');
    expect(foreign.status).toBe(missing.status);
    expect(foreign.body).toEqual(missing.body);
  });

  it('rejects a malformed id before touching storage', async () => {
    const response = await request(appAs('user-a')).get('/api/notes/abc/file');
    expect(response.status).toBe(400);
    expect(signSourceUrl).not.toHaveBeenCalled();
  });

  it('returns a generic 500 when signing fails, without storage detail', async () => {
    signSourceUrl.mockRejectedValue(new Error('Object not found at user-a/10/1700-a.pdf'));
    const response = await request(appAs('user-a')).get('/api/notes/1/file');
    expect(response.status).toBe(500);
    expect(JSON.stringify(response.body)).not.toContain('user-a/10');
  });
});

describe('note responses never expose the storage reference', () => {
  it('omits image_url and the object path from the class list', async () => {
    const response = await request(appAs('user-a')).get('/api/notes/class/10');
    expect(response.status).toBe(200);
    expect(response.body).toHaveLength(1);
    expect(response.body[0]).not.toHaveProperty('image_url');
    expect(response.body[0]).not.toHaveProperty('owner_id');
    expect(JSON.stringify(response.body)).not.toContain('1700-a.pdf');
  });

  it('omits image_url from a single note', async () => {
    const response = await request(appAs('user-a')).get('/api/notes/1');
    expect(response.status).toBe(200);
    expect(response.body).not.toHaveProperty('image_url');
  });

  it("returns another user's list empty and their note as 404", async () => {
    const list = await request(appAs('user-b')).get('/api/notes/class/10');
    expect(list.body).toEqual([]);
    expect((await request(appAs('user-b')).get('/api/notes/1')).status).toBe(404);
  });
});

describe('PATCH /api/notes/:id (rename)', () => {
  const rename = (user: string, id: number | string, body: unknown) =>
    request(appAs(user)).patch(`/api/notes/${id}`).send(body as object);

  it('returns 404 for another users note, the same as a missing one, and renames nothing', async () => {
    const foreign = await rename('user-b', 1, { filename: 'stolen.pdf' });
    const missing = await rename('user-b', 999, { filename: 'stolen.pdf' });
    expect(foreign.status).toBe(404);
    expect(foreign.body).toEqual(missing.body);
    expect(notes[0].filename).toBe('a.pdf');
  });

  it('renames the callers note and answers without the storage reference', async () => {
    const response = await rename('user-a', 1, { filename: '  Chapter 4 notes.pdf  ' });
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({ id: 1, filename: 'Chapter 4 notes.pdf' });
    expect(response.body).not.toHaveProperty('image_url');
    expect(response.body).not.toHaveProperty('owner_id');
    expect(notes[0].filename).toBe('Chapter 4 notes.pdf');
  });

  it.each([
    ['no name', {}],
    ['a name that is not text', { filename: 42 }],
    ['an empty name', { filename: '' }],
    ['a blank name', { filename: '   ' }],
    ['a name over 200 characters', { filename: 'x'.repeat(201) }],
    ['a control character', { filename: 'bad\u0000name' }],
    ['a line break', { filename: 'two\nlines' }],
  ])('rejects %s and changes nothing', async (_label, body) => {
    const response = await rename('user-a', 1, body);
    expect(response.status).toBe(400);
    expect(notes[0].filename).toBe('a.pdf');
  });

  it('rejects a malformed id before touching the database', async () => {
    expect((await rename('user-a', 'abc', { filename: 'x.pdf' })).status).toBe(400);
    expect((await rename('user-a', 0, { filename: 'x.pdf' })).status).toBe(400);
  });
});

describe('DELETE /api/notes/:id', () => {
  it('returns 404 for another users note, deletes nothing and never touches storage', async () => {
    const foreign = await request(appAs('user-b')).delete('/api/notes/1');
    const missing = await request(appAs('user-b')).delete('/api/notes/999');
    expect(foreign.status).toBe(404);
    expect(foreign.body).toEqual(missing.body);
    expect(notes.map((note) => note.id)).toEqual([1, 2]);
    expect(deleteImage).not.toHaveBeenCalled();
  });

  it('deletes the callers note and its stored file', async () => {
    const response = await request(appAs('user-a')).delete('/api/notes/1');
    expect(response.status).toBe(200);
    expect(notes.map((note) => note.id)).toEqual([2]);
    expect(deleteImage).toHaveBeenCalledWith('user-a/10/1700-a.pdf');
  });
});

describe('POST /api/notes/:id/reread', () => {
  const reread = (user: string, id: number | string) => request(appAs(user)).post(`/api/notes/${id}/reread`);

  it('returns 404 for another users note, the same as a missing one, and never calls the model', async () => {
    const foreign = await reread('user-b', 1);
    const missing = await reread('user-b', 999);
    expect(foreign.status).toBe(404);
    expect(foreign.body).toEqual(missing.body);
    expect(readSourceWithVision).not.toHaveBeenCalled();
    expect(notes[0].extracted_text).toBe('text');
  });

  it('rejects a malformed id before touching the database', async () => {
    expect((await reread('user-a', 'abc')).status).toBe(400);
    expect((await reread('user-a', 0)).status).toBe(400);
    expect(readSourceWithVision).not.toHaveBeenCalled();
  });

  it('only reads PDFs and images, not in-app notes', async () => {
    const response = await reread('user-a', 2);
    expect(response.status).toBe(400);
    expect(readSourceWithVision).not.toHaveBeenCalled();
  });

  it('reads the callers PDF with vision and answers with the new text but no storage reference', async () => {
    const response = await reread('user-a', 1);
    expect(response.status).toBe(200);
    expect(readSourceWithVision).toHaveBeenCalledWith(
      expect.objectContaining({ id: 1, class_id: 10, file_type: 'application/pdf', image_url: 'user-a/10/1700-a.pdf' }),
      'user-a',
    );
    expect(response.body.extracted_text).toContain('Read by vision');
    expect(response.body).not.toHaveProperty('image_url');
    expect(response.body).not.toHaveProperty('owner_id');
  });

  it('answers with a generic 502 and no storage detail when the model call fails', async () => {
    readSourceWithVision.mockRejectedValue(Object.assign(new Error('could not sign user-a/10/1700-a.pdf'), { status: 429 }));
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    const response = await reread('user-a', 1);
    expect(response.status).toBe(502);
    expect(JSON.stringify(response.body)).not.toContain('user-a/10');
    expect(notes[0].extracted_text).toBe('text');
    expect(JSON.stringify(logged.mock.calls)).not.toContain('user-a/10');
    logged.mockRestore();
  });
});
