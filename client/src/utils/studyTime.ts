import { StudySession } from '../types';

// Same limit as the server and migration 0008: a timer left running counts as at most this long.
export const MAX_SESSION_MS = 12 * 60 * 60 * 1000;

const pad = (value: number) => String(value).padStart(2, '0');

type Timed = Pick<StudySession, 'started_at' | 'ended_at' | 'paused_at' | 'paused_ms'>;

// Where the clock face stops counting: the end, else the moment the pause began, else now.
const wallEnd = (session: Timed, now: number) => Date.parse(session.ended_at ?? session.paused_at ?? '') || now;

// Time actually studied: the stretch from start to wallEnd, minus earlier pauses.
export function sessionMs(session: Timed, now = Date.now()): number {
  const studied = wallEnd(session, now) - Date.parse(session.started_at) - session.paused_ms;
  return Math.min(Math.max(studied, 0), MAX_SESSION_MS);
}

// 05:09, or 1:05:09 once past an hour
export function formatClock(ms: number): string {
  const total = Math.floor(ms / 1000);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  return hours > 0 ? `${hours}:${pad(minutes)}:${pad(seconds)}` : `${pad(minutes)}:${pad(seconds)}`;
}

// 12m, or 1h 05m
export function formatTotal(ms: number): string {
  const minutes = Math.floor(ms / 60_000);
  return minutes < 60 ? `${minutes}m` : `${Math.floor(minutes / 60)}h ${pad(minutes % 60)}m`;
}

// Local midnight, built with the Date constructor so a daylight-saving day is 23 or 25 hours long, not a fixed 24.
export const startOfDay = (now: Date, dayOffset = 0): number => new Date(now.getFullYear(), now.getMonth(), now.getDate() + dayOffset).getTime();
// Sunday-first, to match the calendar grid
export const startOfWeek = (now: Date): number => startOfDay(now, -now.getDay());

// Time studied inside [from, to). A session that crosses midnight is split between the two days
// instead of landing wholly on the day it started. Only the total pause time is stored, not where each
// pause fell, so a session with pauses is split in proportion to the clock time on each side.
export function studiedBetween(sessions: StudySession[], from: number, to: number, now = Date.now()): number {
  return sessions.reduce((sum, session) => {
    const started = Date.parse(session.started_at);
    const ended = wallEnd(session, now);
    const span = ended - started;
    if (span <= 0) return sum;
    const inside = Math.max(0, Math.min(ended, to) - Math.max(started, from));
    return sum + sessionMs(session, now) * (inside / span);
  }, 0);
}
