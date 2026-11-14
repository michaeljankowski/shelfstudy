// Flashcard scheduler. Plain functions, no database and no network.
// Time is in days and can be a fraction, so the same code works for minutes and for weeks.
// Each card has a stability S (days until the chance of remembering falls to 90%)
// and a difficulty D (1 to 10). A deadline only matters when there is an exam
// or the prompt names one. Without a deadline nothing special happens.

export type Grade = 'again' | 'hard' | 'good' | 'easy';

export interface SchedulerConfig {
  startStability: number;
  startDifficulty: number;
  growth: number;
  lateBonus: number;               // extra growth when a card is reviewed late
  forgetMultiplier: number;        // S is multiplied by this when the card is forgotten
  minStability: number;
  gradeMultiplier: { hard: number; good: number; easy: number };
  difficultyStep: Record<Grade, number>;
  targetRecall: number;
  struggledBelow: number;          // a card is "struggled" when recall is under this
  minIntervalDays: number;
  deadline: { windowDays: number; targetRise: number; weight: number };
  set: {
    defaultSize: number;
    minSize: number;
    maxSize: number;               // most a prompt can ask for
    contentMaxSize: number;        // most we pick on our own from the amount of content
    charsPerCard: number;
    mix: { struggled: number; unasked: number; due: number };
  };
  session: { firstReaskGap: number; laterReaskGap: number };
}

export const DEFAULT_CONFIG: SchedulerConfig = {
  startStability: 1,
  startDifficulty: 5,
  growth: 1,
  lateBonus: 2,
  forgetMultiplier: 0.3,
  minStability: 0.5,
  gradeMultiplier: { hard: 0.6, good: 1, easy: 1.4 },
  difficultyStep: { again: 1, hard: 0.3, good: 0, easy: -0.5 },
  targetRecall: 0.9,
  struggledBelow: 0.8,
  minIntervalDays: 0.04,
  deadline: { windowDays: 21, targetRise: 0.07, weight: 3 },
  set: {
    defaultSize: 20,
    minSize: 10,
    maxSize: 40,
    contentMaxSize: 30,
    charsPerCard: 800,
    mix: { struggled: 0.4, unasked: 0.4, due: 0.2 },
  },
  session: { firstReaskGap: 3, laterReaskGap: 2 },
};

export interface CardState {
  S: number;
  D: number;
  last: number;               // day of the last review (or when the card was made)
  due: number;                // day the card is due
  reps: number;
  lapses: number;
  lastLapse: number | null;   // day of the last time it was forgotten
  onExam: boolean;            // true only if the student said this card is on the exam
}

// A new card starts at the starting stability. Its first answer is treated like a review right away.
export function newCard(now: number, onExam = false, config = DEFAULT_CONFIG): CardState {
  return {
    S: config.startStability,
    D: config.startDifficulty,
    last: now,
    due: now + config.startStability,
    reps: 0,
    lapses: 0,
    lastLapse: null,
    onExam,
  };
}

// Chance of remembering the card right now.
export function recall(card: CardState, now: number): number {
  return Math.pow(0.9, Math.max(0, now - card.last) / card.S);
}

// 0 with no deadline or for a card that is not on the exam. Rises from 0 to 1 over the last window.
export function urgency(card: CardState, now: number, deadline: number | undefined, config = DEFAULT_CONFIG): number {
  if (deadline === undefined || !card.onExam) return 0;
  return Math.min(1, Math.max(0, 1 - (deadline - now) / config.deadline.windowDays));
}

// Days until the card should be seen again.
export function nextInterval(card: CardState, now: number, deadline?: number, config = DEFAULT_CONFIG): number {
  const target = config.targetRecall + config.deadline.targetRise * urgency(card, now, deadline, config);
  let days = (card.S * Math.log(target)) / Math.log(0.9);
  // an exam card has to come back before the deadline
  if (deadline !== undefined && card.onExam) days = Math.min(days, deadline - now - 1);
  return Math.max(config.minIntervalDays, days);
}

// Returns the card after one answer. The old card is not changed.
export function review(card: CardState, grade: Grade, now: number, deadline?: number, config = DEFAULT_CONFIG): CardState {
  const R = recall(card, now);
  const next: CardState = { ...card, reps: card.reps + 1, last: now };

  if (grade === 'again') {
    next.S = Math.max(config.minStability, card.S * config.forgetMultiplier);
    next.lapses = card.lapses + 1;
    next.lastLapse = now;
  } else {
    const late = 1 + config.lateBonus * (1 - R);
    const hardCardPenalty = (11 - card.D) / 10;
    next.S = card.S * (1 + config.growth * config.gradeMultiplier[grade] * late * hardCardPenalty);
  }
  next.D = Math.min(10, Math.max(1, card.D + config.difficultyStep[grade]));
  next.due = now + nextInterval(next, now, deadline, config);
  return next;
}

// Higher is shown earlier. Cards most likely forgotten first, exam cards count more as the deadline nears.
export function priority(card: CardState, now: number, deadline?: number, config = DEFAULT_CONFIG): number {
  const weight = 1 + (config.deadline.weight - 1) * urgency(card, now, deadline, config);
  return weight * (1 - recall(card, now));
}

// ---------- building a set ----------

export interface SetCard extends CardState {
  id: number;
  noteId: number;
}

