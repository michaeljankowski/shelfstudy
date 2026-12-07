// Writes a blind sheet for labeling flashcards: cards from an old and a new prompt, shuffled together
// (--compare evidence: old vs new evidence rule, the default; --compare quality: without vs with the quality rules). Which prompt made which card is in key.json, not in the sheet.
// Makes real model calls (gpt-4o-mini), 2 per note.
// Run from the server folder:
//   npx tsx scripts/evals/flashcard-label-sheet.mts <notes folder> [--per-note 10] [--out ~/eval-labels] [--compare evidence|quality]
// Then open cards-to-label.csv, put 1 (good card) or 0 (bad card) in the good column, and optionally
// say why in why_bad. Do not open key.json until you are done. Score it with label-results.mts.

import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { cardFrontsAreSimilar } from '../../src/services/flashcardChecks.ts';

const args = process.argv.slice(2);
const flag = (name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const folder = args.find((arg, i) => !arg.startsWith('--') && !args[i - 1]?.startsWith('--'));
const perNote = Number(flag('--per-note') ?? 10);
const outDir = flag('--out') ?? join(homedir(), 'eval-labels');
const compare = flag('--compare') ?? 'evidence';

if (!folder || !existsSync(folder) || !statSync(folder).isDirectory()) {
  console.error('Usage: npx tsx scripts/evals/flashcard-label-sheet.mts <notes folder> [--per-note 10] [--out dir] [--compare evidence|quality]');
  process.exit(1);
}
if (compare !== 'evidence' && compare !== 'quality') {
  console.error('--compare must be evidence or quality');
  process.exit(1);
}
if (!Number.isInteger(perNote) || perNote < 1) {
  console.error('--per-note must be a whole number of 1 or more');
  process.exit(1);
}

const sheetPath = join(outDir, 'cards-to-label.csv');
const keyPath = join(outDir, 'key.json');
// never overwrite: a sheet that already exists may hold hours of labels
if (existsSync(sheetPath) || existsSync(keyPath)) {
  console.error(`${outDir} already has a sheet or key. Move or rename it first; this script will not overwrite it.`);
  process.exit(1);
}

const { EVIDENCE_RULE, generateCardsFromText, hasUsefulText, MAX_FLASHCARD_SOURCE_CHARS } = await import('../../src/services/openai.ts');

const OLD_EVIDENCE_RULE = 'For every card, copy a short exact excerpt from the notes into evidence that supports the whole answer.';
const variants = compare === 'quality'
  ? [{ name: 'old', options: { qualityRules: '' } }, { name: 'new', options: {} }]
  : [{ name: 'old', options: { evidenceRule: OLD_EVIDENCE_RULE } }, { name: 'new', options: { evidenceRule: EVIDENCE_RULE } }];

const notes = readdirSync(folder)
  .filter((name) => /\.(txt|md)$/i.test(name))
  .sort()
  .map((name) => ({ name, text: readFileSync(join(folder, name), 'utf8').trim().slice(0, MAX_FLASHCARD_SOURCE_CHARS) }))
  .filter((note) => hasUsefulText(note.text));
if (notes.length === 0) {
  console.error(`No .txt or .md notes with readable text found in ${folder}`);
  process.exit(1);
}

const rows: { variant: string; note: string; question: string; answer: string }[] = [];
for (const note of notes) {
  for (const variant of variants) {
    try {
      const result = await generateCardsFromText(note.text, { numCards: perNote, ...variant.options });
      for (const card of result.usable.slice(0, perNote)) rows.push({ variant: variant.name, note: note.name, question: card.front, answer: card.back });
    } catch (error: any) {
      console.error(`${note.name} (${variant.name}) failed:`, error?.status ?? error?.code ?? error?.message);
    }
  }
}

// Fisher-Yates shuffle, so the order says nothing about the prompt or the note
for (let i = rows.length - 1; i > 0; i--) {
  const j = Math.floor(Math.random() * (i + 1));
  [rows[i], rows[j]] = [rows[j], rows[i]];
}

// the two prompts often write the same card for the same note; keep one, chosen by the shuffle above, so neither prompt is favored
const kept = rows.filter((row, i) => !rows.slice(0, i).some((earlier) => earlier.note === row.note && cardFrontsAreSimilar(row.question, earlier.question)));
rows.length = 0;
rows.push(...kept);

const csv = (value: string | number) => `"${String(value).replace(/"/g, '""')}"`;
mkdirSync(outDir, { recursive: true });
writeFileSync(sheetPath, ['id,question,answer,good,why_bad', ...rows.map((row, i) => [i + 1, csv(row.question), csv(row.answer), '', ''].join(','))].join('\n') + '\n');
writeFileSync(keyPath, JSON.stringify(rows.map((row, i) => ({ id: i + 1, variant: row.variant, note: row.note })), null, 2));

const count = (variant: string) => rows.filter((row) => row.variant === variant).length;
console.log(`Wrote ${rows.length} cards (${count('old')} old prompt, ${count('new')} new prompt) to ${sheetPath}`);
console.log('Label the good column (1 = good card, 0 = bad), then run label-results.mts. Do not open key.json yet.');
