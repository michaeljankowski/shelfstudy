import { describe, expect, it } from 'vitest';
import { cardFrontsAreSimilar, checkCardSet, normalizeEvidence, pointsAtUnseenContext } from './flashcardChecks.js';

const card = (front: string, back: string) => ({ front, back });

describe('normalizeEvidence', () => {
  it('ignores case, punctuation and spacing', () => {
    expect(normalizeEvidence('  The Cell’s  Membrane,\nis thin. ')).toBe(normalizeEvidence('the cell s membrane is thin'));
  });
});

describe('cardFrontsAreSimilar', () => {
  it('flags the same question worded almost the same way', () => {
    expect(cardFrontsAreSimilar('What is the powerhouse of the cell?', 'What is the powerhouse of a cell?')).toBe(true);
  });

  it('does not flag different questions', () => {
    expect(cardFrontsAreSimilar('What is the powerhouse of the cell?', 'How does osmosis move water?')).toBe(false);
  });

  // pairs the first version flagged as duplicates in a real run, but that ask different things
  it.each([
    ['What is the first condition in the WHERE clause of SQL Q2?', 'What is the second condition in the WHERE clause of SQL Q2?'],
    ['What is the purpose of the PRIMARY KEY clause in SQL?', 'What is the purpose of the ORDER BY clause in SQL?'],
    ['What is the first general transformation rule for relational algebra operations?', 'What is the second general transformation rule for relational algebra operations?'],
    ['What is a query tree in query optimization?', 'What is an optimized query tree?'],
  ])('keeps apart two questions that only share a template: %s', (first, second) => {
    expect(cardFrontsAreSimilar(first, second)).toBe(false);
  });

  it('ignores the question word and the filler around the same subject', () => {
    expect(cardFrontsAreSimilar('What does the mitochondria produce?', 'Which does the mitochondria produce?')).toBe(true);
  });
});

describe('checkCardSet', () => {
  it('finds nothing wrong with a clean set', () => {
    const report = checkCardSet([
      card('What does the cell membrane control?', 'What enters and leaves the cell.'),
      card('How does osmosis move water?', 'Across a membrane toward the higher solute concentration.'),
    ]);
    expect(report).toEqual({ count: 2, repeatedCards: 0, answerInFront: 0, longFronts: 0, longBacks: 0 });
  });

  it('counts a card that repeats an earlier one, not the earlier one itself', () => {
    const report = checkCardSet([
      card('What is the powerhouse of the cell?', 'The mitochondria.'),
      card('What is the powerhouse of a cell?', 'Mitochondria.'),
      card('Which is the powerhouse of the cell?', 'The mitochondria.'),
    ]);
    expect(report.repeatedCards).toBe(2);
  });

  it('finds an answer that is written inside its own question', () => {
    expect(checkCardSet([card('The mitochondria makes ATP. Which organelle makes ATP?', 'Mitochondria')]).answerInFront).toBe(1);
  });

  it('matches whole words only and skips very short answers', () => {
    expect(checkCardSet([card('What do cellular walls do?', 'cell')]).answerInFront).toBe(0);
    expect(checkCardSet([card('What does ATP stand for? ATP is energy.', 'ATP')]).answerInFront).toBe(0);
  });

  it('counts fronts and backs that are too long to read quickly', () => {
    const report = checkCardSet([card('q'.repeat(201), 'a'.repeat(401)), card('q'.repeat(200), 'a'.repeat(400))]);
    expect(report).toMatchObject({ longFronts: 1, longBacks: 1 });
  });

  it('reports an empty set without failing', () => {
    expect(checkCardSet([])).toEqual({ count: 0, repeatedCards: 0, answerInFront: 0, longFronts: 0, longBacks: 0 });
  });
});

describe('pointsAtUnseenContext', () => {
  // questions a student rejected because they cannot be answered without the original notes
  it.each([
    'What is the SQL query example provided in the notes?',
    'What is the initial condition of the canonical query tree for the SQL query Q2?',
    'What SQL query is used as an example in the notes?',
    'What is the first general transformation rule for relational algebra operations?',
    'What is the main focus of Chapter 19?',
    'What SQL query is represented in this chapter as Q2?',
  ])('flags %s', (front) => {
    expect(pointsAtUnseenContext({ front })).toBe(true);
  });

  // questions a student kept
  it.each([
    'What does the execution of a query tree involve?',
    'What operation is commutative according to the general transformation rules?',
    'What does the DEFAULT clause do in SQL?',
    'What is the purpose of a query tree in query optimization?',
    'What does the Entity integrity constraint state?',
  ])('leaves %s alone', (front) => {
    expect(pointsAtUnseenContext({ front })).toBe(false);
  });
});
