// Plain checks on flashcard text. No model calls, no database.
// The generator uses the first two to filter cards; the eval uses checkCardSet to score a set.

export function normalizeEvidence(value: string): string {
  return value
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function normalizeCardFront(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

// Words that start almost every flashcard question. They say nothing about what is asked.
const QUESTION_WORDS = new Set([
  'what', 'which', 'who', 'how', 'why', 'when', 'where', 'does', 'did', 'are', 'was', 'were', 'the', 'and',
  'for', 'with', 'that', 'this', 'from', 'into', 'can', 'has', 'have', 'its', 'their', 'these', 'those',
  'between', 'during', 'about',
]);

function contentWords(value: string): Set<string> {
  return new Set(normalizeCardFront(value).split(' ').filter((word) => word.length > 2 && !QUESTION_WORDS.has(word)));
}

// Same question if 80% of the meaningful words match. A lower bar flagged "the first condition" and
// "the second condition" of one clause as duplicates. Still misses a paraphrase that adds new words.
export function cardFrontsAreSimilar(first: string, second: string): boolean {
  const firstWords = contentWords(first);
  const secondWords = contentWords(second);
  const sharedWords = [...firstWords].filter((word) => secondWords.has(word)).length;
  const totalWords = new Set([...firstWords, ...secondWords]).size;

  return totalWords > 0 && sharedWords / totalWords >= 0.8;
}

// Hand-set limits for a card that is quick to read.
const LONG_FRONT = 200;
const LONG_BACK = 400;
const MIN_LEAK_LENGTH = 4;   // shorter backs ("ATP", "4") match too much by accident

export interface CardSetReport {
  count: number;
  repeatedCards: number;   // front too close to an earlier front in the same set
  answerInFront: number;   // the back appears as whole words inside the front
  longFronts: number;
  longBacks: number;
}

// A question that points at something the student cannot see: "the notes", "Q2", "Chapter 19", "the first rule".
// The generator rejects these cards: the prompt asks the model not to write them and it still does.
// Written from cards a student rejected. Deliberately leaves out "the query", which good cards use too.
const UNSEEN_CONTEXT = /\b(?:the|these|this|those) (?:notes?|text|slides?|document|passage|example|figure)\b|\bQ\d+\b|\b(?:chapter|figure|table|slide|page|lecture) \d+\b|\bthis (?:chapter|section|lecture)\b|\b(?:provided|mentioned|shown|given) in\b|\b(?:first|second|third|next|last)(?: \w+){0,2} (?:rule|step|example)\b/i;

export function pointsAtUnseenContext(card: { front: string }): boolean {
  return UNSEEN_CONTEXT.test(card.front);
}

export function answerIsInFront(card: { front: string; back: string }): boolean {
  const back = normalizeEvidence(card.back);
  return back.length >= MIN_LEAK_LENGTH && ` ${normalizeEvidence(card.front)} `.includes(` ${back} `);
}

export function checkCardSet(cards: { front: string; back: string }[]): CardSetReport {
  const report: CardSetReport = { count: cards.length, repeatedCards: 0, answerInFront: 0, longFronts: 0, longBacks: 0 };

  cards.forEach((card, index) => {
    if (cards.slice(0, index).some((earlier) => cardFrontsAreSimilar(card.front, earlier.front))) report.repeatedCards++;
    if (answerIsInFront(card)) report.answerInFront++;

    if (card.front.length > LONG_FRONT) report.longFronts++;
    if (card.back.length > LONG_BACK) report.longBacks++;
  });

  return report;
}
