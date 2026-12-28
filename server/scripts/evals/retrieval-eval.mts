// Retrieval eval: for each question, does keyword search return a chunk containing the answer?
//
// Runs the real search_note_chunks SQL function (migration 0011) in a Postgres container, with
// the real chunker and query builder, so a change to any of the three shows up in the numbers.
// Keyword mode makes no OpenAI calls. Set EVAL_EMBEDDINGS=1 (and OPENAI_API_KEY) to also score
// hybrid search: about 35 embedding calls, well under a cent. Never run by CI.
//
//   docker run -d --name shelf-pg -e POSTGRES_PASSWORD=test -p 54329:5432 pgvector/pgvector:pg16
//   cd server && npx tsx scripts/evals/retrieval-eval.mts
//
// The corpus is small, so chunk size and k are scaled down to match: ~35 chunks and k=3 stand in
// for a class with hundreds of chunks and k=8. Treat the absolute numbers as a regression baseline,
// not a claim about production quality.

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { chunkText } from '../../src/services/chunker.js';
import 'dotenv/config';
import { embedTexts, toVectorLiteral } from '../../src/services/embeddings.js';
import { buildTsQuery, fuseRankings, MIN_VECTOR_SIMILARITY, RetrievedChunk } from '../../src/services/retrievalQuery.js';
import { NOTES, QUESTIONS } from './retrieval-fixtures.js';

const CONTAINER = process.env.EVAL_PG_CONTAINER ?? 'shelf-pg';
const DOCKER = process.env.DOCKER_BIN ?? '/Applications/Docker.app/Contents/Resources/bin/docker';
const DB = 'shelf_retrieval_eval';
const K = Number(process.env.EVAL_K ?? 3);
const WITH_EMBEDDINGS = process.env.EVAL_EMBEDDINGS === '1';
const CHUNK = { targetChars: 600, overlapChars: 80, maxChars: 900 };
const OWNER = '00000000-0000-0000-0000-00000000000e';

function psql(sql: string, database = DB): string {
  return execFileSync(DOCKER, ['exec', '-i', CONTAINER, 'psql', '-U', 'postgres', '-d', database, '-v', 'ON_ERROR_STOP=1', '-q', '-At', '-F', '\t'], {
    input: sql, encoding: 'utf8',
  });
}
const quote = (text: string) => `$q$${text.replaceAll('$q$', '')}$q$`;
const normalize = (text: string) => text.toLowerCase().replace(/\s+/g, ' ');

psql(`drop database if exists ${DB}`, 'postgres');
psql(`create database ${DB}`, 'postgres');
// Stand-ins for what Supabase provides: the auth schema, the tables 0011 references, and its roles.
psql(`
  create schema auth; create schema extensions;
  create table auth.users (id uuid primary key);
  create table public.classes (id bigint generated always as identity primary key);
  create table public.notes (id bigint generated always as identity primary key, class_id bigint, owner_id uuid, filename text, extracted_text text);
`);
for (const role of ['anon', 'authenticated', 'service_role']) {
  // Roles are cluster-wide, so they may already exist from an earlier run.
  psql(`do $$ begin create role ${role}; exception when duplicate_object then null; end $$;`, 'postgres');
}
const migration = readFileSync(new URL('../../../supabase/migrations/0011_note_chunks.sql', import.meta.url), 'utf8');
psql(migration);

psql(`insert into auth.users values ('${OWNER}'); insert into public.classes default values;`);
let totalChunks = 0;
let corpusChars = 0;
const stored: Array<{ id: number; content: string }> = [];
for (const note of NOTES) {
  const noteId = Number(psql(`insert into public.notes (class_id, owner_id, filename, extracted_text) values (1, '${OWNER}', ${quote(note.filename)}, ${quote(note.text)}) returning id;`).trim());
  corpusChars += note.text.length;
  const chunks = chunkText(note.text, CHUNK);
  totalChunks += chunks.length;
  for (const chunk of chunks) {
    const id = Number(psql(`insert into public.note_chunks (note_id, class_id, owner_id, chunk_index, content) values (${noteId}, 1, '${OWNER}', ${chunk.index}, ${quote(chunk.content)}) returning id;`).trim());
    stored.push({ id, content: chunk.content });
  }
}
if (WITH_EMBEDDINGS) {
  const vectors = await embedTexts(stored.map(({ content }) => content));
  stored.forEach(({ id }, i) => psql(`update public.note_chunks set embedding = '${toVectorLiteral(vectors[i])}'::extensions.vector where id = ${id};`));
}

