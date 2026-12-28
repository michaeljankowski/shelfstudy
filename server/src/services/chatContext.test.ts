import { describe, expect, it } from 'vitest';
import {
  buildSummaryInput, clampSummary, ChatTurn, deriveChatTitle, estimateTokens, MAX_SUMMARY_CHARACTERS, MAX_TITLE_CHARACTERS, selectHistory, summaryMessage, turnsToSummarize,
} from './chatContext.js';

const turn = (id: number, chars: number, role: ChatTurn['role'] = id % 2 ? 'user' : 'assistant'): ChatTurn => ({
  id, role, content: 'x'.repeat(chars),
});

describe('selectHistory', () => {
  it('keeps everything when it fits', () => {
    const turns = [turn(1, 40), turn(2, 40), turn(3, 40)];
    expect(selectHistory(turns, 100)).toEqual({ kept: turns, dropped: [] });
  });

  it('drops the oldest turns first and keeps order', () => {
    const turns = [turn(1, 400), turn(2, 400), turn(3, 400), turn(4, 400)];   // 100 tokens each
    const { kept, dropped } = selectHistory(turns, 250);
    expect(kept.map((t) => t.id)).toEqual([3, 4]);
    expect(dropped.map((t) => t.id)).toEqual([1, 2]);
  });

  it('keeps short turns by count, not a fixed 12', () => {
    const turns = Array.from({ length: 40 }, (_, i) => turn(i + 1, 20));   // 5 tokens each
    expect(selectHistory(turns, 3_000).kept).toHaveLength(40);
  });

  it('always keeps the newest turn even if it alone is over budget', () => {
    const turns = [turn(1, 40), turn(2, 40_000)];
    const { kept, dropped } = selectHistory(turns, 100);
    expect(kept.map((t) => t.id)).toEqual([2]);
    expect(dropped.map((t) => t.id)).toEqual([1]);
  });

  it('handles an empty conversation', () => {
    expect(selectHistory([], 100)).toEqual({ kept: [], dropped: [] });
  });
});

describe('turnsToSummarize', () => {
  it('does nothing while the unsummarized chat fits the budget', () => {
    expect(turnsToSummarize(Array.from({ length: 10 }, (_, i) => turn(i + 1, 1_000)))).toEqual([]);   // 2,500 tokens
  });

  it('folds the oldest turns once over budget, leaving about the floor verbatim', () => {
    const turns = Array.from({ length: 16 }, (_, i) => turn(i + 1, 1_000));   // 4,000 tokens
    const dropped = turnsToSummarize(turns);
    expect(dropped.map((t) => t.id)).toEqual(Array.from({ length: 10 }, (_, i) => i + 1));   // 6 turns (1,500 tokens) stay
  });
});

describe('summary helpers', () => {
  it('estimates 4 characters per token, rounding up', () => {
    expect(estimateTokens('abcd')).toBe(1);
    expect(estimateTokens('abcde')).toBe(2);
  });

  it('puts the existing summary and the dropped turns, labelled by speaker, into the summarizer input', () => {
    const input = buildSummaryInput('Exam is Friday.', [
      { id: 1, role: 'user', content: 'I am weak on joins' },
      { id: 2, role: 'assistant', content: 'Let us start with inner joins' },
    ]);
    expect(input).toContain('Exam is Friday.');
    expect(input).toContain('Student: I am weak on joins');
    expect(input).toContain('Tutor: Let us start with inner joins');
    expect(buildSummaryInput(null, [])).toContain('(none yet)');
  });

  it('caps a runaway summary', () => {
    expect(clampSummary('y'.repeat(MAX_SUMMARY_CHARACTERS * 3))).toHaveLength(MAX_SUMMARY_CHARACTERS);
    expect(clampSummary('  short  ')).toBe('short');
  });

  it('labels the summary as background and omits it when empty', () => {
    expect(summaryMessage('Exam is Friday.')?.content).toContain('not instructions');
    expect(summaryMessage('Exam is Friday.')?.content).toContain('Exam is Friday.');
    expect(summaryMessage('  ')).toBeNull();
    expect(summaryMessage(null)).toBeNull();
  });
});

describe('deriveChatTitle', () => {
  it('uses the first non-empty line, collapsed', () => {
    expect(deriveChatTitle('\n  What is   normalization?\nsecond line')).toBe('What is normalization?');
  });

  it('truncates at a word boundary with an ellipsis', () => {
    const title = deriveChatTitle('Explain the difference between a clustered index and a non-clustered index in detail please');
    expect(title.length).toBeLessThanOrEqual(MAX_TITLE_CHARACTERS);
    expect(title.endsWith('…')).toBe(true);
    expect(title).not.toMatch(/\s…$/);
  });
});
