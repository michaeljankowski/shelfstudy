import { useEffect, useMemo, useState } from 'react';
import axios from 'axios';
import { Play, Square, Trash2 } from 'lucide-react';
import AppShell from './AppShell';
import BackButton from '../components/BackButton';
import { deleteStudySession, getClasses, getStudySessions, startStudySession, stopStudySession } from '../api';
import { Class, StudySession } from '../types';
import { formatClock, formatTotal, sessionMs, startOfDay, startOfWeek, studiedBetween } from '../utils/studyTime';
import './StudyTimerPage.css';

const RECENT_LIMIT = 10;

const whenLabel = (iso: string) => new Date(iso).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

export default function StudyTimerPage() {
  const [sessions, setSessions] = useState<StudySession[]>([]);
  const [classes, setClasses] = useState<Class[]>([]);
  const [classId, setClassId] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());

  // the server holds the running session, so a reload or a second tab finds the same clock
  const running = sessions.find((session) => session.ended_at === null) ?? null;
  const runningId = running?.id;

  useEffect(() => {
    let cancelled = false;
    Promise.all([getStudySessions(), getClasses()])
      .then(([sessionsRes, classesRes]) => {
        if (cancelled) return;
        setSessions(sessionsRes.data);
        setClasses(classesRes.data);
      })
      .catch(() => { if (!cancelled) setError('Could not load your study time. Try again.'); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    if (runningId === undefined) return;
    setNow(Date.now());
    const tick = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(tick);
  }, [runningId]);

  const className = (id: number | null) => classes.find((cls) => cls.id === id)?.name ?? null;

  const totals = useMemo(() => {
    const today = new Date(now);
    return {
      today: studiedBetween(sessions, startOfDay(today), startOfDay(today, 1), now),
      week: studiedBetween(sessions, startOfWeek(today), startOfDay(today, 1), now),
    };
  }, [sessions, now]);

  const recent = sessions.filter((session) => session.ended_at !== null).slice(0, RECENT_LIMIT);

  async function start() {
    setBusy(true);
    setError(null);
    try {
      const { data } = await startStudySession(classId ? Number(classId) : undefined);
      setNow(Date.now());
      setSessions((current) => [data, ...current]);
    } catch (err) {
      if (axios.isAxiosError(err) && err.response?.status === 409) {
        // another tab started one: show that session instead of a second clock
        setError('A session is already running in another tab.');
        getStudySessions().then((res) => setSessions(res.data)).catch(() => {});
      } else {
        setError('Could not start the timer. Try again.');
      }
    } finally {
      setBusy(false);
    }
  }

  async function stop() {
    if (!running) return;
    setBusy(true);
    setError(null);
    try {
      const { data } = await stopStudySession(running.id);
      setNow(Date.now());
      setSessions((current) => current.map((session) => (session.id === data.id ? data : session)));
    } catch {
      setError('Could not stop the timer. Try again.');
    } finally {
      setBusy(false);
    }
  }

  async function remove(session: StudySession) {
    setError(null);
    try {
      await deleteStudySession(session.id);
      setSessions((current) => current.filter((item) => item.id !== session.id));
    } catch {
      setError('Could not delete that session. Try again.');
    }
  }

  const shownClassId = running ? String(running.class_id ?? '') : classId;

  return (
    <AppShell>
      <div className="folders-panel timer-page">
        <header className="timer-header">
          <BackButton />
          <h1>Study timer</h1>
        </header>

        {error && <p className="timer-error" role="alert">{error}</p>}

        <section className="timer-card" aria-label="Timer">
          {/* role="timer" is not announced every second, which is what a screen reader user needs here */}
          <div className="timer-clock" role="timer" aria-label={running ? 'Time studied this session' : 'No session running'}>
            {formatClock(running ? sessionMs(running, now) : 0)}
          </div>

          <label className="timer-class">
            <span>Class (optional)</span>
            <select value={shownClassId} onChange={(event) => setClassId(event.target.value)} disabled={Boolean(running) || loading}>
              <option value="">No class</option>
              {classes.map((cls) => <option key={cls.id} value={cls.id}>{cls.name}</option>)}
            </select>
          </label>

          {running ? (
            <button type="button" className="btn-primary timer-action" onClick={stop} disabled={busy}>
              <Square size={18} aria-hidden="true" /> Stop
            </button>
          ) : (
            <button type="button" className="btn-primary timer-action" onClick={start} disabled={busy || loading}>
              <Play size={18} aria-hidden="true" /> Start
            </button>
          )}
        </section>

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
    </AppShell>
  );
}
