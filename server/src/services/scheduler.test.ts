import { describe, expect, it } from 'vitest';
import {
  buildSet, chooseSetSize, currentCard, newCard, nextInterval, priority, reaskGap, recall, review,
  sessionDone, startSession, submitAnswer, urgency,
  type CardState, type Grade, type SourceInfo, type SetCard,
} from './scheduler.js';

// reps 1: a card the student has already answered, unless a test says otherwise
const card = (over: Partial<CardState> = {}): CardState => ({ ...newCard(0), reps: 1, ...over });
const setCard = (id: number, noteId: number, over: Partial<CardState> = {}): SetCard => ({ ...card(over), id, noteId });

describe('recall', () => {
  it('is 90% when the elapsed days equal the stability', () => {
    expect(recall(card({ S: 4, last: 0 }), 4)).toBeCloseTo(0.9, 10);
  });

  it('falls as time passes and starts at 100%', () => {
    const c = card({ S: 4, last: 0 });
    expect(recall(c, 0)).toBe(1);
    expect(recall(c, 2)).toBeGreaterThan(recall(c, 8));
  });
});

describe('a card never answered', () => {
  it('has recall 1 however long it sat', () => {
    expect(recall(card({ reps: 0, S: 1, last: 0 }), 30)).toBe(1);
  });

  it('gets no late bonus on its first answer, so waiting does not change the result', () => {
    const fresh = card({ reps: 0, S: 1, last: 0 });
    expect(review(fresh, 'good', 7).S).toBe(review(fresh, 'good', 0).S);
    expect(review(fresh, 'good', 7).reps).toBe(1);
  });
});

describe('review', () => {
  const grown = (grade: Grade) => review(card({ S: 4, last: 0 }), grade, 4).S;

  it('grows stability for Hard, Good and Easy, in that order', () => {
    expect(grown('hard')).toBeGreaterThan(4);
    expect(grown('good')).toBeGreaterThan(grown('hard'));
    expect(grown('easy')).toBeGreaterThan(grown('good'));
  });

  it('shrinks stability when forgotten and never goes under the minimum', () => {
    expect(review(card({ S: 4, last: 0 }), 'again', 4).S).toBeCloseTo(1.2, 10);
    expect(review(card({ S: 1, last: 0 }), 'again', 1).S).toBe(0.5);
  });

  it('gives a bigger jump for a late review than an on-time one', () => {
    const base = card({ S: 4, last: 0 });
    expect(review(base, 'good', 12).S).toBeGreaterThan(review(base, 'good', 4).S);
  });

  it('grows a hard card less than an easy one', () => {
    const easy = review(card({ S: 4, D: 2, last: 0 }), 'good', 4).S;
    const hard = review(card({ S: 4, D: 9, last: 0 }), 'good', 4).S;
    expect(hard).toBeLessThan(easy);
  });

  it('moves difficulty with the answer and keeps it between 1 and 10', () => {
    expect(review(card({ D: 5 }), 'again', 1).D).toBe(6);
    expect(review(card({ D: 5 }), 'easy', 1).D).toBe(4.5);
    expect(review(card({ D: 10 }), 'again', 1).D).toBe(10);
    expect(review(card({ D: 1 }), 'easy', 1).D).toBe(1);
  });

  it('counts reviews and lapses', () => {
    const forgot = review(card({ reps: 2 }), 'again', 2);
    expect(forgot).toMatchObject({ reps: 3, lapses: 1, lastLapse: 2, last: 2 });
    expect(review(card({ reps: 2 }), 'good', 2)).toMatchObject({ reps: 3, lapses: 0, lastLapse: null });
  });

  it('does not count a miss on the very first answer as a lapse, but still shortens the card', () => {
    const missed = review(card({ reps: 0 }), 'again', 2);
    expect(missed).toMatchObject({ reps: 1, lapses: 0, lastLapse: null });
    expect(missed.S).toBe(0.5);
  });

  it('sets the due day to the review day plus the next interval', () => {
    const next = review(card({ S: 4, last: 0 }), 'good', 4);
    expect(next.due - 4).toBeCloseTo(next.S, 10);
  });

  it('does not change the card it was given', () => {
    const original = Object.freeze(card({ S: 4, last: 0 }));
    expect(() => review(original, 'good', 4)).not.toThrow();
    expect(original.S).toBe(4);
  });

  it('gives the same result for the same input', () => {
    const c = card({ S: 3, D: 6, last: 1 });
    expect(review(c, 'good', 5, 30)).toEqual(review(c, 'good', 5, 30));
  });
});

