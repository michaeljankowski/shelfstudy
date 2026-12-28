import { createContext, ReactNode, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import axios from 'axios';
import { deleteStudySession, getClasses, getStudySessions, pauseStudySession, resumeStudySession, startStudySession, stopStudySession } from '../api';
import { Class, StudySession } from '../types';

interface StudyTimer {
  sessions: StudySession[];
  classes: Class[];
  running: StudySession | null;
  paused: boolean;
  now: number;
  loading: boolean;
  busy: boolean;
  error: string | null;
  start: (classId?: number) => Promise<void>;
  pause: () => Promise<void>;
  resume: () => Promise<void>;
  stop: () => Promise<void>;
  remove: (session: StudySession) => Promise<void>;
}

const StudyTimerContext = createContext<StudyTimer | null>(null);

// The server owns the session. This holds the one copy the whole app reads, so the popup in a class
// and the timer page cannot show two different clocks.
export function StudyTimerProvider({ children }: { children: ReactNode }) {
  const [sessions, setSessions] = useState<StudySession[]>([]);
  const [classes, setClasses] = useState<Class[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());

  const running = sessions.find((session) => session.ended_at === null) ?? null;
  const paused = Boolean(running?.paused_at);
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

  // a paused clock is not moving, so only a running one needs a tick
  useEffect(() => {
    if (runningId === undefined || paused) return;
    setNow(Date.now());
    const tick = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(tick);
  }, [runningId, paused]);

  const apply = useCallback((session: StudySession) => {
    setSessions((current) => (
      current.some((item) => item.id === session.id)
        ? current.map((item) => (item.id === session.id ? session : item))
        : [session, ...current]
    ));
  }, []);

  const act = useCallback(async (action: () => Promise<{ data: StudySession }>, failure: string) => {
    setBusy(true);
    setError(null);
    try {
      const { data } = await action();
      setNow(Date.now());
      apply(data);
    } catch (err) {
      if (axios.isAxiosError(err) && err.response?.status === 409) {
        // another tab started one: show that session instead of a second clock
        setError('A session is already running in another tab.');
        getStudySessions().then((res) => setSessions(res.data)).catch(() => {});
      } else {
        setError(failure);
      }
    } finally {
      setBusy(false);
    }
  }, [apply]);

  const start = useCallback((classId?: number) => act(() => startStudySession(classId), 'Could not start the timer. Try again.'), [act]);
  const pause = useCallback(async () => { if (runningId !== undefined) await act(() => pauseStudySession(runningId), 'Could not pause the timer. Try again.'); }, [act, runningId]);
  const resume = useCallback(async () => { if (runningId !== undefined) await act(() => resumeStudySession(runningId), 'Could not resume the timer. Try again.'); }, [act, runningId]);
  const stop = useCallback(async () => { if (runningId !== undefined) await act(() => stopStudySession(runningId), 'Could not stop the timer. Try again.'); }, [act, runningId]);

  const remove = useCallback(async (session: StudySession) => {
    setError(null);
    try {
      await deleteStudySession(session.id);
      setSessions((current) => current.filter((item) => item.id !== session.id));
    } catch {
      setError('Could not delete that session. Try again.');
    }
  }, []);

  const value = useMemo(
    () => ({ sessions, classes, running, paused, now, loading, busy, error, start, pause, resume, stop, remove }),
    [sessions, classes, running, paused, now, loading, busy, error, start, pause, resume, stop, remove],
  );

  return <StudyTimerContext.Provider value={value}>{children}</StudyTimerContext.Provider>;
}

// eslint-disable-next-line react-refresh/only-export-components
export function useStudyTimer(): StudyTimer {
  const value = useContext(StudyTimerContext);
  if (!value) throw new Error('useStudyTimer must be used inside StudyTimerProvider');
  return value;
}
