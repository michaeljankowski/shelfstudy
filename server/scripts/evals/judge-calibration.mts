// Checks the model judge against your labels: does it call the same cards good and bad as you did?
// Dry run by default. --run makes one small model call per labeled card (gpt-4o-mini unless --model).
// Run from the server folder:
//   npx tsx scripts/evals/judge-calibration.mts [labels folder, default ~/eval-labels] --sheet "cards-labeled (1).csv" [--model gpt-4o-mini] [--variant plain|reasoning] [--run]
//
// Read it in this order: kappa, then the disagreements. Raw agreement alone can look fine when most
// cards are good, because a judge that passes everything would already agree with you that often.

import dotenv from 'dotenv';
import OpenAI from 'openai';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { agreementStats, judgeCard, type JudgeVariant, type JudgeVerdict } from '../../src/services/flashcardJudge.ts';
import { parseCsv } from './csv.mts';

dotenv.config();

const args = process.argv.slice(2);
const flag = (name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const dir = args.find((arg, i) => !arg.startsWith('--') && !args[i - 1]?.startsWith('--')) ?? join(homedir(), 'eval-labels');
const sheet = flag('--sheet');
const model = flag('--model') ?? 'gpt-4o-mini';
const variant = (flag('--variant') ?? 'plain') as JudgeVariant;
const live = args.includes('--run');

if (variant !== 'plain' && variant !== 'reasoning') {
  console.error('--variant must be plain or reasoning');
  process.exit(1);
}
if (!sheet) {
  console.error('Usage: npx tsx scripts/evals/judge-calibration.mts [labels folder] --sheet <labeled csv> [--model name] [--run]');
  process.exit(1);
}
const sheetPath = resolve(dir, sheet);
if (!existsSync(sheetPath)) {
  console.error(`${sheetPath} not found`);
  process.exit(1);
}

const [header, ...body] = parseCsv(readFileSync(sheetPath, 'utf8'));
const col = (name: string) => header.indexOf(name);
const cards = body.flatMap((row) => {
  const label = row[col('good')]?.trim().toLowerCase();
  const human = ['1', 'true', 'yes'].includes(label) ? true : ['0', 'false', 'no'].includes(label) ? false : undefined;
  return human === undefined ? [] : [{ id: Number(row[col('id')]), front: row[col('question')], back: row[col('answer')], human, why: row[col('why_bad')] ?? '' }];
});
if (cards.length === 0) {
  console.error('No labeled cards found. The good column needs 1/0 or True/False.');
  process.exit(1);
}

if (!live) {
  console.log(`Dry run. ${cards.length} labeled cards -> ${cards.length} judge calls on ${model} (${variant}), about ${(cards.length * 450).toLocaleString()} tokens in total.`);
  console.log('Nothing was sent. Add --run to make the calls.');
  process.exit(0);
}

const client = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });
const verdicts = new Map<number, JudgeVerdict>();
let failed = 0;
const queue = [...cards];
// four at a time keeps it quick without hammering the rate limit
await Promise.all(Array.from({ length: 4 }, async () => {
  for (let card = queue.shift(); card; card = queue.shift()) {
    try {
      verdicts.set(card.id, await judgeCard(client as any, card, model, variant));
    } catch (error: any) {
      failed++;
      console.error(`card ${card.id} failed:`, error?.status ?? error?.code ?? error?.message);
    }
  }
}));

const judged = cards.filter((card) => verdicts.has(card.id));
const stats = agreementStats(judged.map((card) => ({ human: card.human, judge: verdicts.get(card.id)!.good })));
const pct = (x: number) => `${(x * 100).toFixed(0)}%`;
const humanGood = judged.filter((card) => card.human).length / judged.length;

console.log(`Judge ${model} (${variant}) on ${judged.length} labeled cards${failed ? ` (${failed} failed and were skipped)` : ''}\n`);
console.log('                      judge: bad   judge: good');
console.log(`  you: bad           ${String(stats.badCaught).padStart(10)}   ${String(stats.badMissed).padStart(11)}`);
console.log(`  you: good          ${String(stats.falseAlarms).padStart(10)}   ${String(stats.goodKept).padStart(11)}`);
console.log(`\nagreement ${pct(stats.agreement)}   (a judge that passes everything would get ${pct(humanGood)})`);
console.log(`kappa ${stats.kappa.toFixed(2)}   (rule of thumb: under 0.4 weak, 0.4-0.6 moderate, 0.6-0.8 good, over 0.8 strong)`);
console.log(`when it flags a card it is right ${pct(stats.precisionBad)} of the time; it finds ${pct(stats.recallBad)} of your bad cards`);

const criterion = (v: JudgeVerdict) => [!v.selfContained && 'not self-contained', !v.answersQuestion && 'does not answer', !v.oneIdea && 'not one idea'].filter(Boolean).join(', ');
console.log('\nWhere it disagrees with you:');
for (const card of judged) {
  const verdict = verdicts.get(card.id)!;
  if (verdict.good === card.human) continue;
  console.log(`\n#${card.id} ${card.front}\n  A: ${card.back}`);
  console.log(`  you: ${card.human ? 'good' : `bad (${card.why || 'no reason given'})`}`);
  console.log(`  judge: ${verdict.good ? 'good' : `bad [${criterion(verdict)}] ${verdict.reason}`}`);
}

const outPath = join(dir, `judge-verdicts-${model}-${variant}-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, '')}.json`);
writeFileSync(outPath, JSON.stringify(judged.map((card) => ({ id: card.id, human: card.human, ...verdicts.get(card.id) })), null, 2));
console.log(`\nVerdicts saved to ${outPath}`);
