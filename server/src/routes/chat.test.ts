import express from 'express';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';

type Row = Record<string, any>;
const db: Record<string, Row[]> = { classes: [], notes: [], chat_sessions: [], chat_messages: [] };
let chunkTableExists = true;
let nextChunkId = 1;
let nextMessageId = 1;

// An in-memory stand-in for the Supabase query builder. It supports only what chat.ts uses.
// A missing owner filter shows up as a test failure because rows leak across users.
function table(name: string) {
  const filters: Array<(row: Row) => boolean> = [];
  let sort: { column: string; ascending: boolean } | null = null;
  let max = Infinity;
  let pendingInsert: Row | Row[] | null = null;
  let pendingUpdate: Row | null = null;
  let deleting = false;

  const matching = () => {
    let rows = db[name].filter((row) => filters.every((test) => test(row)));
    if (sort) rows = [...rows].sort((a, b) => (a[sort!.column] - b[sort!.column]) * (sort!.ascending ? 1 : -1));
    return rows.slice(0, max);
  };
  const run = () => {
    if (name === 'note_chunks' && !chunkTableExists) throw new Error('relation "note_chunks" does not exist');
    if (deleting) {
      const doomed = matching();
      db[name] = db[name].filter((row) => !doomed.includes(row));
      return doomed;
    }
    if (pendingInsert) {
      const rows = (Array.isArray(pendingInsert) ? pendingInsert : [pendingInsert]).map((row) => ({
        ...row, ...(name === 'chat_messages' ? { id: nextMessageId++ } : {}), ...(name === 'note_chunks' ? { id: nextChunkId++ } : {}),
      }));
      db[name].push(...rows);
      return rows;
    }
    if (pendingUpdate) {
      const rows = matching();
      rows.forEach((row) => Object.assign(row, pendingUpdate));
      return rows;
    }
    return matching();
  };

  const builder: any = {
    select: () => builder,
    insert: (row: Row | Row[]) => { pendingInsert = row; return builder; },
    delete: () => { deleting = true; return builder; },
    is: (column: string, value: unknown) => { filters.push((row) => (row[column] ?? null) === value); return builder; },
    in: (column: string, values: unknown[]) => { filters.push((row) => values.includes(row[column])); return builder; },
    not: (column: string, _operator: string, value: unknown) => { filters.push((row) => row[column] !== value); return builder; },
    update: (patch: Row) => { pendingUpdate = patch; return builder; },
    eq: (column: string, value: unknown) => { filters.push((row) => String(row[column]) === String(value)); return builder; },
    neq: (column: string, value: unknown) => { filters.push((row) => String(row[column]) !== String(value)); return builder; },
    lt: (column: string, value: number) => { filters.push((row) => row[column] < value); return builder; },
    gt: (column: string, value: number) => { filters.push((row) => row[column] > value); return builder; },
    order: (column: string, { ascending = true } = {}) => { sort = { column, ascending }; return builder; },
    limit: (count: number) => { max = count; return builder; },
    maybeSingle: async () => ({ data: run()[0] ?? null, error: null }),
    single: async () => {
      const row = run()[0];
      return row ? { data: row, error: null } : { data: null, error: { message: 'no rows' } };
    },
    then: (resolve: (value: unknown) => void) => resolve({ data: run(), error: null }),
  };
  return builder;
}

const create = vi.fn();
// A fake embedder with two concepts: dimension 0 is rodents, dimension 1 is joins.
const fakeVector = (text: string) => [/hamster|rodent/i.test(text) ? 1 : 0, /join/i.test(text) ? 1 : 0];
const embeddingsCreate = vi.fn(async ({ input }: { input: string[] }) => ({ data: input.map((text, index) => ({ index, embedding: fakeVector(text) })) }));
vi.mock('openai', () => ({
  default: class { chat = { completions: { create } }; responses = { create: vi.fn() }; embeddings = { create: embeddingsCreate }; },
}));
// Stand-in for match_note_chunks: dot product with the stored vectors.
function matchChunksRpc(args: { p_owner: string; p_class: number; p_embedding: string; p_note: number | null; p_limit: number }) {
  const query: number[] = JSON.parse(args.p_embedding);
  const rows = db.note_chunks
    .filter((row) => row.embedding && row.owner_id === args.p_owner && row.class_id === args.p_class && (args.p_note === null || row.note_id === args.p_note))
    .map((row): Row => ({ ...row, score: (JSON.parse(row.embedding) as number[]).reduce((sum, v, i) => sum + v * query[i], 0) }))
    .filter((row) => row.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, args.p_limit);
  return { data: rows.map(({ id, note_id, chunk_index, content, score }) => ({ id, note_id, chunk_index, content, score })), error: null };
}

