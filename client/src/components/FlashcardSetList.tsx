import { Flashcard, Grade } from '../types';
import MathText from './MathText';

// How a card went in this set, hardest first. The first answer decides it, because only that one
// changes the card. A card missed once is "missed", one missed again when it came back is "missed
// often". Each tier has a coloured dot and always a word beside it, so colour is never the only cue.
type Tier = 'missed-often' | 'missed' | 'hard' | 'good' | 'easy' | 'unanswered';

const TIERS: { tier: Tier; label: string }[] = [
  { tier: 'missed-often', label: 'Missed more than once' },
  { tier: 'missed', label: 'Missed' },
  { tier: 'hard', label: 'Hard' },
  { tier: 'good', label: 'Good' },
  { tier: 'easy', label: 'Easy' },
  { tier: 'unanswered', label: 'Not answered' },
];

function tierOf(answers: Grade[] | undefined): Tier {
  if (!answers || answers.length === 0) return 'unanswered';
  const [first] = answers;
  if (first === 'again') return answers.filter((grade) => grade === 'again').length > 1 ? 'missed-often' : 'missed';
  return first;
}

interface Props {
  cards: Flashcard[];
  answers: Record<number, Grade[]>;
  waiting: Set<number>;        // cards still to be asked: their answers stay hidden
  currentId?: number;
  showUnreached?: boolean;     // an earlier set lists cards that were never reached; a live set does not yet
}

// The cards of a set, like a Quizlet term list but grouped by how they went. A card that has left the
// queue shows both sides. The card on screen and a card waiting to come back show only the question, so
// the list never gives away an answer that is still to be asked.
export default function FlashcardSetList({ cards, answers, waiting, currentId, showUnreached = false }: Props) {
  const current = cards.find((card) => card.id === currentId);
  const others = cards.filter((card) => card.id !== currentId && (showUnreached || (answers[card.id]?.length ?? 0) > 0));
  if (!current && others.length === 0) return null;

  const groups = TIERS
    .map(({ tier, label }) => ({ tier, label, items: others.filter((card) => tierOf(answers[card.id]) === tier) }))
    .filter((group) => group.items.length > 0);

  const row = (card: Flashcard) => {
    const isCurrent = card.id === currentId;
    const hidden = isCurrent || waiting.has(card.id);
    const status = isCurrent ? 'Now' : hidden ? ((answers[card.id]?.length ?? 0) > 0 ? 'Coming back' : 'Not answered') : '';
    return (
      <li key={card.id} className={`flashcard-list-row${isCurrent ? ' current' : ''}${status ? ' has-status' : ''}`} aria-current={isCurrent ? 'step' : undefined}>
        <div className="flashcard-list-front"><MathText>{card.front}</MathText></div>
        <div className="flashcard-list-back">
          {hidden ? <span className="flashcard-list-hidden">Answer hidden until you have answered this card</span> : <MathText>{card.back}</MathText>}
        </div>
        {status && <span className={`flashcard-list-status ${isCurrent ? 'now' : 'waiting'}`}>{status}</span>}
      </li>
    );
  };

  return (
    <section className="flashcard-list" aria-labelledby="flashcard-list-title">
      <h3 id="flashcard-list-title">Cards in this set <span>{others.length + (current ? 1 : 0)} of {cards.length}</span></h3>
      {current && <ol className="flashcard-list-now" aria-label="Current card">{row(current)}</ol>}
      {groups.map(({ tier, label, items }) => (
        <div key={tier} className="flashcard-list-group">
          <h4>
            <span className={`flashcard-dot ${tier}`} aria-hidden="true" />
            {label}
            <span className="flashcard-list-count">{items.length}</span>
          </h4>
          <ol aria-label={label}>{items.map(row)}</ol>
        </div>
      ))}
    </section>
  );
}
