import { randomUUID } from 'node:crypto';
import { Router } from 'express';
import { supabase } from '../config/supabase.js';
import { authenticatedUserId } from '../middleware/auth.js';
import { chunkText } from '../services/chunker.js';
import { cardFrontsAreSimilar } from '../services/flashcardChecks.js';
import { batchPassages, chunkSources, limitToNotes, passageOf, type ChunkRow } from '../services/flashcardSources.js';
import { generateCardsFromText, generateFlashcards } from '../services/openai.js';
import { indexNote, searchChunks } from '../services/retrieval.js';
import { hasUsefulText } from '../services/sourceText.js';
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
const CARDS_PER_CALL = 8;         // a long source is written in calls of about this many cards
const CHARS_PER_CALL = 12_000;    // and about this much text
const CALLS_AT_ONCE = 3;
const MAX_FRONTS_SENT = 20;       // fronts sent to the model so it does not repeat a card
const SCAN_CAPACITY = 10;         // an image or scanned PDF has no text until OCR reads it, so guess enough for a smallest set
const MAX_CHUNKS_LOADED = 5_000;
const FOCUS_PASSAGES = 12;        // passages that match a prompt, offered for new cards
const MAX_SETS_LISTED = 10;       // earlier sets shown on the dashboard; older ones stay stored
const MAX_ANSWERS_LOADED = 2_000; // answers read for one set, which holds at most 40 cards
const PASSAGE_SEPARATOR = '\n\n---\n\n';

