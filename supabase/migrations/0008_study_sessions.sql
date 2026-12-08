-- 0008_study_sessions.sql — one row per stretch of study time.
--
-- The server stamps started_at when a session starts and ended_at when it stops;
-- the browser never sends a duration, so totals cannot be inflated from the client.
-- A session may be linked to a class. Deleting the class keeps the time and clears
-- the link, so history does not shrink when a class is removed.
-- A running session has ended_at null. At most one can run per user.

create table if not exists public.study_sessions (
  id          bigint generated always as identity primary key,
  owner_id    uuid   not null references auth.users(id) on delete cascade,
  class_id    bigint references public.classes(id) on delete set null,
  started_at  timestamptz not null default now(),
  ended_at    timestamptz,
  check (ended_at is null or ended_at >= started_at),
  -- a forgotten timer must not log days of studying; the API clamps to this same limit
  check (ended_at is null or ended_at <= started_at + interval '12 hours')
);

-- the database, not the app, guarantees one running session per user (two tabs, double click)
create unique index if not exists study_sessions_one_running_idx
  on public.study_sessions (owner_id) where ended_at is null;

create index if not exists study_sessions_owner_started_idx
  on public.study_sessions (owner_id, started_at desc);

alter table public.study_sessions enable row level security;

-- The API writes with the service role, so the browser only needs to read its own rows.
drop policy if exists "owners read study sessions" on public.study_sessions;
create policy "owners read study sessions" on public.study_sessions
  for select using (owner_id = auth.uid());
