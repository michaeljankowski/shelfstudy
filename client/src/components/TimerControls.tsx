import { ReactNode } from 'react';
import { Pause, Play, Square } from 'lucide-react';
import { useStudyTimer } from '../timer/StudyTimerProvider';
import { formatClock, sessionMs } from '../utils/studyTime';
import './TimerControls.css';

// The clock and its buttons, shared by the timer page and the popup in a class.
// startClassId is the class a new session is linked to; children (the page's class picker) sit between clock and buttons.
export default function TimerControls({ startClassId, compact = false, children }: { startClassId?: number; compact?: boolean; children?: ReactNode }) {
  const { running, paused, now, busy, loading, error, start, pause, resume, stop } = useStudyTimer();
  const label = !running ? 'No session running' : paused ? 'Session paused' : 'Time studied this session';

  return (
    <div className={`timer-controls${compact ? ' compact' : ''}`}>
      {/* role="timer" is not announced every second, which is what a screen reader user needs here */}
      <div className={`timer-clock${paused ? ' paused' : ''}`} role="timer" aria-label={label}>
        {formatClock(running ? sessionMs(running, now) : 0)}
      </div>
      {paused && <p className="timer-state">Paused</p>}

      {children}

      <div className="timer-buttons">
        {!running ? (
          <button type="button" className="btn-primary timer-action" onClick={() => start(startClassId)} disabled={busy || loading}>
            <Play size={18} aria-hidden="true" /> Start
          </button>
        ) : (
          <>
            {paused ? (
              <button type="button" className="btn-primary timer-action" onClick={resume} disabled={busy}>
                <Play size={18} aria-hidden="true" /> Resume
              </button>
            ) : (
              <button type="button" className="btn-primary timer-action" onClick={pause} disabled={busy}>
                <Pause size={18} aria-hidden="true" /> Pause
              </button>
            )}
            <button type="button" className="btn-secondary timer-action" onClick={stop} disabled={busy}>
              <Square size={18} aria-hidden="true" /> Stop
            </button>
          </>
        )}
      </div>

      {error && <p className="timer-error" role="alert">{error}</p>}
    </div>
  );
}
