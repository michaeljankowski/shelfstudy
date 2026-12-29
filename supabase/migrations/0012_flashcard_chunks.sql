-- 0012_flashcard_chunks.sql — which passage of its note each flash card was made from.
--
-- The set builder used to guess how much of a note was still unasked from the note's length. With
-- the passage recorded it counts per passage. Chunk rows are deleted and rebuilt whenever a note is
-- re-indexed, so a card stores the passage's position (note_id, chunk_index), not its row id.
-- Cards made before this stay null; the API counts them against their note's first passages.
-- Run this in the Supabase SQL editor BEFORE starting the API code that reads chunk_index.

alter table public.flashcards
  add column if not exists chunk_index integer check (chunk_index >= 0);
