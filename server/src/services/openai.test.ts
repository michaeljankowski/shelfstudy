import { beforeEach, describe, expect, it, vi } from 'vitest';

const create = vi.fn();
const responsesCreate = vi.fn();
const indexNote = vi.fn();
vi.mock('openai', () => ({ default: class { chat = { completions: { create } }; responses = { create: responsesCreate }; } }));
vi.mock('./storage.js', () => ({ MODEL_FETCH_URL_TTL_SECONDS: 300, signSourceUrl: vi.fn().mockResolvedValue('https://signed.test/scan.pdf') }));
vi.mock('./retrieval.js', () => ({
  indexNote, indexedNoteIds: vi.fn(), embedMissingChunks: vi.fn(), matchChunks: vi.fn(), openingChunks: vi.fn(), searchChunks: vi.fn(),
}));
// generateFlashcards reads the class's notes; every other test here takes the source text directly
let noteRow: Record<string, unknown> = {};
const notesQuery: any = {
  select: () => notesQuery,
  update: () => notesQuery,
  eq: () => notesQuery,
  then: (resolve: (value: unknown) => void) => resolve({ data: [noteRow], error: null }),
};
vi.mock('../config/supabase.js', () => ({ supabase: { from: () => notesQuery } }));

const { generateCardsFromText, generateFlashcards } = await import('./openai.js');

const SOURCE = 'Cells have a membrane. Mitochondria make ATP. Osmosis moves water across a membrane.';
const reply = (cards: unknown[]) => ({ choices: [{ message: { content: JSON.stringify({ cards }) } }] });
const modelCard = (front: string, back: string, evidence: string) => ({ front, back, evidence });

beforeEach(() => {
  create.mockReset();
  responsesCreate.mockReset();
  indexNote.mockReset();
  indexNote.mockResolvedValue(0);
  noteRow = { id: 1, class_id: 10, extracted_text: SOURCE, file_type: 'application/pdf', image_url: 'user-a/10/scan.pdf' };
});

describe('generateFlashcards on a scanned PDF', () => {
  it('reads it with OCR, then splits the new text into passages so chat and flash cards can search it', async () => {
    noteRow = { ...noteRow, extracted_text: '-- 1 of 2 -- -- 2 of 2 --' };
    responsesCreate.mockResolvedValue({ output_text: SOURCE });
    create.mockResolvedValue(reply([modelCard('Which organelle produces ATP?', 'Mitochondria', 'Mitochondria make ATP')]));

    const cards = await generateFlashcards(10, 'user-a', { numCards: 1, noteId: 1 });

    expect(responsesCreate).toHaveBeenCalledTimes(1);
    expect(cards).toEqual([{ front: 'Which organelle produces ATP?', back: 'Mitochondria' }]);
    expect(indexNote).toHaveBeenCalledWith({ id: 1, class_id: 10, owner_id: 'user-a', extracted_text: expect.stringContaining('Mitochondria make ATP') });
  });

  it('asks the OCR for LaTeX math, so formulas can be typeset on cards and in chat', async () => {
    noteRow = { ...noteRow, extracted_text: null };
    responsesCreate.mockResolvedValue({ output_text: SOURCE });
    create.mockResolvedValue(reply([modelCard('Which organelle produces ATP?', 'Mitochondria', 'Mitochondria make ATP')]));
    await generateFlashcards(10, 'user-a', { numCards: 1, noteId: 1 });
    const { instructions } = responsesCreate.mock.calls[0][0];
    expect(instructions).toContain('LaTeX between dollar signs');
    expect(instructions).toContain('\\prod');
    expect(instructions).toContain('Do not summarize');
  });

  it('still returns the cards when saving the passages fails', async () => {
    noteRow = { ...noteRow, extracted_text: null };
    responsesCreate.mockResolvedValue({ output_text: SOURCE });
    create.mockResolvedValue(reply([modelCard('Which organelle produces ATP?', 'Mitochondria', 'Mitochondria make ATP')]));
    indexNote.mockRejectedValue(new Error('note_chunks is missing'));
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await generateFlashcards(10, 'user-a', { numCards: 1, noteId: 1 })).toHaveLength(1);
    logged.mockRestore();
  });

  it('does not run OCR or re-split a note that already has text', async () => {
    create.mockResolvedValue(reply([modelCard('Which organelle produces ATP?', 'Mitochondria', 'Mitochondria make ATP')]));
    await generateFlashcards(10, 'user-a', { numCards: 1, noteId: 1 });
    expect(responsesCreate).not.toHaveBeenCalled();
    expect(indexNote).not.toHaveBeenCalled();
  });
});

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

  it('tells the model to copy the evidence as written, keeping whatever LaTeX the notes contain, in the prompt and in the schema', async () => {
    create.mockResolvedValue(reply([modelCard('Which organelle produces ATP?', 'Mitochondria', 'Mitochondria make ATP')]));
    await generateCardsFromText(SOURCE, { numCards: 1 });
    const call = create.mock.calls[0][0];
    expect(call.messages[0].content).toContain('copy it exactly as it is written in the notes and never retypeset it');
    expect(call.response_format.json_schema.schema.properties.cards.items.properties.evidence.description).toContain('never retypeset it');
  });

  it('rejects a card whose evidence was typeset instead of copied, which is why the model is told not to', async () => {
    create.mockResolvedValue(reply([modelCard('What does the rate become?', 'It is split', '$e^{-\\lambda t/3}$')]));
    const result = await generateCardsFromText('The rate becomes e−λt/3 after the split.', { numCards: 1 });
    expect(result).toMatchObject({ usable: [], ungrounded: 1 });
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

  it('gives the model room to write every card, so a bigger set is not cut off into broken JSON', async () => {
    create.mockResolvedValue(reply([modelCard('Which organelle produces ATP?', 'Mitochondria', 'Mitochondria make ATP')]));
    await generateCardsFromText(SOURCE, { numCards: 3 });
    await generateCardsFromText(SOURCE, { numCards: 20 });
    const small = create.mock.calls[0][0].max_tokens;
    const large = create.mock.calls[1][0].max_tokens;
    expect(large).toBeGreaterThan(small);
    expect(large).toBeGreaterThanOrEqual(20 * 120);
  });

  it('asks for spare cards when told to, capped at 20, and for exactly numCards when not', async () => {
    create.mockResolvedValue(reply([modelCard('Which organelle produces ATP?', 'Mitochondria', 'Mitochondria make ATP')]));
    expect(await generateCardsFromText(SOURCE, { numCards: 5 })).toMatchObject({ requested: 5 });
    expect(await generateCardsFromText(SOURCE, { numCards: 5, spareCards: 3 })).toMatchObject({ requested: 8 });
    expect(await generateCardsFromText(SOURCE, { numCards: 18, spareCards: 6 })).toMatchObject({ requested: 20 });
    expect(create.mock.calls[1][0].messages[0].content).toContain('exactly 8 concise');
  });

  it('throws when the model answers with the wrong shape', async () => {
    create.mockResolvedValue({ choices: [{ message: { content: JSON.stringify({ cards: [{ front: 'Q', back: 'A' }] }) } }] });
    await expect(generateCardsFromText(SOURCE, { numCards: 1 })).rejects.toThrow('invalid flashcards');
  });
});
