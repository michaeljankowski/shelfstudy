import { Assignment, Class, Folder } from '../types';

export type AssignmentGrouping = 'due' | 'class' | 'folder';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

// Local calendar day as YYYY-MM-DD. toISOString() would give the UTC day and flip to tomorrow every evening.
export function todayIso(now = new Date()): string {
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${now.getFullYear()}-${month}-${day}`;
}

function dayNumber(iso: string): number {
  const [year, month, day] = iso.split('-').map(Number);
  return Date.UTC(year, month - 1, day) / 86_400_000;
}

export function formatDue(iso: string, today = todayIso()): string {
  const difference = dayNumber(iso) - dayNumber(today);
  if (difference === 0) return 'Today';
  if (difference === 1) return 'Tomorrow';
  if (difference === -1) return 'Yesterday';
  const [year, month, day] = iso.split('-').map(Number);
  const sameYear = year === Number(today.slice(0, 4));
  return `${MONTHS[month - 1]} ${day}${sameYear ? '' : `, ${year}`}`;
}

export function isOverdue(assignment: Pick<Assignment, 'due_date' | 'done'>, today = todayIso()): boolean {
  return !assignment.done && assignment.due_date < today;
}

// Open work first, soonest due date first.
export function orderAssignments(assignments: Assignment[]): Assignment[] {
  return [...assignments].sort((a, b) => (
    Number(a.done) - Number(b.done) || a.due_date.localeCompare(b.due_date) || a.id - b.id
  ));
}

export interface AssignmentGroup {
  key: string;
  label: string | null;   // null: one plain list with no heading
  items: Assignment[];
}

export function groupAssignments(
  assignments: Assignment[],
  grouping: AssignmentGrouping,
  classes: Class[],
  folders: Folder[],
): AssignmentGroup[] {
  if (grouping === 'due') return [{ key: 'all', label: null, items: orderAssignments(assignments) }];

  const classById = new Map(classes.map((cls) => [cls.id, cls]));
  const folderById = new Map(folders.map((folder) => [folder.id, folder]));
  const groups = new Map<string, AssignmentGroup>();

  for (const assignment of assignments) {
    const cls = classById.get(assignment.class_id);
    const folderId = cls?.folder_id ?? null;
    const [key, label] = grouping === 'class'
      ? [`class-${assignment.class_id}`, cls?.name ?? 'Unknown class']
      : [`folder-${folderId ?? 'none'}`, folderId === null ? 'No folder' : folderById.get(folderId)?.name ?? 'Unknown folder'];
    const group = groups.get(key) ?? { key, label, items: [] };
    group.items.push(assignment);
    groups.set(key, group);
  }

  return [...groups.values()]
    .map((group) => ({ ...group, items: orderAssignments(group.items) }))
    // "No folder" goes last so it never pushes real folders down
    .sort((a, b) => Number(a.key === 'folder-none') - Number(b.key === 'folder-none') || (a.label ?? '').localeCompare(b.label ?? ''));
}
