-- 0011_note_chunks.sql — passages of each note, searchable by keyword and by meaning.
--
-- Chat used to send the full text of every note in a class with every message. It now searches
-- these chunks and sends only the best few. Chunks are built by the API (server/src/services/
-- chunker.ts): at upload, and lazily for notes that existed before this migration.
--
-- Before this runs, the API falls back to the old whole-notes behaviour, so nothing breaks.
-- The API connects with the service-role key, which skips row-level security, so every query and
-- both search functions take the owner explicitly. Because of that the functions are NOT callable
-- by anon/authenticated users: otherwise anyone could pass someone else's owner id.

create extension if not exists vector with schema extensions;

create table if not exists public.note_chunks (
  id          bigint generated always as identity primary key,
  note_id     bigint not null references public.notes(id) on delete cascade,
  class_id    bigint not null references public.classes(id) on delete cascade,
  owner_id    uuid   not null references auth.users(id) on delete cascade,
  chunk_index integer not null check (chunk_index >= 0),
  content     text   not null check (char_length(content) between 1 and 6000),
  -- keyword search: generated, so it can never drift from content
  tsv         tsvector generated always as (to_tsvector('english', content)) stored,
  -- meaning search: filled when embeddings are enabled; text-embedding-3-small is 1536 dimensions
  embedding   extensions.vector(1536),
  created_at  timestamptz not null default now(),
  unique (note_id, chunk_index)
);

create index if not exists note_chunks_owner_class_idx on public.note_chunks (owner_id, class_id);
create index if not exists note_chunks_tsv_idx on public.note_chunks using gin (tsv);
create index if not exists note_chunks_embedding_idx on public.note_chunks using hnsw (embedding extensions.vector_cosine_ops);

alter table public.note_chunks enable row level security;

-- p_query is a tsquery string the API builds from letters and digits joined with '|'.
create or replace function public.search_note_chunks(
  p_owner uuid, p_class bigint, p_query text, p_note bigint default null, p_limit integer default 8
) returns table (id bigint, note_id bigint, chunk_index integer, content text, score real)
language sql stable
set search_path = public, pg_temp
as $$
  select c.id, c.note_id, c.chunk_index, c.content, ts_rank_cd(c.tsv, q.query) as score
  from public.note_chunks c, to_tsquery('english', p_query) as q(query)
  where c.owner_id = p_owner
    and c.class_id = p_class
    and (p_note is null or c.note_id = p_note)
    and c.tsv @@ q.query
  order by score desc, c.note_id, c.chunk_index
  limit least(greatest(p_limit, 1), 50);
$$;

create or replace function public.match_note_chunks(
  p_owner uuid, p_class bigint, p_embedding extensions.vector(1536), p_note bigint default null, p_limit integer default 8
) returns table (id bigint, note_id bigint, chunk_index integer, content text, score real)
language sql stable
set search_path = public, extensions, pg_temp
as $$
  select c.id, c.note_id, c.chunk_index, c.content, (1 - (c.embedding <=> p_embedding))::real as score
  from public.note_chunks c
  where c.owner_id = p_owner
    and c.class_id = p_class
    and (p_note is null or c.note_id = p_note)
    and c.embedding is not null
  order by c.embedding <=> p_embedding
  limit least(greatest(p_limit, 1), 50);
$$;

revoke execute on function public.search_note_chunks(uuid, bigint, text, bigint, integer) from public, anon, authenticated;
revoke execute on function public.match_note_chunks(uuid, bigint, extensions.vector, bigint, integer) from public, anon, authenticated;
grant execute on function public.search_note_chunks(uuid, bigint, text, bigint, integer) to service_role;
grant execute on function public.match_note_chunks(uuid, bigint, extensions.vector, bigint, integer) to service_role;
