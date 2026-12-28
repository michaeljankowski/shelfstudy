import { Link } from 'react-router-dom';
import TimerControls from './TimerControls';
import { useStudyTimer } from '../timer/StudyTimerProvider';

// The timer inside a class: start, pause, resume and stop without leaving the page.
// A session started here is linked to this class.
export default function StudyTimerPopover({ classId }: { classId: number }) {
  const { running, classes } = useStudyTimer();
  const nameOf = (id: number | null) => classes.find((cls) => cls.id === id)?.name ?? null;

  const caption = running
    ? `Studying ${nameOf(running.class_id) ?? 'with no class'}`
    : nameOf(classId) && `For ${nameOf(classId)}`;

  return (
    <div className="timer-popover" role="group" aria-label="Study timer">
      {caption && <p className="timer-popover-caption">{caption}</p>}
      <TimerControls startClassId={classId} compact />
      <Link to="/productivity/timer" className="timer-popover-link">Open timer page</Link>
    </div>
  );
}
