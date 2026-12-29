import { randomUUID } from 'node:crypto';
import { Router } from 'express';
import { supabase } from '../config/supabase.js';
import { authenticatedUserId } from '../middleware/auth.js';
import { chunkText } from '../services/chunker.js';
import { chunkSources, limitToNotes, passageOf, type ChunkRow } from '../services/flashcardSources.js';
import { generateCardsFromText, generateFlashcards, hasUsefulText } from '../services/openai.js';
import { indexNote, searchChunks } from '../services/retrieval.js';
import { buildTsQuery } from '../services/retrievalQuery.js';
import {
  DEFAULT_CONFIG, buildSet, chooseSetSize, newCard, reaskGap, recall, review,
  type CardState, type Grade, type SetCard, type SourceInfo,
} from '../services/scheduler.js';

const router = Router();

const DAY_MS = 86_400_000;
const GRADES: Grade[] = ['again', 'hard', 'good', 'easy'];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MAX_PROMPT_LENGTH = 500;
const MAX_RESPONSE_MS = 600_000;
const UNIQUE_VIOLATION = '23505';
const MAX_CARDS_LOADED = 2_000;
const MAX_GENERATION_NOTES = 4;   // every note in a set is one model call
const MAX_FRONTS_SENT = 20;       // fronts sent to the model so it does not repeat a card
const IMAGE_NOTE_CAPACITY = 5;    // images have no text until they are read, so guess
const MAX_CHUNKS_LOADED = 5_000;
const FOCUS_PASSAGES = 12;        // passages that match a prompt, offered for new cards
const PASSAGE_SEPARATOR = '\n\n---\n\n';

const CARD_COLUMNS = 'id, class_id, note_id, chunk_index, front, back, stability, difficulty, last_reviewed_at, due_at, reps, lapses, last_lapse_at';

interface CardRow {
  id: number;
  class_id: number;
  note_id: number | null;
  chunk_index: number | null;
  front: string;
  back: string;
  stability: number;
  difficulty: number;
  last_reviewed_at: string;
  due_at: string;
  reps: number;
  lapses: number;
  last_lapse_at: string | null;
}

const toDays = (iso: string) => new Date(iso).getTime() / DAY_MS;
const toIso = (days: number) => new Date(days * DAY_MS).toISOString();

function isPositiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

// The exam date is the deadline. A date that already passed is ignored.
function deadlineDays(examDate: unknown, nowDays: number): number | undefined {
  if (typeof examDate !== 'string') return undefined;
  const days = Date.parse(`${examDate}T23:59:59Z`) / DAY_MS;
  return Number.isFinite(days) && days > nowDays ? days : undefined;
}

// Until sources can be marked one by one, every card in a class with an exam is an exam card.
function toCardState(row: CardRow, onExam: boolean): CardState {
  return {
    S: row.stability,
    D: row.difficulty,
    last: toDays(row.last_reviewed_at),
    due: toDays(row.due_at),
    reps: row.reps,
    lapses: row.lapses,
    lastLapse: row.last_lapse_at ? toDays(row.last_lapse_at) : null,
    onExam,
  };
}

interface NoteRow {
  id: number;
  file_type: string;
  extracted_text: string | null;
}

// The passages of the class's notes. A note from before chunking is split now, the same way
// indexNote splits it, so a failed save only costs searching it later, not this set.
async function classPassages(ownerId: string, classId: number, textNotes: NoteRow[]): Promise<ChunkRow[]> {
  const { data, error } = await supabase.from('note_chunks').select('note_id, chunk_index, content')
    .eq('owner_id', ownerId).eq('class_id', classId)
    .order('note_id', { ascending: true }).order('chunk_index', { ascending: true })
    .limit(MAX_CHUNKS_LOADED);
  if (error) throw error;
  const passages = (data ?? []) as ChunkRow[];
  const indexed = new Set(passages.map((row) => row.note_id));
  for (const note of textNotes) {
    if (indexed.has(note.id)) continue;
    passages.push(...chunkText(note.extracted_text ?? '').map(({ index, content }) => ({ note_id: note.id, chunk_index: index, content })));
    await indexNote({ id: note.id, class_id: classId, owner_id: ownerId, extracted_text: note.extracted_text })
      .catch((indexError) => console.error('Could not index note for flashcards:', indexError?.message ?? indexError));
  }
  return passages;
}

