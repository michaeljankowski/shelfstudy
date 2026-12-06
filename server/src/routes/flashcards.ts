import { randomUUID } from 'node:crypto';
import { Router } from 'express';
import { supabase } from '../config/supabase.js';
import { authenticatedUserId } from '../middleware/auth.js';
import { generateFlashcards } from '../services/openai.js';
import {
  DEFAULT_CONFIG, buildSet, chooseSetSize, newCard, reaskGap, recall, review,
  type CardState, type Grade, type NoteInfo, type SetCard,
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

const CARD_COLUMNS = 'id, class_id, note_id, front, back, stability, difficulty, last_reviewed_at, due_at, reps, lapses, last_lapse_at';

interface CardRow {
  id: number;
  class_id: number;
  note_id: number | null;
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
    const notes = (notesResult.data ?? []) as { id: number; file_type: string; extracted_text: string | null }[];
    const rows = (cardsResult.data ?? []) as CardRow[];

    // How much each note still has to give: its length in cards, minus the cards it already has.
    // This is a rough guess until sources are split into smaller pieces.
    const cardsPerNote = new Map<number, number>();
    for (const row of rows) if (row.note_id !== null) cardsPerNote.set(row.note_id, (cardsPerNote.get(row.note_id) ?? 0) + 1);
    const chars = (note: { extracted_text: string | null }) => note.extracted_text?.trim().length ?? 0;
    const noteInfos: NoteInfo[] = notes
      .map((note) => {
        const total = chars(note) > 0 ? Math.ceil(chars(note) / DEFAULT_CONFIG.set.charsPerCard) : note.file_type.startsWith('image/') ? IMAGE_NOTE_CAPACITY : 0;
        return { id: note.id, unaskedCapacity: Math.max(0, total - (cardsPerNote.get(note.id) ?? 0)), onExam: deadline !== undefined };
      })
      .sort((a, b) => b.unaskedCapacity - a.unaskedCapacity || a.id - b.id)
      .slice(0, MAX_GENERATION_NOTES);

    const size = chooseSetSize(requestedSize, notes.reduce((sum, note) => sum + chars(note), 0));
    const setCards: SetCard[] = rows.map((row) => ({ ...toCardState(row, deadline !== undefined), id: row.id, noteId: row.note_id ?? 0 }));
    const plan = buildSet({ cards: setCards, notes: noteInfos, size, now: nowDays, deadline });

    const created: { noteId: number; front: string; back: string }[] = [];
    for (const target of plan.generate) {
      const fronts = rows.filter((row) => row.note_id === target.noteId).slice(-MAX_FRONTS_SENT).map((row) => row.front);
      try {
        const made = await generateFlashcards(classId, ownerId, {
          numCards: Math.min(20, target.count), noteId: target.noteId, focus, excludeFronts: fronts,
        });
        created.push(...made.map((card) => ({ noteId: target.noteId, front: card.front, back: card.back })));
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