// Stand-in for the search_note_chunks SQL function: counts query terms found in each chunk.
function searchChunksRpc(args: { p_owner: string; p_class: number; p_query: string; p_note: number | null; p_limit: number }) {
  const terms = args.p_query.split('|').map((term) => term.trim());
  const rows = db.note_chunks
    .filter((row) => row.owner_id === args.p_owner && row.class_id === args.p_class && (args.p_note === null || row.note_id === args.p_note))
    .map((row): Row => ({ ...row, score: terms.filter((term) => row.content.toLowerCase().includes(term)).length }))
    .filter((row) => row.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, args.p_limit);
  return { data: rows.map(({ id, note_id, chunk_index, content, score }) => ({ id, note_id, chunk_index, content, score })), error: null };
}
vi.mock('../config/supabase.js', () => ({
  supabase: {
    from: (name: string) => table(name),
    rpc: async (name: string, args: any) => {
      if (!chunkTableExists) return { data: null, error: { message: 'function does not exist' } };
      return name === 'search_note_chunks' ? searchChunksRpc(args) : matchChunksRpc(args);
    },
  },
}));
vi.mock('../middleware/auth.js', () => ({ authenticatedUserId: (req: express.Request) => req.header('x-user') }));
vi.mock('../services/storage.js', () => ({ MODEL_FETCH_URL_TTL_SECONDS: 60, signSourceUrl: vi.fn() }));

const { default: chatRouter } = await import('./chat.js');
const app = express().use(express.json()).use('/api/chat', chatRouter);

const SESSION = '11111111-1111-4111-8111-111111111111';
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

const isSummarizerCall = (call: any[]) => String(call[0].messages[0].content).startsWith('You maintain the memory');
const chatCalls = () => create.mock.calls.filter((call) => !isSummarizerCall(call));
const summarizerCalls = () => create.mock.calls.filter(isSummarizerCall);

function send(user: string, message: string, n: number, session = SESSION) {
  return request(app).post('/api/chat').set('x-user', user)
    .send({ message, sessionId: session, clientMessageId: uuid(n) });
}

beforeEach(() => {
  create.mockReset();
  embeddingsCreate.mockClear();
  delete process.env.ENABLE_EMBEDDINGS;
  nextMessageId = 1;
  db.classes = [{ id: 10, owner_id: 'user-a' }];
  db.notes = [{ id: 1, class_id: 10, owner_id: 'user-a', filename: 'db.pdf', extracted_text: 'Joins combine rows from two tables on a key.', file_type: 'application/pdf', image_url: 'x' }];
  db.chat_sessions = [{
    id: SESSION, owner_id: 'user-a', class_id: 10, kind: 'general', status: 'active',
    summary: null, summary_through_message_id: null,
  }];
  db.chat_messages = [];
  db.note_chunks = [];
  chunkTableExists = false;   // the older tests below run as before migration 0011
  nextChunkId = 1;
  create.mockImplementation(async (args: any) => ({
    choices: [{ message: { content: isSummarizerCall([args]) ? 'Student: exam is Friday, weak on joins.' : 'A'.repeat(1_200) } }],
    usage: { prompt_tokens: 900, completion_tokens: 120 },
  }));
});

describe('POST /api/chat ownership', () => {
  it("returns 404 for another user's session and writes nothing", async () => {
    const response = await send('user-b', 'hello', 1);
    expect(response.status).toBe(404);
    expect(db.chat_messages).toHaveLength(0);
    expect(create).not.toHaveBeenCalled();
  });
});

describe('POST /api/chat titles', () => {
  it('names a general chat after its first message and keeps that name', async () => {
    await send('user-a', 'What is a join?\nand why', 1);
    expect(db.chat_sessions[0].title).toBe('What is a join?');
    await send('user-a', 'Something else entirely', 2);
    expect(db.chat_sessions[0].title).toBe('What is a join?');
  });

  it('leaves Study Guide chats untitled', async () => {
    db.chat_sessions[0].kind = 'study_plan';
    await send('user-a', 'Begin the active study plan.', 1);
    expect(db.chat_sessions[0].title ?? null).toBeNull();
  });
});

