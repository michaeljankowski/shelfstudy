import { ReactNode } from 'react';
import { Link, NavLink } from 'react-router-dom';
import {
  CalendarDays,
  Calendar,
  ClipboardList,
  Clock,
  Folder,
  ListTodo,
  NotebookPen,
  Timer,
  Trash2,
  LogOut,
} from 'lucide-react';
import './AppShell.css';
import { useAuth } from '../auth/AuthProvider';
import GlobalSearch from '../components/GlobalSearch';

interface Props {
  children: ReactNode;
}

export default function AppShell({ children }: Props) {
  const { signOut } = useAuth();

  return (
    <div className="app-shell">
      <header className="app-shell-header">
        <Link to="/folders" className="app-shell-wordmark">
          ShelfStudy
        </Link>
        <div className="app-shell-search" role="search">
          <GlobalSearch />
        </div>
        <div className="app-shell-header-actions">
          <NavLink to="/productivity/calendar" className="app-shell-icon-btn" aria-label="Calendar" title="Calendar">
            <Calendar size={20} />
          </NavLink>
          <NavLink to="/productivity/todo" className="app-shell-icon-btn" aria-label="To-do list" title="To-do list — coming soon">
            <NotebookPen size={20} />
          </NavLink>
          <button type="button" className="app-shell-icon-btn" aria-label="Sign out" title="Sign out" onClick={signOut}><LogOut size={20} /></button>
        </div>
      </header>
      <div className="app-shell-body">
        <nav className="app-shell-nav" aria-label="Primary">
          <NavLink
            to="/folders"
            className={({ isActive }) => `app-shell-nav-item${isActive ? ' active' : ''}`}
          >
            <Folder size={18} />
            My Folders
          </NavLink>
          <NavLink to="/recent" className={({ isActive }) => `app-shell-nav-item${isActive ? ' active' : ''}`}>
            <Clock size={18} />
            Recent
          </NavLink>
          <NavLink to="/trash" className={({ isActive }) => `app-shell-nav-item${isActive ? ' active' : ''}`}>
            <Trash2 size={18} />
            Trash
          </NavLink>
          <div className="app-shell-nav-section" aria-label="Productivity">
            <p>Productivity</p>
            <NavLink to="/productivity/todo" className={({ isActive }) => `app-shell-nav-item${isActive ? ' active' : ''}`}>
              <ListTodo size={18} />
              To-do list
            </NavLink>
            <NavLink to="/productivity/assignments" className={({ isActive }) => `app-shell-nav-item${isActive ? ' active' : ''}`}>
              <ClipboardList size={18} />
              Assignments
            </NavLink>
            <NavLink to="/productivity/timer" className={({ isActive }) => `app-shell-nav-item${isActive ? ' active' : ''}`}>
              <Timer size={18} />
              Study timer
            </NavLink>
            <NavLink to="/productivity/calendar" className={({ isActive }) => `app-shell-nav-item${isActive ? ' active' : ''}`}>
              <CalendarDays size={18} />
              Calendar
            </NavLink>
          </div>
        </nav>
        <main className="app-shell-content">{children}</main>
      </div>
    </div>
  );
}
