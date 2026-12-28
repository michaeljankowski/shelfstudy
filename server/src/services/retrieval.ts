import { supabase } from '../config/supabase.js';
import { chunkText } from './chunker.js';
import { embedTexts, embeddingsEnabled, toVectorLiteral } from './embeddings.js';
import { MIN_VECTOR_SIMILARITY, RETRIEVAL_LIMIT, RetrievedChunk } from './retrievalQuery.js';

const INSERT_BATCH = 100;

function toChunk(row: { id: number; note_id: number; chunk_index: number; content: string; score: number }): RetrievedChunk {
  return { id: row.id, noteId: row.note_id, chunkIndex: row.chunk_index, content: row.content, score: row.score };
}

// Throws if the search is unavailable (for example, migration 0011 has not run); the caller falls
// back to sending whole notes.
export async function searchChunks(
  ownerId: string, classId: number, tsQuery: string, noteId?: number, limit = RETRIEVAL_LIMIT,
): Promise<RetrievedChunk[]> {
  const { data, error } = await supabase.rpc('search_note_chunks', {
    p_owner: ownerId, p_class: classId, p_query: tsQuery, p_note: noteId ?? null, p_limit: limit,
  });
  if (error) throw error;
  return (data ?? []).map(toChunk);
}

// For a question that shares no words with the notes ("explain that again"): the opening passages
// of the selected note or, failing that, of the class's notes, so the model still has something.
export async function openingChunks(ownerId: string, classId: number, noteId?: number, limit = 3): Promise<RetrievedChunk[]> {
  let query = supabase.from('note_chunks').select('id,note_id,chunk_index,content')
    .eq('owner_id', ownerId).eq('class_id', classId).eq('chunk_index', 0);
  if (noteId !== undefined) query = query.eq('note_id', noteId);
  const { data, error } = await query.order('note_id', { ascending: true }).limit(limit);
  if (error) throw error;
  return (data ?? []).map((row) => toChunk({ ...row, score: 0 }));
}

// Ids of the class's notes that already have chunks. Throws if the table is unavailable.
export async function indexedNoteIds(ownerId: string, classId: number): Promise<Set<number>> {
  const { data, error } = await supabase.from('note_chunks').select('note_id')
    .eq('owner_id', ownerId).eq('class_id', classId);
  if (error) throw error;
  return new Set((data ?? []).map((row: { note_id: number }) => row.note_id));
}

// Replaces a note's chunks. Called after upload and, for notes that predate chunking, the first
// time their class is chatted about.
export async function indexNote(note: { id: number; class_id: number; owner_id: string; extracted_text: string | null }): Promise<number> {
  const chunks = chunkText(note.extracted_text ?? '');
  const { error: deleteError } = await supabase.from('note_chunks').delete().eq('note_id', note.id).eq('owner_id', note.owner_id);
  if (deleteError) throw deleteError;
  // A failed embedding call must not block the note: it is saved without vectors and filled in later.
  const vectors = embeddingsEnabled() && chunks.length
    ? await embedTexts(chunks.map(({ content }) => content)).catch((embedError) => {
      console.error('Could not embed chunks:', embedError?.message ?? embedError);
      return null;
    })
    : null;
  for (let start = 0; start < chunks.length; start += INSERT_BATCH) {
    const rows = chunks.slice(start, start + INSERT_BATCH).map(({ index, content }, offset) => ({
      note_id: note.id, class_id: note.class_id, owner_id: note.owner_id, chunk_index: index, content,
      ...(vectors ? { embedding: toVectorLiteral(vectors[start + offset]) } : {}),
    }));
    const { error } = await supabase.from('note_chunks').insert(rows);
    if (error) throw error;
  }
  return chunks.length;
}

// Chunks nearest in meaning to the query vector. Throws if search is unavailable.
export async function matchChunks(
  ownerId: string, classId: number, queryVector: number[], noteId?: number, limit = RETRIEVAL_LIMIT,
): Promise<RetrievedChunk[]> {
  const { data, error } = await supabase.rpc('match_note_chunks', {
    p_owner: ownerId, p_class: classId, p_embedding: toVectorLiteral(queryVector), p_note: noteId ?? null, p_limit: limit,
  });
  if (error) throw error;
  return (data ?? []).map(toChunk).filter((chunk: RetrievedChunk) => chunk.score >= MIN_VECTOR_SIMILARITY);
}

// Embeds chunks that were saved without a vector (indexed before embeddings were turned on, or
// after a failed call). Bounded per request so one chat message never pays for a whole library.
export async function embedMissingChunks(ownerId: string, classId: number, max = 100): Promise<number> {
  const { data, error } = await supabase.from('note_chunks').select('id,content')
    .eq('owner_id', ownerId).eq('class_id', classId).is('embedding', null).limit(max);
  if (error) throw error;
  if (!data?.length) return 0;
  const vectors = await embedTexts(data.map((row: { content: string }) => row.content));
  await Promise.all(data.map((row: { id: number }, i: number) =>
    supabase.from('note_chunks').update({ embedding: toVectorLiteral(vectors[i]) }).eq('id', row.id).eq('owner_id', ownerId)));
  return data.length;
}
