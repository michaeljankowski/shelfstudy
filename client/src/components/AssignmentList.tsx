import { FormEvent, useEffect, useId, useMemo, useState } from 'react';
import { Trash2 } from 'lucide-react';
import { createAssignment, deleteAssignment, getAssignments, updateAssignment } from '../api';
import { Assignment, Class, Folder } from '../types';
import { AssignmentGrouping, formatDue, groupAssignments, isOverdue, todayIso } from '../utils/assignments';
import './AssignmentList.css';

interface Props {
  classes: Class[];                    // the classes in scope: picker options and row labels
  folders?: Folder[];                  // only needed to group by folder
  groupBy: AssignmentGrouping[];       // the sort choices to offer; the first is the default
  classId?: number;                    // one class only: skips the picker and asks the server for just that class
  heading?: string;
  onClose?: () => void;
}

const GROUPING_LABEL: Record<AssignmentGrouping, string> = { due: 'Due date', class: 'Class', folder: 'Folder' };

export default function AssignmentList({ classes, folders = [], groupBy, classId, heading = 'Assignments', onClose }: Props) {
  const headingId = useId();
  const [items, setItems] = useState<Assignment[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [grouping, setGrouping] = useState<AssignmentGrouping>(groupBy[0]);
  const [hideDone, setHideDone] = useState(false);
  const [title, setTitle] = useState('');
  const [dueDate, setDueDate] = useState('');
  const [classChoice, setClassChoice] = useState<number | undefined>();
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    getAssignments(classId)
      .then((res) => { if (!cancelled) setItems(res.data); })
      .catch(() => { if (!cancelled) setError('Could not load assignments. Try again.'); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [classId]);

  const classById = useMemo(() => new Map(classes.map((cls) => [cls.id, cls])), [classes]);
  // a class list scopes the page; with a single classId the server already did
  const inScope = useMemo(
    () => (classId === undefined ? items.filter((item) => classById.has(item.class_id)) : items),
    [items, classId, classById],
  );
  const shown = useMemo(() => (hideDone ? inScope.filter((item) => !item.done) : inScope), [hideDone, inScope]);
  const groups = useMemo(() => groupAssignments(shown, grouping, classes, folders), [shown, grouping, classes, folders]);

  const targetClassId = classId ?? classChoice ?? classes[0]?.id;
  const canAdd = targetClassId !== undefined;
  const showClassPicker = classId === undefined && classes.length > 1;
  const showClassName = classId === undefined && grouping !== 'class';
  const openCount = inScope.filter((item) => !item.done).length;
  const today = todayIso();

  const handleAdd = async (event: FormEvent) => {
    event.preventDefault();
    const name = title.trim();
    if (!name || !dueDate || targetClassId === undefined) return;
    setSaving(true);
    setError(null);
    try {
      const { data } = await createAssignment(targetClassId, name, dueDate);
      setItems((prev) => [...prev, data]);
      setTitle('');
    } catch {
      setError('Could not add the assignment. Try again.');
    } finally {
      setSaving(false);
    }
  };

  const toggle = async (assignment: Assignment) => {
    const setDone = (done: boolean) => setItems((prev) => prev.map((item) => (item.id === assignment.id ? { ...item, done } : item)));
    setDone(!assignment.done);
    try {
      await updateAssignment(assignment.id, { done: !assignment.done });
    } catch {
      setDone(assignment.done);
      setError('Could not update that assignment. Try again.');
    }
  };

  const remove = async (assignment: Assignment) => {
    try {
      await deleteAssignment(assignment.id);
      setItems((prev) => prev.filter((item) => item.id !== assignment.id));
    } catch {
      setError('Could not delete that assignment. Try again.');
    }
  };

  return (
    <section className="assignments" aria-labelledby={headingId}>
      <header className="assignments-header">
        <div>
          <h2 id={headingId}>{heading}</h2>
          <p className="assignments-count">{openCount} open</p>
        </div>
        <div className="assignments-controls">
          {groupBy.length > 1 && (
            <label className="assignments-control">
              Sort by
              <select value={grouping} onChange={(event) => setGrouping(event.target.value as AssignmentGrouping)}>
                {groupBy.map((option) => <option key={option} value={option}>{GROUPING_LABEL[option]}</option>)}
              </select>
            </label>
          )}
          <label className="assignments-control">
            <input type="checkbox" checked={hideDone} onChange={(event) => setHideDone(event.target.checked)} />
            Hide completed
          </label>
          {onClose && <button type="button" className="btn-secondary" onClick={onClose}>Back to chat</button>}
        </div>
      </header>

      {canAdd ? (
        <form className="assignments-form" onSubmit={handleAdd}>
          <input
            type="text"
            className="assignments-title-input"
            aria-label="Assignment name"
            placeholder="Assignment name"
            maxLength={200}
            value={title}
            onChange={(event) => setTitle(event.target.value)}
          />
          <input type="date" aria-label="Due date" required value={dueDate} onChange={(event) => setDueDate(event.target.value)} />
          {showClassPicker && (
            <select aria-label="Class" value={targetClassId} onChange={(event) => setClassChoice(Number(event.target.value))}>
              {classes.map((cls) => <option key={cls.id} value={cls.id}>{cls.name}</option>)}
            </select>
          )}
          <button type="submit" className="btn-primary" disabled={!title.trim() || !dueDate || saving}>
            {saving ? 'Adding…' : 'Add'}
          </button>
        </form>
      ) : (
        <p className="assignments-empty">Add a class to start tracking assignments.</p>
      )}

      {error && <p className="assignments-error" role="alert">{error}</p>}

      {loading ? (
        <p className="assignments-empty">Loading assignments…</p>
      ) : shown.length === 0 ? (
        canAdd && <p className="assignments-empty">{inScope.length === 0 ? 'No assignments yet.' : 'Everything is done.'}</p>
      ) : (
        groups.map((group) => (
          <div key={group.key} className="assignments-group">
            {group.label && <h3 className="assignments-group-title">{group.label}</h3>}
            <ul className="assignments-list">
              {group.items.map((assignment) => {
                const overdue = isOverdue(assignment, today);
                return (
                  <li key={assignment.id} className={`assignment-row${assignment.done ? ' done' : ''}`}>
                    <label className="assignment-check">
                      <input type="checkbox" checked={assignment.done} onChange={() => toggle(assignment)} />
                      <span className="assignment-title">{assignment.title}</span>
                    </label>
                    <span className="assignment-meta">
                      {showClassName && <span className="assignment-class">{classById.get(assignment.class_id)?.name}</span>}
                      <span className={`assignment-due${overdue ? ' overdue' : ''}`}>
                        {overdue ? 'Overdue · ' : ''}{formatDue(assignment.due_date, today)}
                      </span>
                    </span>
                    <button type="button" className="assignment-delete" aria-label={`Delete ${assignment.title}`} onClick={() => remove(assignment)}>
                      <Trash2 size={16} />
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>
        ))
      )}
    </section>
  );
}
