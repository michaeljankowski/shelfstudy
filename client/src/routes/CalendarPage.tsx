import { useEffect, useMemo, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { ArrowLeft, ChevronLeft, ChevronRight } from 'lucide-react';
import AppShell from './AppShell';
import { getAssignments, getClasses } from '../api';
import { Assignment, Class } from '../types';
import { todayIso } from '../utils/assignments';
import { CalendarItem, dayLabel, itemsByDate, monthGrid, monthLabel, shiftMonth } from '../utils/calendar';
import './CalendarPage.css';

const WEEKDAYS = [
  { short: 'Sun', full: 'Sunday' }, { short: 'Mon', full: 'Monday' }, { short: 'Tue', full: 'Tuesday' },
  { short: 'Wed', full: 'Wednesday' }, { short: 'Thu', full: 'Thursday' }, { short: 'Fri', full: 'Friday' },
  { short: 'Sat', full: 'Saturday' },
];
const PILLS_PER_DAY = 2;

function itemText(item: CalendarItem) {
  return item.kind === 'exam' ? `Exam · ${item.className}` : item.title;
}

export default function CalendarPage() {
  const today = todayIso();
  const navigate = useNavigate();
  // key is 'default' only on the first page of a session, so there is nothing in the app to go back to
  const cameFromApp = useLocation().key !== 'default';
  const [view, setView] = useState({ year: Number(today.slice(0, 4)), monthIndex: Number(today.slice(5, 7)) - 1 });
  const [selected, setSelected] = useState(today);
  const [assignments, setAssignments] = useState<Assignment[]>([]);
  const [classes, setClasses] = useState<Class[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    Promise.all([getAssignments(), getClasses()])
      .then(([assignmentsRes, classesRes]) => {
        if (cancelled) return;
        setAssignments(assignmentsRes.data);
        setClasses(classesRes.data);
      })
      .catch(() => { if (!cancelled) setError('Could not load your calendar. Try again.'); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, []);

  const weeks = useMemo(() => monthGrid(view.year, view.monthIndex), [view]);
  const items = useMemo(() => itemsByDate(assignments, classes, today), [assignments, classes, today]);
  const selectedItems = items.get(selected) ?? [];

  const goToMonth = (year: number, monthIndex: number) => {
    setView({ year, monthIndex });
    // keep the detail panel on a day that is on screen: today if it is in this month, else the 1st
    const todayInView = Number(today.slice(0, 4)) === year && Number(today.slice(5, 7)) - 1 === monthIndex;
    setSelected(todayInView ? today : `${year}-${String(monthIndex + 1).padStart(2, '0')}-01`);
  };
  const step = (delta: number) => {
    const next = shiftMonth(view.year, view.monthIndex, delta);
    goToMonth(next.year, next.monthIndex);
  };

  return (
    <AppShell>
      <div className="folders-panel calendar-page">
        <header className="calendar-header">
          <div className="calendar-title-group">
            <button type="button" className="btn-secondary calendar-back" onClick={() => (cameFromApp ? navigate(-1) : navigate('/folders'))}>
              <ArrowLeft size={18} aria-hidden="true" />
              {cameFromApp ? 'Back' : 'My Folders'}
            </button>
            <h1 aria-live="polite">{monthLabel(view.year, view.monthIndex)}</h1>
          </div>
          <div className="calendar-nav">
            <button type="button" className="btn-secondary" onClick={() => goToMonth(Number(today.slice(0, 4)), Number(today.slice(5, 7)) - 1)}>Today</button>
            <button type="button" className="calendar-nav-arrow" aria-label="Previous month" onClick={() => step(-1)}><ChevronLeft size={20} /></button>
            <button type="button" className="calendar-nav-arrow" aria-label="Next month" onClick={() => step(1)}><ChevronRight size={20} /></button>
          </div>
        </header>

        {error && <p className="calendar-error" role="alert">{error}</p>}

        <table className="calendar-grid" aria-label={monthLabel(view.year, view.monthIndex)}>
          <thead>
            <tr>{WEEKDAYS.map((weekday) => <th key={weekday.short} scope="col"><abbr title={weekday.full}>{weekday.short}</abbr></th>)}</tr>
          </thead>
          <tbody>
            {weeks.map((week) => (
              <tr key={week[0].iso}>
                {week.map((day) => {
                  const dayItems = items.get(day.iso) ?? [];
                  const hidden = dayItems.length - PILLS_PER_DAY;
                  return (
                    <td key={day.iso} data-date={day.iso} data-in-month={day.inMonth} className={day.inMonth ? '' : 'outside'}>
                      <button
                        type="button"
                        className="calendar-day"
                        aria-pressed={selected === day.iso}
                        aria-current={day.iso === today ? 'date' : undefined}
                        aria-label={`${dayLabel(day.iso)}${dayItems.length ? `, ${dayItems.length} ${dayItems.length === 1 ? 'item' : 'items'}` : ''}`}
                        onClick={() => setSelected(day.iso)}
                      >
                        <span className="calendar-day-number">{day.day}</span>
                        {dayItems.slice(0, PILLS_PER_DAY).map((item) => (
                          <span key={item.key} className={`calendar-pill ${item.kind}${item.kind === 'assignment' && item.done ? ' done' : ''}`}>{itemText(item)}</span>
                        ))}
                        {hidden > 0 && <span className="calendar-more">+{hidden} more</span>}
                      </button>
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>

        <section className="calendar-detail" aria-labelledby="calendar-detail-title">
          <h2 id="calendar-detail-title">{dayLabel(selected)}</h2>
          {loading ? (
            <p className="calendar-empty">Loading…</p>
          ) : selectedItems.length === 0 ? (
            <p className="calendar-empty">Nothing due on this day.</p>
          ) : (
            <ul className="calendar-detail-list">
              {selectedItems.map((item) => (
                <li key={item.key} className={item.kind === 'assignment' && item.done ? 'done' : ''}>
                  <span className={`calendar-kind ${item.kind}`}>{item.kind === 'exam' ? 'Exam' : 'Assignment'}</span>
                  <span className="calendar-detail-title">{item.kind === 'exam' ? item.className : item.title}</span>
                  {item.kind === 'assignment' && (
                    <span className="calendar-detail-class">
                      {item.folderId === null ? item.className : <Link to={`/folders/${item.folderId}/classes/${item.classId}`}>{item.className}</Link>}
                    </span>
                  )}
                  {item.kind === 'exam' && item.folderId !== null && (
                    <Link className="calendar-detail-class" to={`/folders/${item.folderId}/classes/${item.classId}`}>Open class</Link>
                  )}
                  {item.kind === 'assignment' && (item.done || item.overdue) && (
                    <span className={`calendar-status${item.overdue ? ' overdue' : ''}`}>{item.done ? 'Done' : 'Overdue'}</span>
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </AppShell>
  );
}
