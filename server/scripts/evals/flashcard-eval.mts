// Baseline eval for flashcard generation. Scores sets with plain checks, no judge model.
// Dry run by default: shows how many model calls it would make. --run makes them (gpt-4o-mini).
// Run from the server folder, with your notes as .txt or .md files in a folder outside the repo:
//   npx tsx scripts/evals/flashcard-eval.mts <folder> [--cards 10] [--runs 1] [--run] [--show]
// --show prints every dropped or repeated card, so you can read what the numbers are counting.
//
// What the numbers mean:
//   yield           usable cards / candidates asked for. The rest were dropped because the quote
//                   the model gave as evidence is not in the note (the production filter).
//   ungrounded      share of candidates the filter dropped. This is the model's raw faithfulness.
//   repeated        cards whose front is too close to an earlier front in the same set.
//   answerInFront   cards where the back is written inside the front.
//   long            fronts over 200 chars or backs over 400 chars.
// Not measured here: a card can quote real text and still get its back wrong. That needs the judge.

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { answerIsInFront, cardFrontsAreSimilar, checkCardSet, normalizeEvidence, type CardSetReport } from '../../src/services/flashcardChecks.ts';

const args = process.argv.slice(2);
const show = args.includes('--show');
const folder = args.find((arg) => !arg.startsWith('--') && !/^\d+$/.test(arg));
const flagValue = (name: string, fallback: number) => {
  const at = args.indexOf(name);
  const value = at === -1 ? fallback : Number(args[at + 1]);
  if (!Number.isInteger(value) || value < 1) {
    console.error(`${name} must be a whole number of 1 or more`);
    process.exit(1);
  }
  return value;
};
const numCards = flagValue('--cards', 10);
const runs = flagValue('--runs', 1);
const live = args.includes('--run');

if (!folder) {
  console.error('Usage: npx tsx scripts/evals/flashcard-eval.mts <folder> [--cards 10] [--runs 1] [--run]');
  process.exit(1);
}

const { generateCardsFromText, hasUsefulText, MAX_FLASHCARD_SOURCE_CHARS } = await import('../../src/services/openai.ts');

if (!existsSync(folder) || !statSync(folder).isDirectory()) {
  console.error(`${folder} is not a folder. Pass the folder that holds your .txt or .md notes.`);
  process.exit(1);
}

const notes = readdirSync(folder)
  .filter((name) => /\.(txt|md)$/i.test(name))
  .sort()
  .map((name) => ({ name, text: readFileSync(join(folder, name), 'utf8').trim().slice(0, MAX_FLASHCARD_SOURCE_CHARS) }))
  .filter((note) => hasUsefulText(note.text));   // same rule as the app: page markers do not count as text

if (notes.length === 0) {
  console.error(`No .txt or .md notes with readable text found in ${folder}`);
  process.exit(1);
}

const calls = notes.length * runs;
if (!live) {
  const inputTokens = notes.reduce((sum, note) => sum + Math.ceil(note.text.length / 4), 0) * runs;
  console.log(`Dry run. ${notes.length} notes x ${runs} run(s) = ${calls} model calls, ${numCards} cards each.`);
  console.log(`About ${inputTokens.toLocaleString()} input tokens (chars / 4) and at most ${(calls * 1500).toLocaleString()} output tokens.`);
  for (const note of notes) console.log(`  ${note.name}: ${note.text.length.toLocaleString()} chars`);
  console.log('Nothing was sent. Add --run to make the calls.');
  process.exit(0);
}

interface Row extends CardSetReport {
  note: string;
  requested: number;
  usable: number;
  ungrounded: number;
  failed: number;
}
const empty = (note: string): Row => ({
  note, requested: 0, usable: 0, ungrounded: 0, failed: 0,
  count: 0, repeatedCards: 0, answerInFront: 0, longFronts: 0, longBacks: 0,
});