// The passages that match the prompt, or null when none do or search is unavailable.
async function focusPassages(ownerId: string, classId: number, focus: string): Promise<Set<string> | null> {
  const tsQuery = buildTsQuery([focus]);
  if (!tsQuery) return null;
  try {
    const hits = await searchChunks(ownerId, classId, tsQuery, undefined, FOCUS_PASSAGES);
    return hits.length ? new Set(hits.map((hit) => `${hit.noteId}:${hit.chunkIndex}`)) : null;
  } catch (error: any) {
    console.error('Flashcard focus search failed:', error?.message ?? error);
    return null;
  }
}

// Builds the next set. Existing cards come from the scheduler's mix. New cards are made
// from the notes that have the most left to ask, then saved so they can be scheduled.
router.post('/sets', async (req, res) => {
  try {
    const ownerId = authenticatedUserId(req);
    const classId = Number(req.body?.classId);
    const requestedSize = req.body?.size === undefined ? undefined : Number(req.body.size);
    const prompt = req.body?.prompt === undefined ? undefined : req.body.prompt;

    if (!isPositiveInteger(classId)) return res.status(400).json({ error: 'classId must be a positive integer' });
    if (requestedSize !== undefined && !isPositiveInteger(requestedSize)) return res.status(400).json({ error: 'size must be a positive integer' });
    if (prompt !== undefined && (typeof prompt !== 'string' || prompt.trim().length > MAX_PROMPT_LENGTH)) {
      return res.status(400).json({ error: `prompt must be ${MAX_PROMPT_LENGTH} characters or fewer` });
    }
    const focus = typeof prompt === 'string' && prompt.trim() ? prompt.trim() : undefined;

    const { data: cls } = await supabase.from('classes').select('id, exam_date').eq('id', classId).eq('owner_id', ownerId).maybeSingle();
    if (!cls) return res.status(404).json({ error: 'Class not found' });

    const nowDays = Date.now() / DAY_MS;
    const deadline = deadlineDays(cls.exam_date, nowDays);

    const [notesResult, cardsResult] = await Promise.all([
      supabase.from('notes').select('id, file_type, extracted_text').eq('class_id', classId).eq('owner_id', ownerId),
      supabase.from('flashcards').select(CARD_COLUMNS).eq('class_id', classId).eq('owner_id', ownerId).limit(MAX_CARDS_LOADED),
    ]);
    if (notesResult.error) throw notesResult.error;
    if (cardsResult.error) throw cardsResult.error;
    const notes = (notesResult.data ?? []) as NoteRow[];
    const rows = (cardsResult.data ?? []) as CardRow[];

    // What is left to ask is counted per passage of a note. A note with no readable text yet (an
    // unread image or scan) is one source whose size is guessed, as before passages existed.
    const { charsPerCard } = DEFAULT_CONFIG.set;
    const textNotes = notes.filter((note) => hasUsefulText(note.extracted_text));
    let passages = chunkSources(await classPassages(ownerId, classId, textNotes), rows, charsPerCard);
    const cardsPerNote = new Map<number, number>();
    for (const row of rows) if (row.note_id !== null) cardsPerNote.set(row.note_id, (cardsPerNote.get(row.note_id) ?? 0) + 1);
    const chars = (note: NoteRow) => note.extracted_text?.trim().length ?? 0;
    let wholeNotes = notes
      .filter((note) => !hasUsefulText(note.extracted_text))
      .map((note) => {
        const total = chars(note) > 0 ? Math.ceil(chars(note) / charsPerCard) : note.file_type.startsWith('image/') ? IMAGE_NOTE_CAPACITY : 0;
        return { noteId: note.id, chunkIndex: null, content: null, capacity: Math.max(0, total - (cardsPerNote.get(note.id) ?? 0)) };
      });

    // A prompt narrows new cards to the passages about it. A note with no text cannot be searched,
    // so it is left out when some passage matched.
    const wanted = focus ? await focusPassages(ownerId, classId, focus) : null;
    if (wanted) {
      passages = passages.filter((source) => wanted.has(`${source.noteId}:${source.chunkIndex}`));
      wholeNotes = [];
    }

    const sources = limitToNotes<{ noteId: number; chunkIndex: number | null; content: string | null; capacity: number }>(
      [...passages, ...wholeNotes], MAX_GENERATION_NOTES,
    );
    const sourceInfos: SourceInfo[] = sources.map((source, i) => ({ id: i + 1, unaskedCapacity: source.capacity, onExam: deadline !== undefined }));

    const size = chooseSetSize(requestedSize, notes.reduce((sum, note) => sum + chars(note), 0));
    const setCards: SetCard[] = rows.map((row) => ({ ...toCardState(row, deadline !== undefined), id: row.id, noteId: row.note_id ?? 0 }));
    const plan = buildSet({ cards: setCards, sources: sourceInfos, size, now: nowDays, deadline });

    // One model call per note: its chosen passages go together, and each card is matched back to
    // the passage its evidence quote came from.
    const perNote = new Map<number, { chunkIndex: number | null; content: string | null; count: number }[]>();
    for (const { sourceId, count } of plan.generate) {
      const source = sources[sourceId - 1];
      perNote.set(source.noteId, [...(perNote.get(source.noteId) ?? []), { chunkIndex: source.chunkIndex, content: source.content, count }]);
    }

    const created: { noteId: number; chunkIndex: number | null; front: string; back: string }[] = [];
    for (const [noteId, targets] of perNote) {
      const count = targets.reduce((sum, target) => sum + target.count, 0);
      const fronts = rows.filter((row) => row.note_id === noteId).slice(-MAX_FRONTS_SENT).map((row) => row.front);
      const numCards = Math.min(20, count);
      try {
        const chosen = targets.flatMap(({ chunkIndex, content }) => chunkIndex === null || content === null ? [] : [{ chunkIndex, content }]);
        if (chosen.length === 0) {
          const made = await generateFlashcards(classId, ownerId, { numCards, noteId, focus, excludeFronts: fronts });
          created.push(...made.map((card) => ({ noteId, chunkIndex: null, front: card.front, back: card.back })));
        } else {
          const text = chosen.map(({ content }) => content).join(PASSAGE_SEPARATOR);
          const { usable } = await generateCardsFromText(text, { numCards, focus, excludeFronts: fronts });
          created.push(...usable.slice(0, numCards).map((card) => ({
            noteId, chunkIndex: passageOf(card.evidence, chosen), front: card.front, back: card.back,
          })));
        }
      } catch (error: any) {
        // only the status, the full error can carry a signed link
        console.error('Flashcard generation error:', error?.status ?? error?.code ?? error?.name);
      }
    }

    let saved: { id: number; front: string; back: string }[] = [];
    if (created.length > 0) {
      const fresh = newCard(nowDays, deadline !== undefined);
      const { data, error } = await supabase
        .from('flashcards')
        .insert(created.map((card) => ({
          owner_id: ownerId,
          class_id: classId,
          note_id: card.noteId,
          chunk_index: card.chunkIndex,
          front: card.front.slice(0, 1000),
          back: card.back.slice(0, 2000),
          stability: fresh.S,
          difficulty: fresh.D,
          last_reviewed_at: toIso(fresh.last),
          due_at: toIso(fresh.due),
        })))
        .select('id, front, back');
      if (error) throw error;
      saved = (data ?? []) as typeof saved;
    }

    const reused = plan.reuse.map((id) => rows.find((row) => row.id === id)).filter((row): row is CardRow => Boolean(row));
    const cards = [...reused.map(({ id, front, back }) => ({ id, front, back })), ...saved];

    if (cards.length === 0) {
      return plan.generate.length > 0
        ? res.status(502).json({ error: 'Could not make flashcards right now' })
        : res.status(409).json({ error: 'Nothing to study yet. Upload a source first.' });
    }
    res.json({ sessionId: randomUUID(), size: cards.length, cards });
  } catch (error: any) {
    console.error('Error building flashcard set:', error?.message);
    res.status(500).json({ error: 'Failed to build flashcard set' });
  }
});

