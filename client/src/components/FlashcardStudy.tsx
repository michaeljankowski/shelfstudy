import { useEffect, useRef, useState } from 'react';
import axios from 'axios';
import { ArrowLeft, LoaderCircle, RotateCcw, Sparkles } from 'lucide-react';
import { buildFlashcardSet, getClass, getFlashcardSetDetail, getFlashcardSets, resetFlashcards, reviewFlashcard, updateClass } from '../api';
import { Flashcard, FlashcardSet, FlashcardSetSummary, Grade, SavedFlashcardSet } from '../types';
import ConfirmDialog from './ConfirmDialog';
import FlashcardSetHistory from './FlashcardSetHistory';
import FlashcardSetList from './FlashcardSetList';
import MathText from './MathText';
import { formatSetDate } from '../utils/flashcardSets';
import './FlashcardStudy.css';

interface Props {
  classId: number;
  onClose: () => void;
}

const MAX_RESPONSE_MS = 600_000;   // the server rejects anything longer
const MIN_SET_SIZE = 10;
const MAX_SET_SIZE = 40;
const GRADES: { grade: Grade; label: string }[] = [
  { grade: 'again', label: 'Again' },
  { grade: 'hard', label: 'Hard' },
  { grade: 'good', label: 'Good' },
  { grade: 'easy', label: 'Easy' },
];

// What is left in an earlier set: cards never answered, and cards whose last answer was a miss.
const stillToAsk = (saved: SavedFlashcardSet) =>
  saved.cards.filter((item) => item.answers.length === 0 || item.answers[item.answers.length - 1] === 'again');

// An earlier set: how each card went, and a way to carry on with the cards that are left.
function SavedSet({ saved, onContinue }: { saved: SavedFlashcardSet; onContinue: () => void }) {
  const left = stillToAsk(saved);
  const answered = saved.cards.filter((item) => item.answers.length > 0).length;
  return (
    <>
      <div className="flashcard-saved-head">
        <h3>{saved.prompt || 'All sources'}</h3>
        <p>{formatSetDate(saved.createdAt)} · {saved.cards.length} {saved.cards.length === 1 ? 'card' : 'cards'} · {answered} answered</p>
        {left.length > 0
          ? <button type="button" onClick={onContinue}>Continue this set, {left.length} left</button>
          : <p>Every card in this set has been answered.</p>}
      </div>
      <FlashcardSetList
        cards={saved.cards}
        answers={Object.fromEntries(saved.cards.map((item) => [item.id, item.answers]))}
        waiting={new Set(left.map((item) => item.id))}
        showUnreached
      />
    </>
  );
}

function requestError(error: unknown, fallback: string) {
  const message = axios.isAxiosError(error) ? error.response?.data?.error : undefined;
  return typeof message === 'string' && message ? message : fallback;
}

