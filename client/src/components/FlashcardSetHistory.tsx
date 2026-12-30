import { ChevronRight } from 'lucide-react';
import { FlashcardSetSummary } from '../types';
import { formatSetDate } from '../utils/flashcardSets';

interface Props {
  sets: FlashcardSetSummary[];
  onOpen: (id: string) => void;
}

// Earlier sets for the class, newest first. Opening one shows how each card went and lets the student carry on.
export default function FlashcardSetHistory({ sets, onOpen }: Props) {
  return (
    <section className="flashcard-history" aria-labelledby="flashcard-history-title">
      <h3 id="flashcard-history-title">Your sets</h3>
      <ul>
        {sets.map((set) => (
          <li key={set.id}>
            <button type="button" onClick={() => onOpen(set.id)}>
              <span className="flashcard-history-main">
                <strong>{set.prompt || 'All sources'}</strong>
                <span>{formatSetDate(set.createdAt)}</span>
              </span>
              <span className="flashcard-history-count">
                {set.size} {set.size === 1 ? 'card' : 'cards'}
                <span>{set.answered} of {set.size} answered</span>
              </span>
              <ChevronRight size={18} aria-hidden="true" />
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