const parseRows = (output: string): RetrievedChunk[] => output.split('\n').filter(Boolean).map((line) => {
  const [id, noteId, chunkIndex, score, content] = line.split('\t');
  return { id: Number(id), noteId: Number(noteId), chunkIndex: Number(chunkIndex), score: Number(score), content };
});

interface Result { question: string; kind: string; keyword: boolean; hybrid: boolean | null; sentChars: number; query: string | null; best: string }
const results: Result[] = [];
for (const { question, answer, kind } of QUESTIONS) {
  const query = buildTsQuery([question]);
  const keywordRows = query
    ? parseRows(psql(`select id, note_id, chunk_index, score, replace(content, E'\\n', ' ') from public.search_note_chunks('${OWNER}', 1, ${quote(query)}, null, ${K});`))
    : [];
  const contains = (rows: RetrievedChunk[]) => rows.some((row) => normalize(row.content).includes(normalize(answer)));

  let hybrid: boolean | null = null;
  if (WITH_EMBEDDINGS) {
    const [vector] = await embedTexts([question]);
    const vectorRows = parseRows(psql(`select id, note_id, chunk_index, score, replace(content, E'\\n', ' ') from public.match_note_chunks('${OWNER}', 1, '${toVectorLiteral(vector)}'::extensions.vector, null, ${K});`))
      .filter((row) => row.score >= MIN_VECTOR_SIMILARITY);
    hybrid = contains(fuseRankings([keywordRows, vectorRows], K));
  }
  results.push({
    question, kind, query, keyword: contains(keywordRows), hybrid,
    sentChars: keywordRows.reduce((sum, row) => sum + row.content.length, 0),
    best: keywordRows[0] ? `note ${keywordRows[0].noteId} part ${keywordRows[0].chunkIndex + 1}` : '(no match)',
  });
}

const pct = (n: number, d: number) => (d === 0 ? 'n/a' : `${((100 * n) / d).toFixed(0)}% (${n}/${d})`);
const of = (kind?: string) => results.filter((r) => !kind || r.kind === kind);
const hits = (field: 'keyword' | 'hybrid', kind?: string) => of(kind).filter((r) => r[field]).length;
const meanSent = Math.round(results.reduce((sum, r) => sum + r.sentChars, 0) / results.length);

console.log(`\nRetrieval eval, k=${K}`);
console.log(`Corpus: ${NOTES.length} notes, ${totalChunks} chunks, ${corpusChars} characters. Chunk target ${CHUNK.targetChars} chars.\n`);
const header = WITH_EMBEDDINGS ? '                 keyword        hybrid' : '                 keyword';
console.log(header);
for (const [label, kind] of [['all', undefined], ['lexical', 'lexical'], ['paraphrase', 'paraphrase']] as const) {
  const keyword = pct(hits('keyword', kind), of(kind).length).padEnd(14);
  console.log(`recall@${K} ${label.padEnd(10)} ${keyword}${WITH_EMBEDDINGS ? ` ${pct(hits('hybrid', kind), of(kind).length)}` : ''}`);
}
console.log(`\nContext sent per question (keyword): ~${meanSent} chars, versus ${corpusChars} for the whole class (${((100 * meanSent) / corpusChars).toFixed(0)}%).`);

const missesOf = (field: 'keyword' | 'hybrid') => results.filter((r) => !r[field]);
for (const field of WITH_EMBEDDINGS ? (['keyword', 'hybrid'] as const) : (['keyword'] as const)) {
  const misses = missesOf(field);
  if (!misses.length) continue;
  console.log(`\n${field} misses:`);
  for (const miss of misses) console.log(`  [${miss.kind}] ${miss.question}\n      query: ${miss.query ?? '(none)'}   top keyword result: ${miss.best}`);
}

const floor = Number(process.env.EVAL_MIN_LEXICAL_RECALL ?? 0.85);
if (hits('keyword', 'lexical') / of('lexical').length < floor) {
  console.error(`\nFAIL: lexical recall below ${floor}`);
  process.exit(1);
}
