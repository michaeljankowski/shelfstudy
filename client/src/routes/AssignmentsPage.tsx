import { useEffect, useState } from 'react';
import AppShell from './AppShell';
import AssignmentList from '../components/AssignmentList';
import { getClasses, getFolders } from '../api';
import { Class, Folder } from '../types';

export default function AssignmentsPage() {
  const [classes, setClasses] = useState<Class[]>([]);
  const [folders, setFolders] = useState<Folder[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    Promise.all([getClasses(), getFolders()])
      .then(([classesRes, foldersRes]) => {
        if (cancelled) return;
        setClasses(classesRes.data);
        setFolders(foldersRes.data);
      })
      .catch(() => { if (!cancelled) setError('Could not load your classes.'); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, []);

  return (
    <AppShell>
      <div className="folders-panel">
        {error && <div className="error">{error}</div>}
        {loading ? <div className="loading">Loading…</div> : !error && <AssignmentList classes={classes} folders={folders} groupBy={['due', 'folder']} />}
      </div>
    </AppShell>
  );
}
