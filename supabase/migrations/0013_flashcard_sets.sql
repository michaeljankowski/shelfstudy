-- Remembers each flash card set, so a student can see earlier sets and carry on with an unfinished one.
-- The set id is the session id the answers are already logged under in review_log, so the grades of a
-- set come from that log and nothing is stored twice.
-- Run this by hand in the Supabase SQL editor after the new API code is running. Until it is run, sets
-- still build and can be studied, they just are not remembered.

create table if not exists public.flashcard_sets (
  id         uuid primary key,
  owner_id   uuid not null references auth.users(id) on delete cascade,
  class_id   bigint not null references public.classes(id) on delete cascade,
  prompt     text check (prompt is null or char_length(prompt) <= 500),
  created_at timestamptz not null default now()
);

-- Cards in set order. A card that is deleted drops out of its sets.
create table if not exists public.flashcard_set_cards (
  set_id       uuid not null references public.flashcard_sets(id) on delete cascade,
  flashcard_id bigint not null references public.flashcards(id) on delete cascade,
  owner_id     uuid not null references auth.users(id) on delete cascade,
  position     integer not null check (position >= 0),
  primary key (set_id, flashcard_id)
);

create index if not exists flashcard_sets_owner_class_idx on public.flashcard_sets (owner_id, class_id, created_at desc);
create index if not exists flashcard_set_cards_flashcard_idx on public.flashcard_set_cards (flashcard_id);

alter table public.flashcard_sets enable row level security;
alter table public.flashcard_set_cards enable row level security;

-- Read only, like the other flash card tables. The API writes with the service role.
create policy "owners read flashcard sets" on public.flashcard_sets
  for select using (owner_id = auth.uid());
create policy "owners read flashcard set cards" on public.flashcard_set_cards
  for select using (owner_id = auth.uid());