describe('deadline', () => {
  it('has no urgency without a deadline, far from it, or for a card not on the exam', () => {
    const exam = card({ onExam: true });
    expect(urgency(exam, 0, undefined)).toBe(0);
    expect(urgency(exam, 0, 100)).toBe(0);
    expect(urgency(card({ onExam: false }), 0, 1)).toBe(0);
  });

  it('rises from 0 to 1 over the last 21 days', () => {
    const exam = card({ onExam: true });
    expect(urgency(exam, 0, 21)).toBe(0);
    expect(urgency(exam, 10.5, 21)).toBeCloseTo(0.5, 10);
    expect(urgency(exam, 21, 21)).toBe(1);
  });

  it('acts like a normal scheduler when there is no deadline, exam card or not', () => {
    const a = card({ S: 3, D: 6, last: 1, onExam: true });
    const b = { ...a, onExam: false };
    expect(review(a, 'good', 5)).toEqual({ ...review(b, 'good', 5), onExam: true });
  });

  it('caps the interval of an exam card so it comes back before the deadline', () => {
    const exam = card({ S: 40, last: 0, onExam: true });
    expect(nextInterval(exam, 0, 10)).toBeLessThanOrEqual(9);
    expect(nextInterval({ ...exam, onExam: false }, 0, 10)).toBeGreaterThan(30);
  });

  it('asks for a little more recall from an exam card as the deadline gets closer', () => {
    const plain = nextInterval(card({ S: 10, last: 0 }), 0);
    const exam = nextInterval(card({ S: 10, last: 0, onExam: true }), 0, 20);
    expect(plain).toBeCloseTo(10, 10);
    expect(exam).toBeLessThan(10);
    expect(exam).toBeGreaterThan(9);
  });

  it('puts an exam card ahead of an equally forgotten one when the deadline is near', () => {
    const exam = card({ S: 2, last: 0, onExam: true });
    const other = card({ S: 2, last: 0 });
    expect(priority(exam, 4, 5)).toBeGreaterThan(priority(other, 4, 5));
    expect(priority(exam, 4)).toBeCloseTo(priority(other, 4), 10);
  });
});

describe('chooseSetSize', () => {
  it('uses the size in the prompt, kept between 10 and 40', () => {
    expect(chooseSetSize(25)).toBe(25);
    expect(chooseSetSize(5)).toBe(10);
    expect(chooseSetSize(100)).toBe(40);
  });

  it('picks a size from the amount of content when the prompt gives none', () => {
    expect(chooseSetSize(undefined, 8000)).toBe(10);
    expect(chooseSetSize(undefined, 16000)).toBe(20);
    expect(chooseSetSize(undefined, 1_000_000)).toBe(30);
  });

  it('falls back to 20 with no information or a bad number', () => {
    expect(chooseSetSize()).toBe(20);
    expect(chooseSetSize(NaN, 0)).toBe(20);
  });
});

