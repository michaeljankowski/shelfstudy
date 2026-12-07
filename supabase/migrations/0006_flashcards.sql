-- Saved flashcards with their scheduling state, a log of every answer, and an optional exam date.
-- The scheduler stores time as timestamps here. The code turns them into days.
-- Run this by hand in the Supabase SQL editor after the new API code is running.

alter table public.classes add column if not exists exam_date date;

create table if not exists public.flashcards (
  id               bigint generated always as identity primary key,
  owner_id         uuid not null references auth.users(id) on delete cascade,
  class_id         bigint not null references public.classes(id) on delete cascade,
  note_id          bigint references public.notes(id) on delete set null,
  front            text not null check (char_length(front) between 1 and 1000),
  back             text not null check (char_length(back) between 1 and 2000),
  stability        double precision not null default 1 check (stability > 0),
  difficulty       double precision not null default 5 check (difficulty between 1 and 10),
  last_reviewed_at timestamptz not null default now(),
  due_at           timestamptz not null default now(),
  reps             integer not null default 0 check (reps >= 0),
  lapses           integer not null default 0 check (lapses >= 0),
  last_lapse_at    timestamptz,
  created_at       timestamptz not null default now()
);

-- One row per answer. counted is false for a card that comes back inside the same set,
-- because only the first answer changes the card. This table is the data the numbers
-- will be fitted on later. Every row keeps its own before and after numbers, so it stays
-- usable when the card or class is deleted (flashcard_id is just cleared). Deleting the
-- account still removes the rows through owner_id.
create table if not exists public.review_log (
  id                bigint generated always as identity primary key,
  owner_id          uuid not null references auth.users(id) on delete cascade,
  flashcard_id      bigint references public.flashcards(id) on delete set null,
  session_id        uuid not null,
  grade             text not null check (grade in ('again', 'hard', 'good', 'easy')),
  counted           boolean not null,
  reviewed_at       timestamptz not null default now(),
  elapsed_days      double precision not null check (elapsed_days >= 0),
  recall_before     double precision not null check (recall_before between 0 and 1),
  stability_before  double precision not null,
  stability_after   double precision not null,
  difficulty_before double precision not null,
  difficulty_after  double precision not null,
  interval_days     double precision not null,
  response_ms       integer check (response_ms is null or response_ms >= 0)
);

-- At most one counted answer per card per set, even if two requests arrive together.
create unique index if not exists review_log_first_answer_idx
  on public.review_log (flashcard_id, session_id)
  where counted;

create index if not exists flashcards_owner_class_due_idx on public.flashcards (owner_id, class_id, due_at);
create index if not exists flashcards_note_idx on public.flashcards (note_id);
create index if not exists review_log_owner_card_idx on public.review_log (owner_id, flashcard_id, reviewed_at);
create index if not exists review_log_session_idx on public.review_log (session_id);

alter table public.flashcards enable row level security;
alter table public.review_log enable row level security;

-- Read only. The API writes with the service role, which skips these policies, so a signed-in
-- user cannot write cards or log rows straight through the Supabase API (the log is fitting data).
create policy "owners read flashcards" on public.flashcards
  for select using (owner_id = auth.uid());
create policy "owners read review log" on public.review_log
  for select using (owner_id = auth.uid());