// For --show: how many words of a dropped quote appear anywhere in the note. High = the model
// probably quoted real text a little differently. Low = the quote was probably made up.
function wordsFound(quote: string, source: string) {
  const sourceWords = new Set(normalizeEvidence(source).split(' '));
  const words = normalizeEvidence(quote).split(' ').filter(Boolean);
  return words.length === 0 ? 'n/a' : `${Math.round((words.filter((word) => sourceWords.has(word)).length / words.length) * 100)}%`;
}

function showFlagged(
  note: { name: string; text: string },
  rejected: { front: string; back: string; evidence: string; reason: string }[],
  cards: { front: string; back: string }[],
  firstRun: boolean,
) {
  // a few real cards from the first run, so the numbers can be checked against what a student sees
  if (firstRun) {
    console.log(`\n[sample cards] ${note.name}`);
    for (const card of cards.slice(0, 5)) console.log(`  Q: ${card.front}\n  A: ${card.back}`);
  }
  for (const card of cards.filter(answerIsInFront)) console.log(`\n[answer written in the question] ${note.name}\n  Q: ${card.front}\n  A: ${card.back}`);
  for (const card of rejected) {
    console.log(`\n[dropped, ${card.reason}] ${note.name}`);
    console.log(`  front:    ${card.front}\n  back:     ${card.back}\n  evidence: ${card.evidence}`);
    console.log(`  words of the evidence found in the note: ${wordsFound(card.evidence, note.text)}`);
  }
  cards.forEach((card, index) => {
    const earlier = cards.slice(0, index).find((other) => cardFrontsAreSimilar(card.front, other.front));
    if (earlier) console.log(`\n[repeated in the set] ${note.name}\n  earlier: ${earlier.front}\n  later:   ${card.front}`);
  });
}

const rows: Row[] = [];
for (const note of notes) {
  const row = empty(note.name);
  for (let run = 1; run <= runs; run++) {
    try {
      const result = await generateCardsFromText(note.text, { numCards });
      const cards = result.usable.slice(0, numCards);
      const checks = checkCardSet(cards);
      if (show) showFlagged(note, result.rejected, cards, run === 1);
      row.requested += result.requested;
      row.usable += cards.length;
      row.ungrounded += result.ungrounded;
      row.count += checks.count;
      row.repeatedCards += checks.repeatedCards;
      row.answerInFront += checks.answerInFront;
      row.longFronts += checks.longFronts;
      row.longBacks += checks.longBacks;
    } catch (error: any) {
      // the model errored or answered in the wrong shape; keep going with the other notes
      row.failed++;
      console.error(`${note.name} run ${run} failed:`, error?.status ?? error?.code ?? error?.message);
    }
  }
  rows.push(row);
}

const pct = (part: number, whole: number) => (whole === 0 ? 'n/a' : `${((part / whole) * 100).toFixed(1)}%`);
console.table(rows.map((row) => ({
  note: row.note,
  runs: `${runs - row.failed}/${runs}`,
  cards: row.count,
  yield: pct(row.usable, row.requested),
  ungrounded: pct(row.ungrounded, row.requested),
  repeated: pct(row.repeatedCards, row.count),
  answerInFront: pct(row.answerInFront, row.count),
  long: pct(row.longFronts + row.longBacks, row.count),
})));

const total = rows.reduce((sum, row) => {
  for (const key of Object.keys(sum) as (keyof Row)[]) if (key !== 'note') (sum[key] as number) += row[key] as number;
  return sum;
}, empty('all'));
console.log(`All notes: ${total.count} cards from ${calls - total.failed}/${calls} calls (${numCards} cards each, temperature 0.8, so scores vary run to run)`);
console.log(`  yield ${pct(total.usable, total.requested)}, ungrounded ${pct(total.ungrounded, total.requested)}, repeated ${pct(total.repeatedCards, total.count)}, answerInFront ${pct(total.answerInFront, total.count)}, long ${pct(total.longFronts + total.longBacks, total.count)}`);
