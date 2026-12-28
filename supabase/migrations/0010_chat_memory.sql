-- 0010_chat_memory.sql — a running summary per chat, so a long conversation keeps its early facts.
--
-- summary holds the model-written digest of every message up to and including
-- summary_through_message_id. Messages after that id are sent to the model word for word.
-- Both are null until a chat grows past the history budget (see server/src/services/chatContext.ts).
-- The API tolerates these columns being absent: until this runs, chats work as before and the
-- summary is simply never saved.

alter table public.chat_sessions
  add column if not exists summary text,
  add column if not exists summary_through_message_id bigint;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'chat_sessions_summary_length') then
    alter table public.chat_sessions
      add constraint chat_sessions_summary_length check (summary is null or char_length(summary) <= 4000);
  end if;
end $$;
