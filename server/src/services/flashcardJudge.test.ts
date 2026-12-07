import { describe, expect, it, vi } from 'vitest';
import { agreementStats, judgeCard, JUDGE_PROMPT, parseVerdict, REASONING_JUDGE_PROMPT, type ChatClient } from './flashcardJudge.js';

const verdictJson = (over: Record<string, unknown> = {}) =>
  JSON.stringify({ self_contained: true, answers_the_question: true, one_idea: true, reason: 'ok', ...over });

describe('parseVerdict', () => {
  it('is good only when all three questions pass', () => {
    expect(parseVerdict(verdictJson()).good).toBe(true);
    expect(parseVerdict(verdictJson({ self_contained: false })).good).toBe(false);
    expect(parseVerdict(verdictJson({ answers_the_question: false })).good).toBe(false);
    expect(parseVerdict(verdictJson({ one_idea: false })).good).toBe(false);
  });

  it('keeps the reason and each answer', () => {
    expect(parseVerdict(verdictJson({ answers_the_question: false, reason: 'repeats the question' }))).toEqual({
      selfContained: true, answersQuestion: false, oneIdea: true, good: false, reason: 'repeats the question',
    });
  });

  it('keeps added_information when the reasoning variant sends it', () => {
    expect(parseVerdict(verdictJson({ added_information: 'none' }))).toMatchObject({ addedInformation: 'none', good: true });
  });

  it.each([
    ['nothing', null],
    ['empty', ''],
    ['a missing field', JSON.stringify({ self_contained: true, one_idea: true, reason: 'x' })],
    ['a string where a boolean belongs', verdictJson({ one_idea: 'yes' })],
    ['no reason', JSON.stringify({ self_contained: true, answers_the_question: true, one_idea: true })],
  ])('rejects %s', (_label, content) => {
    expect(() => parseVerdict(content)).toThrow('invalid verdict');
  });
});

describe('judgeCard', () => {
  it('sends the rubric and the card, at temperature 0, and returns the parsed verdict', async () => {
    const create = vi.fn().mockResolvedValue({ choices: [{ message: { content: verdictJson({ self_contained: false, reason: 'needs the notes' }) } }] });
    const client: ChatClient = { chat: { completions: { create } } };
    const verdict = await judgeCard(client, { front: 'What is the example in the notes?', back: 'SELECT *' }, 'test-model');

    expect(verdict).toMatchObject({ good: false, reason: 'needs the notes' });
    const request = create.mock.calls[0][0];
    expect(request).toMatchObject({ model: 'test-model', temperature: 0 });
    expect(request.messages[0].content).toBe(JUDGE_PROMPT);
    expect(request.messages[1].content).toBe('Question: What is the example in the notes?\nAnswer: SELECT *');
  });
});

describe('judgeCard, reasoning variant', () => {
  const reply = { choices: [{ message: { content: verdictJson({ added_information: 'none', answers_the_question: false, reason: 'restates the question' }) } }] };

  it('uses the reasoning prompt and asks for added_information before the yes/no fields', async () => {
    const create = vi.fn().mockResolvedValue(reply);
    const verdict = await judgeCard({ chat: { completions: { create } } }, { front: 'What kind of data structure is a query tree?', back: 'It is a tree data structure.' }, 'test-model', 'reasoning');

    const request = create.mock.calls[0][0];
    expect(request.messages[0].content).toBe(REASONING_JUDGE_PROMPT);
    const schema = request.response_format.json_schema.schema;
    expect(Object.keys(schema.properties)[0]).toBe('added_information');
    expect(schema.required).toContain('added_information');
    expect(verdict).toMatchObject({ good: false, addedInformation: 'none' });
  });

  it('leaves the plain schema without added_information', async () => {
    const create = vi.fn().mockResolvedValue({ choices: [{ message: { content: verdictJson() } }] });
    await judgeCard({ chat: { completions: { create } } }, { front: 'Q', back: 'A' });
    expect(Object.keys(create.mock.calls[0][0].response_format.json_schema.schema.properties)).not.toContain('added_information');
  });
});

describe('agreementStats', () => {
  const pairs = (counts: { goodKept: number; falseAlarms: number; badCaught: number; badMissed: number }) => [
    ...Array(counts.goodKept).fill({ human: true, judge: true }),
    ...Array(counts.falseAlarms).fill({ human: true, judge: false }),
    ...Array(counts.badCaught).fill({ human: false, judge: false }),
    ...Array(counts.badMissed).fill({ human: false, judge: true }),
  ];

  it('counts the four outcomes and the share that agree', () => {
    const stats = agreementStats(pairs({ goodKept: 5, falseAlarms: 1, badCaught: 3, badMissed: 1 }));
    expect(stats).toMatchObject({ n: 10, agreement: 0.8, goodKept: 5, falseAlarms: 1, badCaught: 3, badMissed: 1 });
    expect(stats.precisionBad).toBeCloseTo(0.75, 10);
    expect(stats.recallBad).toBeCloseTo(0.75, 10);
  });

  it('computes kappa against chance agreement', () => {
    // 80% agree, but both call 60% of cards good, so chance alone gives 52%: (0.8 - 0.52) / 0.48
    expect(agreementStats(pairs({ goodKept: 5, falseAlarms: 1, badCaught: 3, badMissed: 1 })).kappa).toBeCloseTo(0.5833, 4);
  });

  it('gives kappa 0 to a judge that passes everything, even when most cards really are good', () => {
    const stats = agreementStats(pairs({ goodKept: 7, falseAlarms: 0, badCaught: 0, badMissed: 3 }));
    expect(stats.agreement).toBe(0.7);
    expect(stats.kappa).toBe(0);
    expect(stats.recallBad).toBe(0);
  });

  it('gives kappa 1 for perfect agreement and handles an empty list', () => {
    expect(agreementStats(pairs({ goodKept: 4, falseAlarms: 0, badCaught: 4, badMissed: 0 })).kappa).toBe(1);
    expect(agreementStats([])).toMatchObject({ n: 0, agreement: 0, kappa: 0, precisionBad: 0, recallBad: 0 });
  });
});
