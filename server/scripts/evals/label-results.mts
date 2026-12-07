// Scores the labeled sheet from flashcard-label-sheet.mts: share of good cards per prompt.
// Run from the server folder:
//   npx tsx scripts/evals/label-results.mts [labels folder, default ~/eval-labels] [--sheet labeled.csv]
// The good column can be 1/0 or True/False (spreadsheet apps rewrite 1 and 0 as TRUE and FALSE).

import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseCsv } from './csv.mts';

const args = process.argv.slice(2);
const sheetFlag = args.indexOf('--sheet');
const dir = args.find((arg, i) => !arg.startsWith('--') && (sheetFlag === -1 || i !== sheetFlag + 1)) ?? join(homedir(), 'eval-labels');
const sheetPath = sheetFlag === -1 ? join(dir, 'cards-to-label.csv') : resolve(dir, args[sheetFlag + 1] ?? '');
const keyPath = join(dir, 'key.json');
if (!existsSync(sheetPath) || !existsSync(keyPath)) {
  console.error(`Expected cards-to-label.csv and key.json in ${dir}`);
  process.exit(1);
}

const [header, ...body] = parseCsv(readFileSync(sheetPath, 'utf8'));
const col = (name: string) => header.indexOf(name);
const key = new Map((JSON.parse(readFileSync(keyPath, 'utf8')) as { id: number; variant: string; note: string }[]).map((entry) => [entry.id, entry]));

const stats: Record<string, { good: number; bad: number; badCards: string[] }> = {};
let unlabeled = 0;
let invalid = 0;
for (const row of body) {
  const entry = key.get(Number(row[col('id')]));
  const label = row[col('good')]?.trim().toLowerCase();
  if (!entry) continue;
  if (label === '' || label === undefined) { unlabeled++; continue; }
  const isGood = ['1', 'true', 'yes'].includes(label);
  if (!isGood && !['0', 'false', 'no'].includes(label)) { invalid++; continue; }
  const s = (stats[entry.variant] ??= { good: 0, bad: 0, badCards: [] });
  if (isGood) s.good++;
  else {
    s.bad++;
    s.badCards.push(`  #${row[col('id')]} ${row[col('question')]} -> ${row[col('answer')]}${row[col('why_bad')] ? `   [${row[col('why_bad')]}]` : ''}`);
  }
}

// 95% Wilson interval for a share, which behaves better than the plain one at small n
function wilson(good: number, n: number): [number, number] {
  if (n === 0) return [0, 0];
  const z = 1.96;
  const p = good / n;
  const centre = (p + (z * z) / (2 * n)) / (1 + (z * z) / n);
  const half = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / (1 + (z * z) / n);
  return [Math.max(0, centre - half), Math.min(1, centre + half)];
}

if (unlabeled > 0) console.log(`Note: ${unlabeled} cards are still unlabeled and were skipped.`);
if (invalid > 0) console.log(`Note: ${invalid} rows have a good value that is not 1/0 or True/False and were skipped.`);
for (const variant of ['old', 'new']) {
  const s = stats[variant];
  if (!s) { console.log(`${variant} prompt: no labeled cards`); continue; }
  const n = s.good + s.bad;
  const [low, high] = wilson(s.good, n);
  console.log(`${variant} prompt: ${s.good}/${n} good (${((s.good / n) * 100).toFixed(0)}%, 95% range ${(low * 100).toFixed(0)}-${(high * 100).toFixed(0)}%)`);
}
console.log('\nCards you marked bad:');
for (const variant of ['old', 'new']) {
  console.log(`${variant} prompt`);
  for (const line of stats[variant]?.badCards ?? []) console.log(line);
}
console.log('\nIf the two ranges overlap, 30 cards cannot tell the prompts apart. Read the bad cards for a pattern instead.');
