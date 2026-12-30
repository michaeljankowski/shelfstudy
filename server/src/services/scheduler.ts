// My flashcard scheduler. Plain functions, no database, no network.
// Time is in days (can be a fraction).
// S = stability: days until recall falls to 90%. D = difficulty, 1 to 10.
// A deadline only matters when the class has an exam date.

export type Grade = 'again' | 'hard' | 'good' | 'easy';

export interface SchedulerConfig {
  startStability: number;
  startDifficulty: number;
  growth: number;
  lateBonus: number;               // K: extra growth for a late review
  forgetMultiplier: number;        // S times this when forgotten
  minStability: number;
  gradeMultiplier: { hard: number; good: number; easy: number };
  difficultyStep: Record<Grade, number>;
  targetRecall: number;
  struggledBelow: number;          // struggled = recall under this
  minIntervalDays: number;
  deadline: { windowDays: number; targetRise: number; weight: number };
  set: {
    defaultSize: number;
    minSize: number;
    maxSize: number;               // max when the prompt asks for a size
    contentMaxSize: number;        // max when size comes from the content
    charsPerCard: number;          // sets the size on Auto, and how many cards a passage can give on Auto
    explicitCharsPerCard: number;  // how many a passage can give when the student names a size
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
    explicitCharsPerCard: 150,
    mix: { struggled: 0.4, unasked: 0.4, due: 0.2 },
  },
  session: { firstReaskGap: 3, laterReaskGap: 2 },
};

export interface CardState {
  S: number;
  D: number;
  last: number;               // day of last review (or day made)
  due: number;                // day it is due
  reps: number;               // 0 = never answered (made, but not seen yet)
  lapses: number;
  lastLapse: number | null;   // day it was last forgotten
  onExam: boolean;            // card is on the exam
}

// New card starts at the starting S. Its first answer is a normal review.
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

// R: chance of remembering the card now. A card never answered has nothing to forget, so R stays 1.
export function recall(card: CardState, now: number): number {
  if (card.reps === 0) return 1;
  return Math.pow(0.9, Math.max(0, now - card.last) / card.S);
}

// u: 0 with no exam or an off-exam card. Rises to 1 over the last 21 days.
export function urgency(card: CardState, now: number, deadline: number | undefined, config = DEFAULT_CONFIG): number {
  if (deadline === undefined || !card.onExam) return 0;
  return Math.min(1, Math.max(0, 1 - (deadline - now) / config.deadline.windowDays));
}

// Days until the next review: when R falls to the target.
export function nextInterval(card: CardState, now: number, deadline?: number, config = DEFAULT_CONFIG): number {
  const target = config.targetRecall + config.deadline.targetRise * urgency(card, now, deadline, config);
  let days = (card.S * Math.log(target)) / Math.log(0.9);
  // exam card is due at least a day before the exam
  if (deadline !== undefined && card.onExam) days = Math.min(days, deadline - now - 1);
  return Math.max(config.minIntervalDays, days);
}

// Card after one answer (old card is not changed).
export function review(card: CardState, grade: Grade, now: number, deadline?: number, config = DEFAULT_CONFIG): CardState {
  const R = recall(card, now);
  const next: CardState = { ...card, reps: card.reps + 1, last: now };

  if (grade === 'again') {
    next.S = Math.max(config.minStability, card.S * config.forgetMultiplier);
    // a lapse is forgetting a card seen before; missing it the first time is not one
    if (card.reps > 0) {
      next.lapses = card.lapses + 1;
      next.lastLapse = now;
    }
  } else {
    const late = 1 + config.lateBonus * (1 - R);
    const hardCardPenalty = (11 - card.D) / 10;
    next.S = card.S * (1 + config.growth * config.gradeMultiplier[grade] * late * hardCardPenalty);
  }
  next.D = Math.min(10, Math.max(1, card.D + config.difficultyStep[grade]));
  next.due = now + nextInterval(next, now, deadline, config);
  return next;
}

// Higher = shown first. Most likely forgotten first, exam cards weigh more near the exam.
export function priority(card: CardState, now: number, deadline?: number, config = DEFAULT_CONFIG): number {
  const weight = 1 + (config.deadline.weight - 1) * urgency(card, now, deadline, config);
  return weight * (1 - recall(card, now));
}

// ---------- building a set ----------

export interface SetCard extends CardState {
  id: number;
  noteId: number;
}

// A source is one passage of a note, or a whole note that has no text yet (an unread image).
export interface SourceInfo {
  id: number;
  unaskedCapacity: number;   // cards still left to make from this source
  onExam?: boolean;
}

export interface SetPlan {
  reuse: number[];                                  // existing card ids, struggled first, then due
  generate: { sourceId: number; count: number }[];  // new cards to make per source
  size: number;
}

// Set size: from the prompt if it gives one, else from how much content there is, else the default.
export function chooseSetSize(requested?: number, contentChars?: number, config = DEFAULT_CONFIG): number {
  const { minSize, maxSize, contentMaxSize, charsPerCard, defaultSize } = config.set;
  const clamp = (n: number, hi: number) => Math.min(hi, Math.max(minSize, Math.round(n)));
  if (requested !== undefined && Number.isFinite(requested)) return clamp(requested, maxSize);
  if (contentChars !== undefined && Number.isFinite(contentChars) && contentChars > 0) {
    return clamp(contentChars / charsPerCard, contentMaxSize);
  }
  return defaultSize;
}