// Why a set came back empty, in words a student can act on.
const NOTHING_KEPT_MESSAGE = {
  ungrounded: 'The cards the AI wrote did not match your sources closely enough. Try again, or change the prompt.',
  unseenContext: 'The AI wrote questions about numbered exercises or figures that a card cannot show. Try a prompt about the ideas, such as "explain the key formulas".',
  repeated: 'The AI could only write cards you already have. Try a different prompt.',
} as const;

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
// A scanned PDF has nothing but page markers ("-- 1 of 2 --") for text, and so only a marker
// "passage". A note counts as indexed only when one of its passages holds real text; one that
// gets real text later, from OCR, is split again so the marker passage does not shadow it. Old
// passages of a note whose text has been cleared are ignored, so it is read again.
async function classPassages(ownerId: string, classId: number, textNotes: NoteRow[]): Promise<ChunkRow[]> {
  const { data, error } = await supabase.from('note_chunks').select('note_id, chunk_index, content')
    .eq('owner_id', ownerId).eq('class_id', classId)
    .order('note_id', { ascending: true }).order('chunk_index', { ascending: true })
    .limit(MAX_CHUNKS_LOADED);
  if (error) throw error;
  const rows = (data ?? []) as ChunkRow[];
  const readable = new Set(textNotes.map((note) => note.id));
  const indexed = new Set(rows.filter((row) => hasUsefulText(row.content) && readable.has(row.note_id)).map((row) => row.note_id));
  const passages = rows.filter((row) => indexed.has(row.note_id));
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

// Writes the set down so it can be listed and carried on later. The cards are already saved and the set
// works without this, so a failure is logged and the student still gets their set.
async function rememberSet(ownerId: string, classId: number, setId: string, prompt: string | undefined, cardIds: number[]) {
  try {
    const { error } = await supabase.from('flashcard_sets').insert({ id: setId, owner_id: ownerId, class_id: classId, prompt: prompt ?? null });
    if (error) throw error;
    const { error: cardsError } = await supabase.from('flashcard_set_cards')
      .insert(cardIds.map((flashcardId, position) => ({ set_id: setId, flashcard_id: flashcardId, owner_id: ownerId, position })));
    if (cardsError) throw cardsError;
  } catch (error: any) {
    console.error('Could not remember flashcard set:', error?.message ?? error);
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
    const { maxSize: largestSet } = DEFAULT_CONFIG.set;
    if (requestedSize !== undefined && requestedSize > largestSet) {
      return res.status(400).json({ error: `Too many cards. A set holds up to ${largestSet}.` });
    }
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
    // On Auto a passage gives one card per 800 characters, which keeps a set to what the sources
    // can support. A student who names a size wants that many, so the ceiling is denser, though
    // still tied to length so a short note cannot be padded out.
    const { charsPerCard, explicitCharsPerCard, maxSize } = DEFAULT_CONFIG.set;
    const passageChars = requestedSize === undefined ? charsPerCard : explicitCharsPerCard;
    const scanCapacity = requestedSize === undefined ? SCAN_CAPACITY : Math.max(SCAN_CAPACITY, Math.min(requestedSize, maxSize));
    const textNotes = notes.filter((note) => hasUsefulText(note.extracted_text));
    let passages = chunkSources(await classPassages(ownerId, classId, textNotes), rows, passageChars);
    const cardsPerNote = new Map<number, number>();
    for (const row of rows) if (row.note_id !== null) cardsPerNote.set(row.note_id, (cardsPerNote.get(row.note_id) ?? 0) + 1);
    const chars = (note: NoteRow) => note.extracted_text?.trim().length ?? 0;
    let wholeNotes = notes
      .filter((note) => !hasUsefulText(note.extracted_text))
      .map((note) => {
        const total = note.file_type.startsWith('image/') || note.file_type === 'application/pdf' ? scanCapacity : 0;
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

    type NewCard = { noteId: number; chunkIndex: number | null; front: string; back: string };
    type Targets = Map<number, { chunkIndex: number | null; content: string | null; count: number }[]>;
    let modelFailed = false;     // a call itself failed
    let nothingKept: 'ungrounded' | 'unseenContext' | 'repeated' | null = null;   // the model answered, but no card passed the checks

    // One round writes every target: a note's whole text, or its passages in small batches. A call
    // that fails only loses its own cards. made holds the cards from earlier rounds.
    const writeRound = async (targetsByNote: Targets, made: NewCard[]): Promise<NewCard[]> => {
      const jobs: (() => Promise<NewCard[]>)[] = [];
      for (const [noteId, targets] of targetsByNote) {
        const fronts = [...rows.filter((row) => row.note_id === noteId).map((row) => row.front), ...made.filter((card) => card.noteId === noteId).map((card) => card.front)]
          .slice(-MAX_FRONTS_SENT);
        const chosen = targets.flatMap(({ chunkIndex, content, count }) => chunkIndex === null || content === null ? [] : [{ chunkIndex, content, count }]);

        if (chosen.length === 0) {
          const numCards = Math.min(20, targets.reduce((sum, target) => sum + target.count, 0));
          jobs.push(async () => {
            try {
              const result = await generateFlashcards(classId, ownerId, { numCards, noteId, focus, excludeFronts: fronts });
              return result.map((card) => ({ noteId, chunkIndex: null, front: card.front, back: card.back }));
            } catch (error: any) {
              modelFailed = true;
              // only the status, the full error can carry a signed link
              console.error('Flashcard generation error:', error?.status ?? error?.code ?? error?.name);
              return [];
            }
          });
          continue;
        }

        for (const batch of batchPassages(chosen, { maxCards: CARDS_PER_CALL, maxChars: CHARS_PER_CALL })) {
          const numCards = Math.min(20, batch.reduce((sum, target) => sum + target.count, 0));
          jobs.push(async () => {
            try {
              const text = batch.map(({ content }) => content).join(PASSAGE_SEPARATOR);
              const generation = await generateCardsFromText(text, { numCards, spareCards: Math.max(2, Math.ceil(numCards * 0.4)), focus, excludeFronts: fronts });
              const { usable } = generation;
              // counts only: the cards and the notes are the student's text
              console.info('Flashcard batch:', {
                wanted: numCards, kept: Math.min(usable.length, numCards), requested: generation.requested,
                ungrounded: generation.ungrounded, unseenContext: generation.unseenContext, repeated: generation.repeated,
              });
              if (usable.length === 0) {
                const { ungrounded, unseenContext, repeated } = generation;
                nothingKept = unseenContext > ungrounded && unseenContext >= repeated ? 'unseenContext'
                  : repeated > ungrounded && repeated > unseenContext ? 'repeated' : 'ungrounded';
                console.error('Flashcard generation kept no cards:', {
                  requested: generation.requested, ungrounded: generation.ungrounded,
                  unseenContext: generation.unseenContext, repeated: generation.repeated,
                });
              }
              return usable.slice(0, numCards).map((card) => ({
                noteId, chunkIndex: passageOf(card.evidence, batch), front: card.front, back: card.back,
              }));
            } catch (error: any) {
              modelFailed = true;
              console.error('Flashcard generation error:', error?.status ?? error?.code ?? error?.name);
              return [];
            }
          });
        }
      }

      const written: NewCard[][] = [];
      for (let i = 0; i < jobs.length; i += CALLS_AT_ONCE) {
        written.push(...await Promise.all(jobs.slice(i, i + CALLS_AT_ONCE).map((job) => job())));
      }
      // Calls that run side by side cannot see each other's questions, and two uploads of the same
      // file would write the same ones, so a card is kept only if no earlier card in the class asks it.
      const seen = [...rows.map((row) => row.front), ...made.map((card) => card.front)];
      const kept: NewCard[] = [];
      for (const card of written.flat()) {
        if (seen.some((front) => cardFrontsAreSimilar(front, card.front))) continue;
        seen.push(card.front);
        kept.push(card);
      }
      return kept;
    };

    const created = await writeRound(perNote, []);

    // The checks reject cards the model wrote. One more round asks only for what is missing, a card
    // from each passage that still has room, and is skipped when the calls themselves are failing.
    const plannedNew = plan.generate.reduce((sum, target) => sum + target.count, 0);
    let missing = plannedNew - created.length;
    if (missing > 0 && !modelFailed) {
      const extra: Targets = new Map();
      const room = plan.generate.map(({ sourceId, count }) => ({ source: sources[sourceId - 1], left: sources[sourceId - 1].capacity - count }));
      while (missing > 0 && room.some((entry) => entry.left > 0)) {
        for (const entry of room) {
          if (missing === 0) break;
          if (entry.left <= 0) continue;
          const list = extra.get(entry.source.noteId) ?? [];
          const existing = list.find((target) => target.chunkIndex === entry.source.chunkIndex);
          if (existing) existing.count++;
          else list.push({ chunkIndex: entry.source.chunkIndex, content: entry.source.content, count: 1 });
          extra.set(entry.source.noteId, list);
          entry.left--;
          missing--;
        }
      }
      if (extra.size > 0) created.push(...await writeRound(extra, created));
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
        ? res.status(502).json({
          error: modelFailed
            ? 'The AI service had a problem. Try again in a moment.'
            : nothingKept
              ? NOTHING_KEPT_MESSAGE[nothingKept]
              : 'Could not make flashcards right now',
        })
        : res.status(409).json({ error: 'Nothing to study yet. Upload a source first.' });
    }

    // A set is at least minSize cards or it is not built. What was written stays saved and comes first
    // next time, so a retry, or a new source, fills the set instead of starting over.
    const lostToChecks = plannedNew - saved.length;
    const { minSize } = DEFAULT_CONFIG.set;
    if (cards.length < minSize) {
      const count = `${cards.length} ${cards.length === 1 ? 'card' : 'cards'}`;
      if (lostToChecks <= 0 && wanted) {
        return res.status(409).json({ error: `Not enough of your material matches that prompt for a set of at least ${minSize} cards. Try a broader prompt.` });
      }
      return lostToChecks > 0
        ? res.status(502).json({ error: `The AI could only write ${count} that matched your sources this time, and a set needs at least ${minSize}. They are saved and come first, so try again.` })
        : res.status(409).json({ error: `Not enough content for a set. Your sources only have enough left for ${count}, and a set needs at least ${minSize}. Add a source, or reset cards to start over.` });
    }

    // A set shorter than asked is never silent: the student should know whether the sources ran out or the checks did.
    const notices: string[] = [];
    if (cards.length < size && lostToChecks <= 0) {
      notices.push(`Your sources only have enough left for ${cards.length} ${cards.length === 1 ? 'card' : 'cards'} right now. Add sources or reset cards for more.`);
    }
    if (lostToChecks > 0) {
      notices.push(`${lostToChecks} fewer ${lostToChecks === 1 ? 'card' : 'cards'} than planned: the AI's other cards did not match your sources closely enough. Build another set for more.`);
    }
    const sessionId = randomUUID();
    await rememberSet(ownerId, classId, sessionId, focus, cards.map((c) => c.id));
    res.json({ sessionId, size: cards.length, cards, ...(notices.length ? { notice: notices.join(' ') } : {}) });
  } catch (error: any) {
    console.error('Error building flashcard set:', error?.message);
    res.status(500).json({ error: 'Failed to build flashcard set' });
  }
});

// Earlier sets for the dashboard, newest first. The answers come from review_log, where each set's
// session id is already on every answer, so this only counts first answers.
router.get('/class/:classId/sets', async (req, res) => {
  try {
    const ownerId = authenticatedUserId(req);
    const classId = Number(req.params.classId);
    if (!isPositiveInteger(classId)) return res.status(400).json({ error: 'classId must be a positive integer' });

    const { data: cls } = await supabase.from('classes').select('id').eq('id', classId).eq('owner_id', ownerId).maybeSingle();
    if (!cls) return res.status(404).json({ error: 'Class not found' });

    const { data: sets, error } = await supabase.from('flashcard_sets').select('id, prompt, created_at')
      .eq('owner_id', ownerId).eq('class_id', classId)
      .order('created_at', { ascending: false }).limit(MAX_SETS_LISTED);
    if (error) throw error;
    const listed = (sets ?? []) as { id: string; prompt: string | null; created_at: string }[];
    if (listed.length === 0) return res.json({ sets: [] });

    const ids = listed.map((set) => set.id);
    const [members, answers] = await Promise.all([
      supabase.from('flashcard_set_cards').select('set_id, flashcard_id').eq('owner_id', ownerId).in('set_id', ids),
      supabase.from('review_log').select('session_id, flashcard_id').eq('owner_id', ownerId).eq('counted', true).in('session_id', ids),
    ]);
    if (members.error) throw members.error;
    if (answers.error) throw answers.error;

    const size = new Map<string, number>();
    for (const row of (members.data ?? []) as { set_id: string }[]) size.set(row.set_id, (size.get(row.set_id) ?? 0) + 1);
    const answered = new Map<string, number>();
    for (const row of (answers.data ?? []) as { session_id: string }[]) answered.set(row.session_id, (answered.get(row.session_id) ?? 0) + 1);

    res.json({
      sets: listed
        .filter((set) => (size.get(set.id) ?? 0) > 0)
        .map((set) => ({
          id: set.id,
          prompt: set.prompt,
          createdAt: set.created_at,
          size: size.get(set.id) ?? 0,
          answered: Math.min(answered.get(set.id) ?? 0, size.get(set.id) ?? 0),
        })),
    });
  } catch (error: any) {
    console.error('Error listing flashcard sets:', error?.message);
    res.status(500).json({ error: 'Failed to load flash card sets' });
  }
});

// One earlier set with every answer given in it, in order, so the client can group the cards and
// carry on with what is left. Under /class so the AI rate limit on /sets does not apply to a read.
router.get('/class/:classId/sets/:setId', async (req, res) => {
  try {
    const ownerId = authenticatedUserId(req);
    const classId = Number(req.params.classId);
    const setId = req.params.setId;
    if (!isPositiveInteger(classId)) return res.status(400).json({ error: 'classId must be a positive integer' });
    if (!UUID.test(setId)) return res.status(400).json({ error: 'setId must be a UUID' });

    const { data: set } = await supabase.from('flashcard_sets').select('id, prompt, created_at')
      .eq('id', setId).eq('class_id', classId).eq('owner_id', ownerId).maybeSingle();
    if (!set) return res.status(404).json({ error: 'Set not found' });

    const { data: members, error: membersError } = await supabase.from('flashcard_set_cards').select('flashcard_id, position')
      .eq('set_id', setId).eq('owner_id', ownerId).order('position', { ascending: true });
    if (membersError) throw membersError;
    const order = ((members ?? []) as { flashcard_id: number; position: number }[]).sort((a, b) => a.position - b.position);
    const ids = order.map((member) => member.flashcard_id);

    const [cardsResult, answersResult] = ids.length === 0
      ? [{ data: [], error: null }, { data: [], error: null }]
      : await Promise.all([
        supabase.from('flashcards').select('id, front, back').eq('owner_id', ownerId).in('id', ids),
        supabase.from('review_log').select('flashcard_id, grade').eq('owner_id', ownerId).eq('session_id', setId)
          .order('id', { ascending: true }).limit(MAX_ANSWERS_LOADED),
      ]);
    if (cardsResult.error) throw cardsResult.error;
    if (answersResult.error) throw answersResult.error;

    const byId = new Map(((cardsResult.data ?? []) as { id: number; front: string; back: string }[]).map((row) => [row.id, row]));
    const given = new Map<number, Grade[]>();
    for (const row of (answersResult.data ?? []) as { flashcard_id: number; grade: Grade }[]) {
      given.set(row.flashcard_id, [...(given.get(row.flashcard_id) ?? []), row.grade]);
    }

    res.json({
      id: set.id,
      prompt: set.prompt,
      createdAt: set.created_at,
      cards: ids.flatMap((id) => {
        const row = byId.get(id);
        return row ? [{ id, front: row.front, back: row.back, answers: given.get(id) ?? [] }] : [];
      }),
    });
  } catch (error: any) {
    console.error('Error loading flashcard set:', error?.message);
    res.status(500).json({ error: 'Failed to load flash card set' });
  }
});

// Removes every card in one class, so the next set is made from scratch. The answer history stays:
// review_log keeps its rows when a card goes (its flashcard_id is cleared), and the scheduler numbers
// are fitted on that log.
router.delete('/class/:classId', async (req, res) => {
  try {
    const ownerId = authenticatedUserId(req);
    const classId = Number(req.params.classId);
    if (!isPositiveInteger(classId)) return res.status(400).json({ error: 'classId must be a positive integer' });

    const { data: cls } = await supabase.from('classes').select('id').eq('id', classId).eq('owner_id', ownerId).maybeSingle();
    if (!cls) return res.status(404).json({ error: 'Class not found' });

    // The earlier sets go with their cards. If the sets table is not there yet, the cards are still reset.
    const { error: setsError } = await supabase.from('flashcard_sets').delete().eq('class_id', classId).eq('owner_id', ownerId);
    if (setsError) console.error('Could not clear flashcard sets:', setsError.message);

    const { error, count } = await supabase.from('flashcards').delete({ count: 'exact' }).eq('class_id', classId).eq('owner_id', ownerId);
    if (error) throw error;
    res.json({ deleted: count ?? 0 });
  } catch (error: any) {
    console.error('Error resetting flash cards:', error?.message);
    res.status(500).json({ error: 'Failed to reset flash cards' });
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