export default function FlashcardStudy({ classId, onClose }: Props) {
  const [prompt, setPrompt] = useState('');
  const [size, setSize] = useState('');
  const [examDate, setExamDate] = useState('');
  const [examError, setExamError] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [cardSet, setCardSet] = useState<FlashcardSet | null>(null);
  const [queue, setQueue] = useState<Flashcard[]>([]);
  const [answers, setAnswers] = useState<Record<number, Grade[]>>({});
  const [sets, setSets] = useState<FlashcardSetSummary[]>([]);
  const [viewing, setViewing] = useState<SavedFlashcardSet | null>(null);
  const [opening, setOpening] = useState(false);
  const [openError, setOpenError] = useState('');
  const [flipped, setFlipped] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [confirmingReset, setConfirmingReset] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [resetError, setResetError] = useState('');
  const [resetNote, setResetNote] = useState('');
  const shownAt = useRef(0);

  useEffect(() => {
    let active = true;
    getClass(classId)
      .then((response) => { if (active) setExamDate(response.data.exam_date ?? ''); })
      .catch(() => {});
    return () => { active = false; };
  }, [classId]);

  // The earlier sets are shown on the dashboard, so they are read again each time the student returns to it.
  // A failure leaves the list empty: the sets themselves still work without it.
  const onDashboard = cardSet === null && viewing === null;
  useEffect(() => {
    if (!onDashboard) return;
    let active = true;
    getFlashcardSets(classId)
      .then((response) => { if (active) setSets(response.data.sets); })
      .catch(() => { if (active) setSets([]); });
    return () => { active = false; };
  }, [classId, onDashboard]);

  const saveExamDate = async (value: string) => {
    setExamDate(value);
    setExamError('');
    try {
      await updateClass(classId, { examDate: value || null });
    } catch (saveError) {
      setExamError(requestError(saveError, 'Could not save the exam date.'));
    }
  };

  const confirmReset = async () => {
    setResetting(true);
    setResetError('');
    try {
      const { data } = await resetFlashcards(classId);
      setConfirmingReset(false);
      setError('');
      setSets([]);
      setResetNote(`${data.deleted === 0 ? 'There were no cards in this class.' : `Deleted ${data.deleted} ${data.deleted === 1 ? 'card' : 'cards'}.`} Your next set is made from your sources.`);
    } catch (resetFailure) {
      setResetError(requestError(resetFailure, 'Could not reset the cards. Try again.'));
    } finally {
      setResetting(false);
    }
  };

  const startSet = async (event: React.FormEvent) => {
    event.preventDefault();
    if (loading) return;
    const requested = size.trim() === '' ? undefined : Number(size);
    if (requested !== undefined && !Number.isInteger(requested)) {
      setError('Cards must be a whole number.');
      return;
    }
    if (requested !== undefined && requested > MAX_SET_SIZE) {
      setError(`Too many cards. A set holds up to ${MAX_SET_SIZE}.`);
      return;
    }
    if (requested !== undefined && requested < MIN_SET_SIZE) {
      setError(`A set has at least ${MIN_SET_SIZE} cards.`);
      return;
    }
    setLoading(true);
    setError('');
    setResetNote('');
    try {
      const { data } = await buildFlashcardSet(classId, prompt.trim() || undefined, requested);
      setCardSet(data);
      setQueue(data.cards);
      setAnswers({});
      setFlipped(false);
      shownAt.current = Date.now();
    } catch (buildError) {
      setError(requestError(buildError, 'Could not build a flashcard set right now.'));
    } finally {
      setLoading(false);
    }
  };

  const current = queue[0];

  const answer = async (grade: Grade) => {
    if (!cardSet || !current || submitting) return;
    setSubmitting(true);
    setError('');
    try {
      const responseMs = Math.min(MAX_RESPONSE_MS, Date.now() - shownAt.current);
      const { data } = await reviewFlashcard(current.id, grade, cardSet.sessionId, responseMs);
      setAnswers((previous) => ({ ...previous, [current.id]: [...(previous[current.id] ?? []), grade] }));
      setQueue(([head, ...rest]) => {
        // a missed card comes back requeueAfter cards later; anything else leaves the set
        if (grade === 'again' && data.requeueAfter !== null) rest.splice(Math.min(data.requeueAfter, rest.length), 0, head);
        return rest;
      });
      setFlipped(false);
      shownAt.current = Date.now();
    } catch (reviewError) {
      setError(requestError(reviewError, 'Could not save that answer. Try again.'));
    } finally {
      setSubmitting(false);
    }
  };

  const endSet = () => {
    setCardSet(null);
    setQueue([]);
    setFlipped(false);
    setError('');
  };

  const openSet = async (setId: string) => {
    if (opening) return;
    setOpening(true);
    setOpenError('');
    try {
      const { data } = await getFlashcardSetDetail(classId, setId);
      setViewing(data);
    } catch (openFailure) {
      setOpenError(requestError(openFailure, 'Could not open that set. Try again.'));
    } finally {
      setOpening(false);
    }
  };

  const continueSet = (saved: SavedFlashcardSet) => {
    const cards = saved.cards.map(({ id, front, back }) => ({ id, front, back }));
    const left = new Set(stillToAsk(saved).map((item) => item.id));
    setCardSet({ sessionId: saved.id, size: cards.length, cards });
    setQueue(cards.filter((item) => left.has(item.id)));
    setAnswers(Object.fromEntries(saved.cards.map((item) => [item.id, item.answers])));
    setViewing(null);
    setFlipped(false);
    setError('');
    shownAt.current = Date.now();
  };

  const total = cardSet?.cards.length ?? 0;
  const done = total - new Set(queue.map((card) => card.id)).size;
  const waiting = new Set(queue.map((card) => card.id));
  const missed = Object.values(answers).filter(([first]) => first === 'again').length;

  return (
    <section className="flashcard-study" aria-labelledby="flashcard-study-title">
      <header className="flashcard-study-header">
        <button type="button" className="flashcard-study-back" onClick={onClose}>
          <ArrowLeft size={18} />
          Back to chat
        </button>
        <div>
          <p>Spaced review</p>
          <h2 id="flashcard-study-title">Flash Cards</h2>
        </div>
        {cardSet && (
          <button type="button" className="flashcard-study-regenerate" onClick={endSet}>
            End set
          </button>
        )}
        {!cardSet && viewing && (
          <button type="button" className="flashcard-study-regenerate" onClick={() => setViewing(null)}>
            All sets
          </button>
        )}
      </header>

      {confirmingReset && (
        <ConfirmDialog
          title="Reset flash cards for this class?"
          confirmLabel="Reset all cards"
          busyLabel="Resetting…"
          icon={<RotateCcw size={16} />}
          busy={resetting}
          error={resetError}
          onCancel={() => setConfirmingReset(false)}
          onConfirm={() => void confirmReset()}
        >
          <p>This deletes every flash card in this class and your progress on them. This cannot be undone.</p>
          <p>Your sources, chats and exam date stay. The next set you build is made entirely from your sources.</p>
        </ConfirmDialog>
      )}

      <div className={`flashcard-study-body${cardSet || viewing ? ' has-set' : ''}`}>
        {!cardSet && !viewing && (
          <>
            <form className="flashcard-config" onSubmit={startSet} noValidate>
              <label className="flashcard-config-focus">
                <span>What should the new cards cover?</span>
                <input
                  type="text"
                  value={prompt}
                  maxLength={500}
                  onChange={(event) => setPrompt(event.target.value)}
                  placeholder="Example: chapter 4, definitions and common mistakes"
                  disabled={loading}
                />
                <span className="flashcard-config-note">Only steers new cards. Cards you already have are picked by how well you remember them.</span>
              </label>
              <label className="flashcard-config-count">
                <span>Cards</span>
                <input
                  type="number"
                  min={10}
                  max={40}
                  value={size}
                  placeholder="Auto"
                  onChange={(event) => setSize(event.target.value)}
                  disabled={loading}
                />
              </label>
              <button type="submit" disabled={loading}>
                <Sparkles size={17} />
                Build set
              </button>
            </form>

            <div className="flashcard-exam">
              <label>
                <span>Exam date (optional)</span>
                <input type="date" value={examDate} onChange={(event) => void saveExamDate(event.target.value)} />
              </label>
              <p>Cards in this class come back sooner as the date nears.</p>
              {examError && <p role="alert">{examError}</p>}
            </div>

            <div className="flashcard-reset">
              <div>
                <strong>Start over</strong>
                <p>Delete every card in this class and your progress on them, so the next set is all new.</p>
              </div>
              <button type="button" onClick={() => { setResetError(''); setConfirmingReset(true); }} disabled={loading}>
                <RotateCcw size={16} />
                Reset cards
              </button>
            </div>

            {resetNote && <p className="flashcard-reset-note" role="status">{resetNote}</p>}

            {loading && (
              <div className="flashcard-study-state" role="status">
                <LoaderCircle className="flashcard-study-spinner" size={28} />
                <h3>Building your set</h3>
                <p>Picking cards to review and writing new ones from your sources…</p>
              </div>
            )}

            {!loading && error && (
              <div className="flashcard-study-state" role="alert">
                <h3>Could not build a set</h3>
                <p>{error}</p>
              </div>
            )}

            {!loading && !error && sets.length > 0 && <FlashcardSetHistory sets={sets} onOpen={(setId) => void openSet(setId)} />}
            {!loading && !error && openError && <p className="flashcard-answer-error" role="alert">{openError}</p>}

            {!loading && !error && sets.length === 0 && (
              <div className="flashcard-study-state">
                <h3>Build a study set</h3>
                <p>A set mixes cards you struggled with, new material, and cards that are due. Leave the size on Auto to match your sources.</p>
              </div>
            )}
          </>
        )}

        {cardSet && current && (
          <>
            {cardSet.notice && <p className="flashcard-set-notice" role="status">{cardSet.notice}</p>}
            <div className="flashcard-study-progress">
              <span>{done} of {total} done</span>
              <div className="flashcard-study-progress-track" aria-hidden="true">
                <span style={{ width: `${total ? (done / total) * 100 : 0}%` }} />
              </div>
            </div>

            <button
              type="button"
              className={`flashcard${flipped ? ' flipped' : ''}`}
              aria-pressed={flipped}
              onClick={() => setFlipped((value) => !value)}
            >
              <span className="flashcard-side-label">{flipped ? 'Answer' : 'Question'}</span>
              <span className="flashcard-content"><MathText>{flipped ? current.back : current.front}</MathText></span>
              <span className="flashcard-hint">Click or press Space to {flipped ? 'see the question' : 'reveal the answer'}</span>
            </button>

            <div className={`flashcard-grades${flipped ? '' : ' pending'}`} role="group" aria-label="How well did you remember it?">
              {GRADES.map(({ grade, label }) => (
                <button key={grade} type="button" onClick={() => void answer(grade)} disabled={submitting}>
                  {label}
                </button>
              ))}
            </div>
            {error && <p className="flashcard-answer-error" role="alert">{error}</p>}
            <FlashcardSetList cards={cardSet.cards} answers={answers} waiting={waiting} currentId={current.id} />
          </>
        )}

        {cardSet && !current && (
          <div className="flashcard-study-state" role="status">
            <h3>Set complete</h3>
            <p>
              {total} {total === 1 ? 'card' : 'cards'} reviewed
              {missed > 0 ? `, ${missed} missed on the first try. They will come back sooner.` : ', none missed on the first try.'}
            </p>
            <button type="button" onClick={endSet}>Build another set</button>
          </div>
        )}
        {cardSet && !current && <FlashcardSetList cards={cardSet.cards} answers={answers} waiting={waiting} />}

        {!cardSet && viewing && (
          <SavedSet saved={viewing} onContinue={() => continueSet(viewing)} />
        )}
      </div>
    </section>
  );
}
