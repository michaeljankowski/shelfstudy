-- 0009_study_session_pause.sql — let a study session be paused and resumed.
--
-- paused_at is set while the session is paused and null otherwise.
-- paused_ms is the total time already spent paused in earlier pauses.
-- Time studied = (ended_at, else paused_at, else now) - started_at - paused_ms.
-- The server stamps both columns; the browser never sends a time.
--
-- The 12 hour limit from 0008 now applies to time studied, not wall-clock time,
-- because a session with breaks can last longer than 12 hours on the clock.

alter table public.study_sessions
  add column if not exists paused_at timestamptz,
  add column if not exists paused_ms bigint not null default 0;

-- 0008's two check constraints were unnamed. Drop every check on the table (there are
-- only those two) and add the rules back with names, so they can be referred to later.
do $$
declare c record;
begin
  for c in
    select conname from pg_constraint
    where conrelid = 'public.study_sessions'::regclass and contype = 'c'
  loop
    execute format('alter table public.study_sessions drop constraint %I', c.conname);
  end loop;
end $$;

alter table public.study_sessions
  add constraint study_sessions_end_after_start
    check (ended_at is null or ended_at >= started_at),
  add constraint study_sessions_studied_cap
    check (ended_at is null or ended_at - started_at - paused_ms * interval '1 millisecond' <= interval '12 hours'),
  add constraint study_sessions_paused_ms_positive
    check (paused_ms >= 0),
  -- a finished session is not paused
  add constraint study_sessions_paused_only_while_running
    check (paused_at is null or ended_at is null);
