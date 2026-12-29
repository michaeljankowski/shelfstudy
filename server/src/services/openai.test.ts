import { beforeEach, describe, expect, it, vi } from 'vitest';

const create = vi.fn();
vi.mock('openai', () => ({ default: class { chat = { completions: { create } }; responses = { create: vi.fn() }; } }));
// generateFlashcards reads the class's notes; every other test here takes the source text directly
const notesQuery: any = {
  select: () => notesQuery,
  eq: () => notesQuery,
  then: (resolve: (value: unknown) => void) =>
    resolve({ data: [{ id: 1, extracted_text: SOURCE, file_type: 'application/pdf', image_url: '' }], error: null }),
};
vi.mock('../config/supabase.js', () => ({ supabase: { from: () => notesQuery } }));

const { generateCardsFromText, generateFlashcards } = await import('./openai.js');

const SOURCE = 'Cells have a membrane. Mitochondria make ATP. Osmosis moves water across a membrane.';
const reply = (cards: unknown[]) => ({ choices: [{ message: { content: JSON.stringify({ cards }) } }] });
const modelCard = (front: string, back: string, evidence: string) => ({ front, back, evidence });

beforeEach(() => create.mockReset());

describe('generateFlashcards', () => {
  it('returns only front and back, so chat never sends the evidence quote to the browser', async () => {
    create.mockResolvedValue(reply([modelCard('Which organelle produces ATP?', 'Mitochondria', 'Mitochondria make ATP')]));
    const cards = await generateFlashcards(10, 'user-a', { numCards: 1 });
    expect(cards).toEqual([{ front: 'Which organelle produces ATP?', back: 'Mitochondria' }]);
  });
});

describe('generateCardsFromText', () => {
  it('keeps grounded cards, drops cards whose evidence is not in the source, and counts both', async () => {
    create.mockResolvedValue(reply([
      modelCard('Which organelle produces ATP?', 'Mitochondria', 'Mitochondria make ATP'),
      modelCard('What do ribosomes make?', 'Lipids', 'Ribosomes make lipids'),
      modelCard('What does osmosis move?', 'Water', 'Osmosis moves water'),
    ]));
    const result = await generateCardsFromText(SOURCE, { numCards: 3 });
    expect(result.usable.map((card) => card.front)).toEqual(['Which organelle produces ATP?', 'What does osmosis move?']);
    expect(result).toMatchObject({ requested: 3, ungrounded: 1, repeated: 0 });
    // kept so the set builder can tell which passage a card came from
    expect(result.usable[0]).toEqual({ front: 'Which organelle produces ATP?', back: 'Mitochondria', evidence: 'Mitochondria make ATP' });
    expect(result.rejected).toEqual([
      { front: 'What do ribosomes make?', back: 'Lipids', evidence: 'Ribosomes make lipids', reason: 'ungrounded' },
    ]);
  });

  it('drops a grounded card whose question points at something the student cannot see', async () => {
    create.mockResolvedValue(reply([
      modelCard('What does the example in the notes show about ATP?', 'Mitochondria make it', 'Mitochondria make ATP'),
      modelCard('What does osmosis move?', 'Water', 'Osmosis moves water'),
    ]));
    const result = await generateCardsFromText(SOURCE, { numCards: 2 });
    expect(result.usable.map((card) => card.front)).toEqual(['What does osmosis move?']);
    expect(result).toMatchObject({ unseenContext: 1, ungrounded: 0, repeated: 0 });
    expect(result.rejected.map((card) => card.reason)).toEqual(['unseen-context']);
  });

  it('matches evidence ignoring case and punctuation', async () => {
    create.mockResolvedValue(reply([modelCard('Which organelle produces ATP?', 'Mitochondria', 'MITOCHONDRIA make ATP!')]));
    expect((await generateCardsFromText(SOURCE, { numCards: 1 })).usable).toHaveLength(1);
  });

  it('drops a grounded card that repeats a previous front, asks for 5 extra, and tells the model what to avoid', async () => {
    create.mockResolvedValue(reply([
      modelCard('What do the mitochondria make?', 'ATP', 'Mitochondria make ATP'),
      modelCard('What does osmosis move?', 'Water', 'Osmosis moves water'),
    ]));
    const result = await generateCardsFromText(SOURCE, { numCards: 3, excludeFronts: ['What do mitochondria make?'] });
    expect(result.usable.map((card) => card.front)).toEqual(['What does osmosis move?']);
    expect(result).toMatchObject({ requested: 8, ungrounded: 0, repeated: 1 });
    expect(result.rejected.map((card) => card.reason)).toEqual(['repeated']);
    expect(create.mock.calls[0][0].messages[0].content).toContain('What do mitochondria make?');
  });

  it('asks for one excerpt from a single place and for self-contained cards by default', async () => {
    create.mockResolvedValue(reply([modelCard('Which organelle produces ATP?', 'Mitochondria', 'Mitochondria make ATP')]));
    await generateCardsFromText(SOURCE, { numCards: 1 });
    const prompt = create.mock.calls[0][0].messages[0].content;
    expect(prompt).toContain('from a single place in the notes');
    expect(prompt).toContain('makes sense with no notes open');
    expect(prompt).toContain('Avoid duplicate cards.');
  });

  it('lets the eval swap or drop either rule, and the app default does not change', async () => {
    create.mockResolvedValue(reply([modelCard('Which organelle produces ATP?', 'Mitochondria', 'Mitochondria make ATP')]));
    await generateCardsFromText(SOURCE, { numCards: 1, evidenceRule: 'COPY ANY EXCERPT.', qualityRules: '' });
    const prompt = create.mock.calls[0][0].messages[0].content;
    expect(prompt).toContain('COPY ANY EXCERPT. Avoid duplicate cards.');
    expect(prompt).not.toContain('single place');
    expect(prompt).not.toContain('no notes open');
  });

  it('returns nothing usable without throwing, so a caller can decide what that means', async () => {
    create.mockResolvedValue(reply([modelCard('What do ribosomes make?', 'Lipids', 'Ribosomes make lipids')]));
    const result = await generateCardsFromText(SOURCE, { numCards: 1 });
    expect(result).toMatchObject({ usable: [], ungrounded: 1 });
  });

  it('throws when the model answers with the wrong shape', async () => {
    create.mockResolvedValue({ choices: [{ message: { content: JSON.stringify({ cards: [{ front: 'Q', back: 'A' }] }) } }] });
    await expect(generateCardsFromText(SOURCE, { numCards: 1 })).rejects.toThrow('invalid flashcards');
  });
});