// One answer. Only the first answer to a card in a set changes the card.
// The reply says when a missed card should come back, so the server keeps no set state.
router.post('/:id/review', async (req, res) => {
  try {
    const ownerId = authenticatedUserId(req);
    const id = Number(req.params.id);
    const { grade, sessionId, responseMs } = req.body ?? {};

    if (!isPositiveInteger(id)) return res.status(400).json({ error: 'Invalid flashcard id' });
    if (!GRADES.includes(grade)) return res.status(400).json({ error: 'grade must be again, hard, good or easy' });
    if (typeof sessionId !== 'string' || !UUID.test(sessionId)) return res.status(400).json({ error: 'sessionId must be a UUID' });
    if (responseMs !== undefined && (!Number.isSafeInteger(responseMs) || responseMs < 0 || responseMs > MAX_RESPONSE_MS)) {
      return res.status(400).json({ error: 'responseMs must be a whole number of milliseconds' });
    }

    const { data } = await supabase.from('flashcards').select(CARD_COLUMNS).eq('id', id).eq('owner_id', ownerId).maybeSingle();
    if (!data) return res.status(404).json({ error: 'Flashcard not found' });
    const row = data as CardRow;

    const { data: cls } = await supabase.from('classes').select('exam_date').eq('id', row.class_id).eq('owner_id', ownerId).maybeSingle();
    const now = Date.now() / DAY_MS;
    const deadline = deadlineDays(cls?.exam_date, now);
    const before = toCardState(row, deadline !== undefined);

    const { data: counted } = await supabase.from('review_log').select('id')
      .eq('owner_id', ownerId).eq('flashcard_id', id).eq('session_id', sessionId).eq('counted', true).maybeSingle();
    const { data: misses } = await supabase.from('review_log').select('id')
      .eq('owner_id', ownerId).eq('flashcard_id', id).eq('session_id', sessionId).eq('grade', 'again');

    const next = review(before, grade, now, deadline);
    const logRow = (isCounted: boolean) => {
      const after = isCounted ? next : before;
      return {
        owner_id: ownerId,
        flashcard_id: id,
        session_id: sessionId,
        grade,
        counted: isCounted,
        elapsed_days: Math.max(0, now - before.last),
        recall_before: recall(before, now),
        stability_before: before.S,
        stability_after: after.S,
        difficulty_before: before.D,
        difficulty_after: after.D,
        interval_days: Math.max(0, after.due - now),
        response_ms: responseMs ?? null,
      };
    };

    // The counted log row is written first. The unique index lets only one answer per card per
    // set claim it, and a failed write leaves the card alone, so a retry cannot count twice.
    let isCounted = false;
    let loggedId: number | null = null;
    if (!counted) {
      const { data: claimed, error: claimError } = await supabase.from('review_log').insert(logRow(true)).select('id').maybeSingle();
      if (!claimError) {
        isCounted = true;
        loggedId = claimed?.id ?? null;
      } else if (claimError.code !== UNIQUE_VIOLATION) {
        throw claimError;
      }
    }

    if (isCounted) {
      // the reps check covers an answer from a different set landing on the same card
      const { data: updated, error: updateError } = await supabase
        .from('flashcards')
        .update({
          stability: next.S,
          difficulty: next.D,
          last_reviewed_at: toIso(next.last),
          due_at: toIso(next.due),
          reps: next.reps,
          lapses: next.lapses,
          last_lapse_at: next.lastLapse === null ? null : toIso(next.lastLapse),
        })
        .eq('id', id)
        .eq('owner_id', ownerId)
        .eq('reps', row.reps)
        .select('id')
        .maybeSingle();
      if (updateError || !updated) {
        // the card did not change, so the log must not say it did
        isCounted = false;
        const { error: undoError } = await supabase.from('review_log').update(logRow(false)).eq('id', loggedId).eq('owner_id', ownerId);
        if (updateError) throw updateError;
        if (undoError) throw undoError;
      }
    } else {
      const { error: logError } = await supabase.from('review_log').insert(logRow(false));
      if (logError) throw logError;
    }

    const after = isCounted ? next : before;
    const missCount = (misses?.length ?? 0) + (grade === 'again' ? 1 : 0);
    res.json({
      counted: isCounted,
      dueAt: toIso(after.due),
      requeueAfter: grade === 'again' ? reaskGap(missCount) : null,
    });
  } catch (error: any) {
    console.error('Error saving flashcard review:', error?.message);
    res.status(500).json({ error: 'Failed to save the answer' });
  }
});

export default router;
