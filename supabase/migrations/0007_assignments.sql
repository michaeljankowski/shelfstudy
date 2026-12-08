-- 0007_assignments.sql — a checklist of due work, one row per assignment.
--
-- An assignment belongs to one class. Its folder is the folder that class is in,
-- so it is not stored here: moving a class never leaves an assignment behind.
-- Deleting a class deletes its assignments.
-- due_date is a plain date. Assignments are not exams; classes.exam_date is a
-- separate, optional field and nothing here reads or writes it.

create table if not exists public.assignments (
  id          bigint generated always as identity primary key,
  owner_id    uuid    not null references auth.users(id) on delete cascade,
  class_id    bigint  not null references public.classes(id) on delete cascade,
  title       text    not null check (char_length(title) between 1 and 200),
  due_date    date    not null,
  done        boolean not null default false,
  created_at  timestamptz not null default now()
);

create index if not exists assignments_owner_class_due_idx
  on public.assignments (owner_id, class_id, due_date);

alter table public.assignments enable row level security;

-- The API writes with the service role, so the browser only needs to read its own rows.
drop policy if exists "owners read assignments" on public.assignments;
create policy "owners read assignments" on public.assignments
  for select using (owner_id = auth.uid());
