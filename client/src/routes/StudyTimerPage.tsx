import { useMemo, useState } from 'react';
import { Trash2 } from 'lucide-react';
import AppShell from './AppShell';
import BackButton from '../components/BackButton';
import TimerControls from '../components/TimerControls';
import { useStudyTimer } from '../timer/StudyTimerProvider';
import { formatTotal, sessionMs, startOfDay, startOfWeek, studiedBetween } from '../utils/studyTime';
import './StudyTimerPage.css';

const RECENT_LIMIT = 10;

const whenLabel = (iso: string) => new Date(iso).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

export default function StudyTimerPage() {
  const { sessions, classes, running, now, loading, remove } = useStudyTimer();
  const [classId, setClassId] = useState('');

  const className = (id: number | null) => classes.find((cls) => cls.id === id)?.name ?? null;

  const totals = useMemo(() => {
    const today = new Date(now);
    return {
      today: studiedBetween(sessions, startOfDay(today), startOfDay(today, 1), now),
      week: studiedBetween(sessions, startOfWeek(today), startOfDay(today, 1), now),
    };
  }, [sessions, now]);

  const recent = sessions.filter((session) => session.ended_at !== null).slice(0, RECENT_LIMIT);
  // while a session runs, the picker shows the class it was started for
  const shownClassId = running ? String(running.class_id ?? '') : classId;

  return (
    <AppShell>
      <div className="folders-panel timer-page">
        <header className="timer-header">
          <BackButton />
          <h1>Study timer</h1>
        </header>

        <div className="timer-layout">
          <section className="timer-card" aria-label="Timer">
            <TimerControls startClassId={classId ? Number(classId) : undefined}>
              <label className="timer-class">
                <span>Class (optional)</span>
                <select value={shownClassId} onChange={(event) => setClassId(event.target.value)} disabled={Boolean(running) || loading}>
                  <option value="">No class</option>
                  {classes.map((cls) => <option key={cls.id} value={cls.id}>{cls.name}</option>)}
                </select>
              </label>
            </TimerControls>
          </section>

          <div className="timer-side">
            <section className="timer-totals" aria-label="Time studied">
              <div><span className="timer-total-label">Today</span><strong>{formatTotal(totals.today)}</strong></div>
              <div><span className="timer-total-label">This week</span><strong>{formatTotal(totals.week)}</strong></div>
            </section>

            <section className="timer-recent" aria-labelledby="timer-recent-title">
              <h2 id="timer-recent-title">Recent sessions</h2>
              {loading ? (
                <p className="timer-empty">Loading…</p>
              ) : recent.length === 0 ? (
                <p className="timer-empty">No sessions yet. Start the timer when you sit down to study.</p>
              ) : (
                <ul className="timer-recent-list">
                  {recent.map((session) => (
                    <li key={session.id}>
                      <span className="timer-recent-when">{whenLabel(session.started_at)}</span>
                      <span className="timer-recent-class">{className(session.class_id) ?? 'No class'}</span>
                      <span className="timer-recent-length">{formatTotal(sessionMs(session))}</span>
                      <button type="button" className="timer-delete" aria-label={`Delete session from ${whenLabel(session.started_at)}`} onClick={() => remove(session)}>
                        <Trash2 size={16} aria-hidden="true" />
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </div>
        </div>
      </div>
    </AppShell>
  );
}
