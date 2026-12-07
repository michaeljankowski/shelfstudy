// Compares the generator without and with the quality rules on every cheap signal at once.
// Dry run by default; --run makes the calls: generation per note, plus one judge call per card.
// Run from the server folder:
//   npx tsx scripts/evals/flashcard-quality-ab.mts <notes folder> [--cards 10] [--runs 2] [--judge-model gpt-4o] [--run] [--show]
//
// How to read it: the judge finds only about half of the cards a student rejects (see judge-calibration),
// and about 7 in 10 of its flags are right. So treat its flag rate as a rough signal, and trust a
// large drop more than a small one. A student's spot check is the real test.

import dotenv from 'dotenv';
import OpenAI from 'openai';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { checkCardSet, pointsAtUnseenContext } from '../../src/services/flashcardChecks.ts';
import { judgeCard, type JudgeVerdict } from '../../src/services/flashcardJudge.ts';

dotenv.config();

const args = process.argv.slice(2);
const flag = (name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const folder = args.find((arg, i) => !arg.startsWith('--') && !args[i - 1]?.startsWith('--'));
const numCards = Number(flag('--cards') ?? 10);
const runs = Number(flag('--runs') ?? 2);
const judgeModel = flag('--judge-model') ?? 'gpt-4o';
const live = args.includes('--run');
const show = args.includes('--show');

if (!folder || !existsSync(folder) || !statSync(folder).isDirectory()) {
  console.error('Usage: npx tsx scripts/evals/flashcard-quality-ab.mts <notes folder> [--cards 10] [--runs 2] [--judge-model gpt-4o] [--run] [--show]');
  process.exit(1);
}
if (![numCards, runs].every((n) => Number.isInteger(n) && n >= 1)) {
  console.error('--cards and --runs must be whole numbers of 1 or more');
  process.exit(1);
}

const { generateCardsFromText, hasUsefulText, MAX_FLASHCARD_SOURCE_CHARS } = await import('../../src/services/openai.ts');

const notes = readdirSync(folder)
  .filter((name) => /\.(txt|md)$/i.test(name))
  .sort()
  .map((name) => ({ name, text: readFileSync(join(folder, name), 'utf8').trim().slice(0, MAX_FLASHCARD_SOURCE_CHARS) }))
  .filter((note) => hasUsefulText(note.text));
if (notes.length === 0) {
  console.error(`No .txt or .md notes with readable text found in ${folder}`);
  process.exit(1);
}

// baseline = no quality rules (the prompt the labeled cards came from); candidate = the app default
const variants = [{ name: 'baseline', qualityRules: '' as string | undefined }, { name: 'candidate', qualityRules: undefined }];
const generationCalls = notes.length * variants.length * runs;
if (!live) {
  console.log(`Dry run. ${notes.length} notes x ${variants.length} prompts x ${runs} run(s) = ${generationCalls} generation calls,`);
  console.log(`then about ${generationCalls * numCards} judge calls on ${judgeModel}. Nothing was sent. Add --run to make them.`);
  process.exit(0);
}

interface Generated { variant: string; note: string; requested: number; usable: number; cards: { front: string; back: string }[]; sets: { front: string; back: string }[][] }
const generated: Generated[] = variants.map((variant) => ({ variant: variant.name, note: 'all', requested: 0, usable: 0, cards: [], sets: [] }));
for (const note of notes) {
  for (const [index, variant] of variants.entries()) {
    for (let run = 0; run < runs; run++) {
      try {
        const result = await generateCardsFromText(note.text, { numCards, ...(variant.qualityRules === undefined ? {} : { qualityRules: variant.qualityRules }) });
        const cards = result.usable.slice(0, numCards);
        generated[index].requested += result.requested;
        generated[index].usable += cards.length;
        generated[index].cards.push(...cards);
        generated[index].sets.push(cards);
      } catch (error: any) {
        console.error(`${note.name} (${variant.name}) failed:`, error?.status ?? error?.code ?? error?.message);
      }
    }
  }
}

const client = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });
const verdicts = new Map<{ front: string; back: string }, JudgeVerdict>();
const queue = generated.flatMap((g) => g.cards);
await Promise.all(Array.from({ length: 4 }, async () => {
  for (let card = queue.shift(); card; card = queue.shift()) {
    try { verdicts.set(card, await judgeCard(client as any, card, judgeModel, 'reasoning')); }
    catch (error: any) { console.error('judge call failed:', error?.status ?? error?.code ?? error?.message); }
  }
}));

const pct = (part: number, whole: number) => (whole === 0 ? 'n/a' : `${((part / whole) * 100).toFixed(0)}%`);
const table = generated.map((g) => {
  const judged = g.cards.filter((card) => verdicts.has(card));
  const v = judged.map((card) => verdicts.get(card)!);
  const sets = g.sets.map((set) => checkCardSet(set));
  const total = (key: 'repeatedCards' | 'answerInFront') => sets.reduce((sum, report) => sum + report[key], 0);
  return {
    prompt: g.variant,
    cards: g.cards.length,
    yield: pct(g.usable, g.requested),
    'judge flags': pct(v.filter((x) => !x.good).length, v.length),
    'not self-contained': pct(v.filter((x) => !x.selfContained).length, v.length),
    'does not answer': pct(v.filter((x) => !x.answersQuestion).length, v.length),
    'not one idea': pct(v.filter((x) => !x.oneIdea).length, v.length),
    'unseen context': pct(g.cards.filter(pointsAtUnseenContext).length, g.cards.length),
    repeated: pct(total('repeatedCards'), g.cards.length),
    'answer in front': pct(total('answerInFront'), g.cards.length),
  };
});
console.table(table);
console.log(`Judge: ${judgeModel}, reasoning prompt. ${notes.length} notes, ${runs} run(s) each, ${numCards} cards requested per call.`);

if (show) {
  for (const g of generated) {
    const flagged = g.cards.filter((card) => verdicts.get(card) && !verdicts.get(card)!.good);
    console.log(`\n[${g.variant}] cards the judge flagged (${flagged.length} of ${g.cards.length}), up to 12:`);
    for (const card of flagged.slice(0, 12)) console.log(`  Q: ${card.front}\n  A: ${card.back}\n  why: ${verdicts.get(card)!.reason}`);
  }
}