describe('buildSet', () => {
  // S = 1 seen 100 days ago: recall near 0, so struggled
  const struggled = (id: number) => setCard(id, 1, { S: 1, last: -100, due: -99 });
  // S = 10, seen 11 days ago: recall about 89%, due but not struggled
  const due = (id: number) => setCard(id, 1, { S: 10, last: 0, due: 10 });
  const sources = (...caps: number[]): SourceInfo[] => caps.map((unaskedCapacity, i) => ({ id: i + 1, unaskedCapacity }));
  const ids = (from: number, n: number) => Array.from({ length: n }, (_, i) => from + i);

  it('mixes 40% struggled, 40% not asked yet and 20% due', () => {
    const cards = [...ids(1, 10).map(struggled), ...ids(11, 10).map(due)];
    const plan = buildSet({ cards, sources: sources(50), size: 20, now: 11 });
    expect(plan.reuse.filter((id) => id <= 10)).toHaveLength(8);
    expect(plan.reuse.filter((id) => id > 10)).toHaveLength(4);
    expect(plan.generate.reduce((sum, g) => sum + g.count, 0)).toBe(8);
    expect(plan.size).toBe(20);
  });

  it('fills the whole first set from material not asked yet', () => {
    const plan = buildSet({ cards: [], sources: sources(30), size: 20, now: 0 });
    expect(plan.reuse).toEqual([]);
    expect(plan.generate).toEqual([{ sourceId: 1, count: 20 }]);
  });

  it('uses the cards left over when nothing new is left to ask', () => {
    const plan = buildSet({ cards: ids(1, 30).map(struggled), sources: [], size: 20, now: 11 });
    expect(plan.reuse).toHaveLength(20);
    expect(plan.generate).toEqual([]);
  });

  it('makes a smaller set when there is not enough of anything', () => {
    const plan = buildSet({ cards: ids(1, 5).map(struggled), sources: [], size: 20, now: 11 });
    expect(plan.size).toBe(5);
  });

  it('spreads new cards over the sources', () => {
    const plan = buildSet({ cards: [], sources: sources(10, 10), size: 8, now: 0 });
    expect(plan.generate).toEqual([{ sourceId: 1, count: 4 }, { sourceId: 2, count: 4 }]);
  });

  it('does not ask for more cards than a note can give', () => {
    const plan = buildSet({ cards: [], sources: sources(2, 50), size: 20, now: 0 });
    expect(plan.generate.find((g) => g.sourceId === 1)!.count).toBe(2);
    expect(plan.generate.reduce((sum, g) => sum + g.count, 0)).toBe(20);
  });

  it('starts with exam sources when there is a deadline', () => {
    const exam: SourceInfo[] = [{ id: 1, unaskedCapacity: 5 }, { id: 2, unaskedCapacity: 5, onExam: true }];
    expect(buildSet({ cards: [], sources: exam, size: 1, now: 0, deadline: 10 }).generate).toEqual([{ sourceId: 2, count: 1 }]);
    expect(buildSet({ cards: [], sources: exam, size: 1, now: 0 }).generate).toEqual([{ sourceId: 1, count: 1 }]);
  });

  it('puts exam cards first among struggled cards when the deadline is near', () => {
    const cards = [setCard(1, 1, { S: 1, last: 0, due: 1 }), setCard(2, 1, { S: 1, last: 0, due: 1, onExam: true })];
    expect(buildSet({ cards, sources: [], size: 2, now: 5, deadline: 6 }).reuse).toEqual([2, 1]);
  });

  describe('cards made but never answered', () => {
    const unseen = (id: number) => setCard(id, 1, { reps: 0, last: 0, due: 1 });

    it('come before new material, even on the first day when they are not due yet', () => {
      const plan = buildSet({ cards: ids(1, 5).map(unseen), sources: sources(50), size: 20, now: 0.5 });
      expect(plan.reuse).toEqual([1, 2, 3, 4, 5]);
      expect(plan.generate.reduce((sum, g) => sum + g.count, 0)).toBe(15);
      expect(plan.size).toBe(20);
    });

    it('are never counted as struggled or due, however long they sat', () => {
      const plan = buildSet({ cards: [unseen(1)], sources: [], size: 20, now: 100 });
      expect(plan.reuse).toEqual([1]);
      expect(plan.size).toBe(1);
    });

    it('make the whole set when there are enough of them', () => {
      const plan = buildSet({ cards: ids(1, 30).map(unseen), sources: sources(50), size: 20, now: 3 });
      expect(plan.reuse).toHaveLength(20);
      expect(plan.generate).toEqual([]);
    });

    it('do not take the place of struggled and due cards', () => {
      const cards = [...ids(1, 10).map(struggled), ...ids(11, 10).map(due), ...ids(21, 30).map(unseen)];
      const plan = buildSet({ cards, sources: [], size: 20, now: 11 });
      expect(plan.reuse.filter((id) => id <= 10)).toHaveLength(8);
      expect(plan.reuse.filter((id) => id > 10 && id <= 20)).toHaveLength(4);
      expect(plan.reuse.filter((id) => id > 20)).toHaveLength(8);
    });
  });
});

describe('session', () => {
  it('brings a missed card back 3 cards later', () => {
    const { session, firstAnswer } = submitAnswer(startSession([1, 2, 3, 4, 5]), 'again');
    expect(session.queue).toEqual([2, 3, 4, 1, 5]);
    expect(firstAnswer).toBe(true);
  });

  it('lets a card leave after a right answer and finishes when all are right', () => {
    let session = startSession([1, 2]);
    expect(currentCard(session)).toBe(1);
    session = submitAnswer(session, 'good').session;
    session = submitAnswer(session, 'hard').session;
    expect(sessionDone(session)).toBe(true);
    expect(currentCard(session)).toBeUndefined();
  });

  it('only counts the first answer to a card, and brings it back 2 cards later after a second miss', () => {
    let session = submitAnswer(startSession([1, 2, 3, 4, 5]), 'again').session;
    for (let i = 0; i < 3; i++) session = submitAnswer(session, 'good').session;
    expect(session.queue).toEqual([1, 5]);
    const second = submitAnswer(session, 'again');
    expect(second.firstAnswer).toBe(false);
    expect(second.session.queue).toEqual([5, 1]);
    const third = submitAnswer(second.session, 'good');
    expect(third.session.queue).toEqual([1]);
    expect(third.firstAnswer).toBe(true);
  });

  it('gives 3 for the first miss and 2 after that', () => {
    expect([reaskGap(1), reaskGap(2), reaskGap(5)]).toEqual([3, 2, 2]);
  });

  it('keeps a lone missed card in the queue', () => {
    expect(submitAnswer(startSession([7]), 'again').session.queue).toEqual([7]);
  });

  it('does not change the session it was given', () => {
    const start = startSession([1, 2, 3]);
    submitAnswer(start, 'again');
    expect(start.queue).toEqual([1, 2, 3]);
    expect(start.answered).toEqual([]);
  });
});
