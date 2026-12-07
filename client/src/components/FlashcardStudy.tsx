import { useEffect, useRef, useState } from 'react';
import axios from 'axios';
import { ArrowLeft, LoaderCircle, Sparkles } from 'lucide-react';
import { buildFlashcardSet, getClass, reviewFlashcard, updateClass } from '../api';
import { Flashcard, FlashcardSet, Grade } from '../types';
import './FlashcardStudy.css';

interface Props {
  classId: number;
  onClose: () => void;
}

const MAX_RESPONSE_MS = 600_000;   // the server rejects anything longer
const GRADES: { grade: Grade; label: string }[] = [
  { grade: 'again', label: 'Again' },
  { grade: 'hard', label: 'Hard' },
  { grade: 'good', label: 'Good' },
  { grade: 'easy', label: 'Easy' },
];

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
  const [firstGrades, setFirstGrades] = useState<Record<number, Grade>>({});
  const [flipped, setFlipped] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const shownAt = useRef(0);

  useEffect(() => {
    let active = true;
    getClass(classId)
      .then((response) => { if (active) setExamDate(response.data.exam_date ?? ''); })
      .catch(() => {});
    return () => { active = false; };
  }, [classId]);

  const saveExamDate = async (value: string) => {
    setExamDate(value);
    setExamError('');
    try {
      await updateClass(classId, { examDate: value || null });
    } catch (saveError) {
      setExamError(requestError(saveError, 'Could not save the exam date.'));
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
    setLoading(true);
    setError('');
    try {
      const { data } = await buildFlashcardSet(classId, prompt.trim() || undefined, requested);
      setCardSet(data);
      setQueue(data.cards);
      setFirstGrades({});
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
      setFirstGrades((previous) => (current.id in previous ? previous : { ...previous, [current.id]: grade }));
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

  const total = cardSet?.cards.length ?? 0;
  const done = total - new Set(queue.map((card) => card.id)).size;
  const missed = Object.values(firstGrades).filter((grade) => grade === 'again').length;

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
      </header>

      <div className="flashcard-study-body">
        {!cardSet && (
          <>
            <form className="flashcard-config" onSubmit={startSet}>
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

            {!loading && !error && (
              <div className="flashcard-study-state">
                <h3>Build a study set</h3>
                <p>A set mixes cards you struggled with, new material, and cards that are due. Leave the size on Auto to match your sources.</p>
              </div>
            )}
          </>
        )}

        {cardSet && current && (
          <>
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
              <span className="flashcard-content">{flipped ? current.back : current.front}</span>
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
      </div>
    </section>
  );
}