// Picks the next set: struggled (R < 0.8), not asked yet, due. 40/40/20.
// Not asked yet = made but never answered cards first, then new material.
// A short pool is filled from not-asked-yet, then from leftover struggled and due cards.
export function buildSet(
  input: { cards: SetCard[]; sources: SourceInfo[]; size: number; now: number; deadline?: number },
  config = DEFAULT_CONFIG,
): SetPlan {
  const { cards, sources, size, now, deadline } = input;
  const byPriority = (a: SetCard, b: SetCard) => priority(b, now, deadline, config) - priority(a, now, deadline, config) || a.id - b.id;

  const unseen = cards.filter((c) => c.reps === 0).sort((a, b) => a.id - b.id);
  const seen = cards.filter((c) => c.reps > 0);
  const struggled = seen.filter((c) => recall(c, now) < config.struggledBelow).sort(byPriority);
  const due = seen.filter((c) => recall(c, now) >= config.struggledBelow && now >= c.due).sort(byPriority);
  const open = sources
    .filter((n) => n.unaskedCapacity > 0)
    .sort((a, b) => Number(deadline !== undefined && !!b.onExam) - Number(deadline !== undefined && !!a.onExam) || b.unaskedCapacity - a.unaskedCapacity || a.id - b.id);
  const unaskedTotal = unseen.length + open.reduce((sum, n) => sum + n.unaskedCapacity, 0);

  const { mix } = config.set;
  const wantStruggled = Math.round(size * mix.struggled);
  const wantUnasked = Math.round(size * mix.unasked);
  const wantDue = Math.max(0, size - wantStruggled - wantUnasked);

  let takeStruggled = Math.min(wantStruggled, struggled.length);
  let takeDue = Math.min(wantDue, due.length);
  const unaskedWanted = wantUnasked + (wantStruggled - takeStruggled) + (wantDue - takeDue);
  const takeUnasked = Math.min(unaskedWanted, unaskedTotal);

  // not-asked-yet ran out: use leftover struggled, then due
  let short = unaskedWanted - takeUnasked;
  const moreStruggled = Math.min(short, struggled.length - takeStruggled);
  takeStruggled += moreStruggled;
  short -= moreStruggled;
  takeDue += Math.min(short, due.length - takeDue);

  // unseen cards go first, only the rest has to be made
  const takeUnseen = Math.min(takeUnasked, unseen.length);
  const takeNew = takeUnasked - takeUnseen;

  // spread new cards over the sources, one at a time
  const counts = new Map<number, number>();
  let left = takeNew;
  while (left > 0) {
    let gave = false;
    for (const source of open) {
      if (left === 0) break;
      const used = counts.get(source.id) ?? 0;
      if (used < source.unaskedCapacity) {
        counts.set(source.id, used + 1);
        left--;
        gave = true;
      }
    }
    if (!gave) break;
  }

  const reuse = [...struggled.slice(0, takeStruggled), ...due.slice(0, takeDue), ...unseen.slice(0, takeUnseen)].map((c) => c.id);
  const generate = open.filter((n) => counts.has(n.id)).map((n) => ({ sourceId: n.id, count: counts.get(n.id)! }));
  return { reuse, generate, size: reuse.length + takeNew };
}

// ---------- one study session ----------

export interface Session {
  queue: number[];                  // card ids left, first one is on screen
  answered: number[];               // ids already answered once
  misses: Record<number, number>;   // misses per card this session
}

// Cards later a missed card comes back: 3 after the first miss, then 2.
export function reaskGap(missesInSession: number, config = DEFAULT_CONFIG): number {
  return missesInSession <= 1 ? config.session.firstReaskGap : config.session.laterReaskGap;
}

export function startSession(cardIds: number[]): Session {
  return { queue: [...cardIds], answered: [], misses: {} };
}

export function currentCard(session: Session): number | undefined {
  return session.queue[0];
}

// Missed card goes back in the queue. A right answer lets it leave.
// firstAnswer: only the first answer to a card runs review(), so one miss can't keep shrinking S.
export function submitAnswer(session: Session, grade: Grade, config = DEFAULT_CONFIG): { session: Session; firstAnswer: boolean } {
  const id = session.queue[0];
  if (id === undefined) return { session, firstAnswer: false };

  const firstAnswer = !session.answered.includes(id);
  const rest = session.queue.slice(1);
  const misses = { ...session.misses };

  if (grade === 'again') {
    misses[id] = (misses[id] ?? 0) + 1;
    rest.splice(Math.min(reaskGap(misses[id], config), rest.length), 0, id);
  }
  return {
    session: { queue: rest, answered: firstAnswer ? [...session.answered, id] : session.answered, misses },
    firstAnswer,
  };
}

export const sessionDone = (session: Session) => session.queue.length === 0;