export interface NoteInfo {
  id: number;
  unaskedCapacity: number;   // how many more cards could still be made from this note
  onExam?: boolean;
}

export interface SetPlan {
  reuse: number[];                                  // ids of existing cards, struggled first, then due
  generate: { noteId: number; count: number }[];    // new cards to make, by note
  size: number;
}

// The set size comes from the prompt if it names one, otherwise from the amount of content.
export function chooseSetSize(requested?: number, contentChars?: number, config = DEFAULT_CONFIG): number {
  const { minSize, maxSize, contentMaxSize, charsPerCard, defaultSize } = config.set;
  const clamp = (n: number, hi: number) => Math.min(hi, Math.max(minSize, Math.round(n)));
  if (requested !== undefined && Number.isFinite(requested)) return clamp(requested, maxSize);
  if (contentChars !== undefined && Number.isFinite(contentChars) && contentChars > 0) {
    return clamp(contentChars / charsPerCard, contentMaxSize);
  }
  return defaultSize;
}

// Picks what goes in the next set: cards the student struggled with (recall under 80%),
// material that has not been asked yet, and cards due for review. A short pool is filled from
// material not asked yet. If that runs out too, from the cards left in the other pools.
export function buildSet(
  input: { cards: SetCard[]; notes: NoteInfo[]; size: number; now: number; deadline?: number },
  config = DEFAULT_CONFIG,
): SetPlan {
  const { cards, notes, size, now, deadline } = input;
  const byPriority = (a: SetCard, b: SetCard) => priority(b, now, deadline, config) - priority(a, now, deadline, config) || a.id - b.id;

  const struggled = cards.filter((c) => recall(c, now) < config.struggledBelow).sort(byPriority);
  const due = cards.filter((c) => recall(c, now) >= config.struggledBelow && now >= c.due).sort(byPriority);
  const open = notes
    .filter((n) => n.unaskedCapacity > 0)
    .sort((a, b) => Number(deadline !== undefined && !!b.onExam) - Number(deadline !== undefined && !!a.onExam) || b.unaskedCapacity - a.unaskedCapacity || a.id - b.id);
  const unaskedTotal = open.reduce((sum, n) => sum + n.unaskedCapacity, 0);

  const { mix } = config.set;
  const wantStruggled = Math.round(size * mix.struggled);
  const wantUnasked = Math.round(size * mix.unasked);
  const wantDue = Math.max(0, size - wantStruggled - wantUnasked);

  let takeStruggled = Math.min(wantStruggled, struggled.length);
  let takeDue = Math.min(wantDue, due.length);
  const unaskedWanted = wantUnasked + (wantStruggled - takeStruggled) + (wantDue - takeDue);
  const takeUnasked = Math.min(unaskedWanted, unaskedTotal);

  // unasked material ran out, so use cards left in the other pools
  let short = unaskedWanted - takeUnasked;
  const moreStruggled = Math.min(short, struggled.length - takeStruggled);
  takeStruggled += moreStruggled;
  short -= moreStruggled;
  takeDue += Math.min(short, due.length - takeDue);

  // spread the new cards over the notes, one at a time
  const counts = new Map<number, number>();
  let left = takeUnasked;
  while (left > 0) {
    let gave = false;
    for (const note of open) {
      if (left === 0) break;
      const used = counts.get(note.id) ?? 0;
      if (used < note.unaskedCapacity) {
        counts.set(note.id, used + 1);
        left--;
        gave = true;
      }
    }
    if (!gave) break;
  }

  const reuse = [...struggled.slice(0, takeStruggled), ...due.slice(0, takeDue)].map((c) => c.id);
  const generate = open.filter((n) => counts.has(n.id)).map((n) => ({ noteId: n.id, count: counts.get(n.id)! }));
  return { reuse, generate, size: reuse.length + takeUnasked };
}

// ---------- one study session ----------

export interface Session {
  queue: number[];                  // card ids still to answer, the first one is on screen
  answered: number[];               // ids that already had their first answer
  misses: Record<number, number>;   // times each card was missed in this session
}

export function startSession(cardIds: number[]): Session {
  return { queue: [...cardIds], answered: [], misses: {} };
}

export function currentCard(session: Session): number | undefined {
  return session.queue[0];
}

// A missed card comes back a few cards later. A right answer lets it leave the set.
// firstAnswer is true only for the first answer to a card in this session. Only that answer
// should change the card with review(), so one bad card does not shrink its stability again and again.
export function submitAnswer(session: Session, grade: Grade, config = DEFAULT_CONFIG): { session: Session; firstAnswer: boolean } {
  const id = session.queue[0];
  if (id === undefined) return { session, firstAnswer: false };

  const firstAnswer = !session.answered.includes(id);
  const rest = session.queue.slice(1);
  const misses = { ...session.misses };

  if (grade === 'again') {
    misses[id] = (misses[id] ?? 0) + 1;
    const gap = misses[id] === 1 ? config.session.firstReaskGap : config.session.laterReaskGap;
    rest.splice(Math.min(gap, rest.length), 0, id);
  }
  return {
    session: { queue: rest, answered: firstAnswer ? [...session.answered, id] : session.answered, misses },
    firstAnswer,
  };
}

export const sessionDone = (session: Session) => session.queue.length === 0;