describe('POST /api/chat memory', () => {
  it('records token usage on the assistant message', async () => {
    const response = await send('user-a', 'What is a join?', 1);
    expect(response.status).toBe(200);
    expect(db.chat_messages.find((m) => m.role === 'assistant')).toMatchObject({ input_tokens: 900, output_tokens: 120, prompt_version: 'chat-v2' });
  });

  it('keeps a fact from turn 2 in front of the model at turn 24, through the summary', async () => {
    await send('user-a', 'Hi', 1);
    await send('user-a', 'My exam is Friday and I am weak on joins. ' + 'z'.repeat(1_000), 2);
    for (let n = 3; n <= 24; n++) await send('user-a', `question ${n} ` + 'q'.repeat(1_000), n);

    // The turn-2 message fell out of the verbatim history long ago...
    const lastPrompt = chatCalls().at(-1)![0].messages;
    const verbatim = lastPrompt.map((m: any) => (typeof m.content === 'string' ? m.content : '')).join('\n');
    expect(verbatim).not.toContain('My exam is Friday');
    // ...but the model still sees it, through the summary.
    expect(lastPrompt.some((m: any) => m.role === 'system' && String(m.content).includes('exam is Friday, weak on joins'))).toBe(true);
    expect(summarizerCalls().length).toBeGreaterThan(0);
    expect(db.chat_sessions[0].summary).toContain('exam is Friday');
  });

  it('keeps the prompt size flat as the conversation grows', async () => {
    const sizes: number[] = [];
    for (let n = 1; n <= 30; n++) {
      await send('user-a', `question ${n} ` + 'q'.repeat(1_000), n);
      sizes.push(JSON.stringify(chatCalls().at(-1)![0].messages).length);
    }
    // Compare late turns with each other: after the first rollups the size must stop growing.
    expect(Math.max(...sizes.slice(15))).toBeLessThan(Math.min(...sizes.slice(15)) * 1.5);
    expect(Math.max(...sizes)).toBeLessThan(40_000);
  });

  it('never drops a message from the prompt before it is in the summary', async () => {
    for (let n = 1; n <= 12; n++) await send('user-a', `question ${n} ` + 'q'.repeat(1_000), n);
    const through = db.chat_sessions[0].summary_through_message_id ?? 0;
    const lastPrompt = JSON.stringify(chatCalls().at(-1)![0].messages);
    // Every earlier message is either covered by the summary or still in the prompt.
    for (const message of db.chat_messages.filter((m) => m.role === 'user' && m.id < db.chat_messages.at(-2)!.id)) {
      expect(message.id <= through || lastPrompt.includes(message.content)).toBe(true);
    }
  });

  it('still answers when the summarizer fails, and keeps the old summary', async () => {
    create.mockImplementation(async (args: any) => {
      if (isSummarizerCall([args])) throw new Error('summarizer down');
      return { choices: [{ message: { content: 'A'.repeat(1_200) } }], usage: { prompt_tokens: 1, completion_tokens: 1 } };
    });
    const statuses: number[] = [];
    for (let n = 1; n <= 12; n++) statuses.push((await send('user-a', `question ${n} ` + 'q'.repeat(1_000), n)).status);
    expect(statuses.every((status) => status === 200)).toBe(true);
    expect(db.chat_sessions[0].summary).toBeNull();
  });

  it('does not call the summarizer before migration 0010 adds the columns', async () => {
    db.chat_sessions = [{ id: SESSION, owner_id: 'user-a', class_id: 10, kind: 'general', status: 'active' }];
    for (let n = 1; n <= 12; n++) await send('user-a', `question ${n} ` + 'q'.repeat(1_000), n);
    expect(summarizerCalls()).toHaveLength(0);
  });
});

describe('POST /api/chat isolation between chats', () => {
  const OTHER = '22222222-2222-4222-8222-222222222222';

  it("never puts another chat's messages or summary in a new chat's prompt", async () => {
    db.chat_sessions.push({
      id: OTHER, owner_id: 'user-a', class_id: 10, kind: 'general', status: 'active',
      summary: null, summary_through_message_id: null,
    });
    db.chat_sessions[0].summary = 'Student asked about the light bulb quiz.';
    db.chat_sessions[0].summary_through_message_id = 0;
    await send('user-a', 'Quiz me on light bulbs and memoryless lifetimes', 1);

    await send('user-a', 'Remember this: my name is Priya', 2, OTHER);
    const prompt = JSON.stringify(chatCalls().at(-1)![0].messages);
    expect(prompt).toContain('Remember this: my name is Priya');
    expect(prompt).not.toContain('light bulb');
    expect(prompt).not.toContain('memoryless');
  });

  it('tells the model not to answer greetings and preferences from the sources', async () => {
    await send('user-a', 'Remember this: my name is Priya and I want two-sentence answers.', 1);
    const system = String(chatCalls().at(-1)![0].messages[0].content);
    expect(system).toContain('gets a one-sentence acknowledgement');
  });
});

