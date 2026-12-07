import { Assignment, Class } from '../types';
import { isOverdue, todayIso } from './assignments';

const DAY_MS = 86_400_000;

export interface CalendarDay {
  iso: string;       // YYYY-MM-DD
  day: number;
  inMonth: boolean;  // false for the neighbouring-month days that fill the first and last week
}

const pad = (value: number) => String(value).padStart(2, '0');
const isoOf = (date: Date) => `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`;

// Always six Sunday-first weeks, so the grid keeps one height from month to month.
// Dates are built in UTC on purpose: local time would shift a day across daylight-saving changes.
export function monthGrid(year: number, monthIndex: number): CalendarDay[][] {
  const firstWeekday = new Date(Date.UTC(year, monthIndex, 1)).getUTCDay();
  const start = Date.UTC(year, monthIndex, 1 - firstWeekday);
  return Array.from({ length: 6 }, (_, week) => Array.from({ length: 7 }, (_, weekday) => {
    const date = new Date(start + (week * 7 + weekday) * DAY_MS);
    return { iso: isoOf(date), day: date.getUTCDate(), inMonth: date.getUTCMonth() === monthIndex };
  }));
}

export function shiftMonth(year: number, monthIndex: number, delta: number): { year: number; monthIndex: number } {
  const date = new Date(Date.UTC(year, monthIndex + delta, 1));
  return { year: date.getUTCFullYear(), monthIndex: date.getUTCMonth() };
}

export function monthLabel(year: number, monthIndex: number): string {
  return new Date(Date.UTC(year, monthIndex, 1)).toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });
}

export function dayLabel(iso: string): string {
  return new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
}

export type CalendarItem =
  | { kind: 'exam'; key: string; classId: number; className: string; folderId: number | null }
  | { kind: 'assignment'; key: string; classId: number; className: string; folderId: number | null; title: string; done: boolean; overdue: boolean };

// Exam dates and assignment due dates, grouped by day. Exams first, then open work, then finished work.
export function itemsByDate(assignments: Assignment[], classes: Class[], today = todayIso()): Map<string, CalendarItem[]> {
  const byDate = new Map<string, CalendarItem[]>();
  const add = (iso: string, item: CalendarItem) => byDate.set(iso, [...(byDate.get(iso) ?? []), item]);
  const classById = new Map(classes.map((cls) => [cls.id, cls]));

  for (const cls of classes) {
    if (cls.exam_date) add(cls.exam_date, { kind: 'exam', key: `exam-${cls.id}`, classId: cls.id, className: cls.name, folderId: cls.folder_id });
  }
  for (const assignment of [...assignments].sort((a, b) => Number(a.done) - Number(b.done) || a.id - b.id)) {
    const cls = classById.get(assignment.class_id);
    if (!cls) continue;
    add(assignment.due_date, {
      kind: 'assignment',
      key: `assignment-${assignment.id}`,
      classId: cls.id,
      className: cls.name,
      folderId: cls.folder_id,
      title: assignment.title,
      done: assignment.done,
      overdue: isOverdue(assignment, today),
    });
  }
  return byDate;
}