describe('POST /api/chat retrieval', () => {
  const longNote = (topic: string, n: number) => Array.from({ length: n }, (_, i) => `${topic} fact ${i}: ${topic} behaves in way ${i}.`).join('\n\n');

  beforeEach(() => {
    chunkTableExists = true;
    db.notes = [
      { id: 1, class_id: 10, owner_id: 'user-a', filename: 'joins.pdf', file_type: 'application/pdf', image_url: 'x', extracted_text: longNote('joins', 1_500) },
      { id: 2, class_id: 10, owner_id: 'user-a', filename: 'indexes.pdf', file_type: 'application/pdf', image_url: 'x', extracted_text: longNote('btree', 1_500) + '\n\nThe hamster clause is the answer to the secret question.' },
    ];
  });

  const sourcesSentToModel = () => JSON.stringify(chatCalls().at(-1)![0].messages);

  it('sends a few passages, not the whole class, and still finds the one that answers', async () => {
    const wholeClassChars = db.notes.reduce((sum, note) => sum + note.extracted_text.length, 0);
    expect(wholeClassChars).toBeGreaterThan(100_000);
    const response = await send('user-a', 'What is the hamster clause?', 1);
    expect(response.status).toBe(200);
    const sent = sourcesSentToModel();
    expect(sent).toContain('hamster clause is the answer');
    expect(sent).toContain('indexes.pdf');
    expect(sent.length).toBeLessThan(wholeClassChars / 3);
  });

  it('indexes notes that predate chunking, once', async () => {
    expect(db.note_chunks).toHaveLength(0);
    await send('user-a', 'What is the hamster clause?', 1);
    const after = db.note_chunks.length;
    expect(after).toBeGreaterThan(2);
    await send('user-a', 'And the joins?', 2);
    expect(db.note_chunks).toHaveLength(after);
  });

  it("never retrieves another user's chunks, even for the same words", async () => {
    db.notes.push({ id: 3, class_id: 99, owner_id: 'user-b', filename: 'theirs.pdf', file_type: 'application/pdf', image_url: 'x', extracted_text: 'The hamster clause belongs to someone else entirely.' });
    db.classes.push({ id: 99, owner_id: 'user-b' });
    await send('user-b', 'warm up', 1, SESSION).catch(() => undefined);   // user-b has no session here; ignored
    await send('user-a', 'What is the hamster clause?', 2);
    expect(sourcesSentToModel()).not.toContain('someone else entirely');
  });

  it('falls back to whole notes when search is unavailable', async () => {
    chunkTableExists = false;
    const response = await send('user-a', 'What is the hamster clause?', 1);
    expect(response.status).toBe(200);
    expect(sourcesSentToModel()).toContain('hamster clause is the answer');
  });

  it('gives the model opening passages when no word of the question appears in the notes', async () => {
    await send('user-a', 'zzzz qqqq xxxx', 1);
    expect(sourcesSentToModel()).toMatch(/\[Source: (joins|indexes)\.pdf, part 1\]/);
  });
});

describe('POST /api/chat embeddings', () => {
  beforeEach(() => {
    chunkTableExists = true;
    // Four unrelated notes come first so the "opening passages" fallback (3 notes) cannot reach the pets note.
    db.notes = [
      ...[1, 2, 3, 4].map((id) => ({ id, class_id: 10, owner_id: 'user-a', filename: `joins${id}.pdf`, file_type: 'application/pdf', image_url: 'x', extracted_text: `Joins combine rows from two tables on a key, variant ${id}.` })),
      { id: 5, class_id: 10, owner_id: 'user-a', filename: 'pets.pdf', file_type: 'application/pdf', image_url: 'x', extracted_text: 'The hamster clause says the cage must be cleaned weekly.' },
    ];
  });

  const sent = () => JSON.stringify(chatCalls().at(-1)![0].messages);

  it('makes no embedding calls unless ENABLE_EMBEDDINGS is true', async () => {
    await send('user-a', 'Tell me about the rodent rule', 1);
    expect(embeddingsCreate).not.toHaveBeenCalled();
    expect(sent()).not.toContain('hamster clause');   // no shared word, no vectors: keyword search alone cannot find it
  });

  it('finds a passage worded differently from the question when embeddings are on', async () => {
    process.env.ENABLE_EMBEDDINGS = 'true';
    await send('user-a', 'Tell me about the rodent rule', 1);
    expect(sent()).toContain('hamster clause');
    expect(db.note_chunks.every((chunk) => typeof chunk.embedding === 'string')).toBe(true);
  });

  it('embeds chunks that were saved without a vector', async () => {
    await send('user-a', 'joins', 1);   // indexed with embeddings off
    expect(db.note_chunks.every((chunk) => chunk.embedding === undefined)).toBe(true);
    process.env.ENABLE_EMBEDDINGS = 'true';
    await send('user-a', 'Tell me about the rodent rule', 2);
    expect(db.note_chunks.every((chunk) => typeof chunk.embedding === 'string')).toBe(true);
    expect(sent()).toContain('hamster clause');
  });

  it('still answers from keyword search when the embedding service fails', async () => {
    process.env.ENABLE_EMBEDDINGS = 'true';
    embeddingsCreate.mockRejectedValue(new Error('embeddings down'));
    const response = await send('user-a', 'What is the hamster clause?', 1);
    expect(response.status).toBe(200);
    expect(sent()).toContain('hamster clause');
  });
});
