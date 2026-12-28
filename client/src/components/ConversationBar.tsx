import { useEffect, useId, useRef, useState } from 'react';
import { Archive, ChevronDown, MessageSquare, Plus } from 'lucide-react';
import { ChatSession } from '../types';
import './ConversationBar.css';

interface Props {
  sessions: ChatSession[];
  activeId?: string;
  activeIsEmpty: boolean;
  // A Study Guide chat takes over the pane; general chats are reachable again once it is paused or ended.
  locked: boolean;
  onSelect: (id: string) => void;
  onNew: () => void;
  onArchive: (id: string) => void;
}

function conversationLabel(session: ChatSession, isEmptyActive: boolean): string {
  if (session.title) return session.title;
  if (isEmptyActive) return 'New chat';
  return `Chat from ${new Date(session.created_at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}`;
}

function relativeTime(iso: string): string {
  const minutes = Math.round((Date.now() - Date.parse(iso)) / 60_000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.round(hours / 24);
  if (days < 30) return `${days}d ago`;
  return new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

export default function ConversationBar({ sessions, activeId, activeIsEmpty, locked, onSelect, onNew, onArchive }: Props) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const menuId = useId();
  const active = sessions.find((session) => session.id === activeId);

  useEffect(() => {
    if (!open) return;
    const close = (event: Event) => {
      if (event instanceof KeyboardEvent && event.key !== 'Escape') return;
      if (event instanceof MouseEvent && rootRef.current?.contains(event.target as Node)) return;
      setOpen(false);
    };
    window.addEventListener('keydown', close);
    window.addEventListener('mousedown', close);
    return () => {
      window.removeEventListener('keydown', close);
      window.removeEventListener('mousedown', close);
    };
  }, [open]);

  return (
    <div className="conversation-bar" ref={rootRef}>
      <button
        type="button"
        className="conversation-current"
        aria-haspopup="true"
        aria-expanded={open}
        aria-controls={menuId}
        disabled={locked}
        title={locked ? 'Pause or end the study plan to switch chats' : undefined}
        onClick={() => setOpen((value) => !value)}
      >
        <MessageSquare size={18} aria-hidden="true" />
        <span className="conversation-current-title">{locked ? 'Study plan chat' : active ? conversationLabel(active, activeIsEmpty) : 'Conversations'}</span>
        {!locked && <ChevronDown size={18} aria-hidden="true" />}
      </button>
      {locked && <span className="conversation-hint">Pause or end the study plan to switch chats.</span>}
      <button type="button" className="conversation-new" aria-label="New chat" onClick={onNew} disabled={locked || activeIsEmpty}>
        <Plus size={18} aria-hidden="true" />
        <span>New chat</span>
      </button>

      {open && !locked && (
        <div id={menuId} className="conversation-menu" aria-label="Conversations in this class">
          {sessions.length === 0 && <p className="conversation-empty">No conversations yet.</p>}
          <ul>
            {sessions.map((session) => {
              const current = session.id === activeId;
              const label = conversationLabel(session, current && activeIsEmpty);
              return (
                <li key={session.id} className={current ? 'current' : undefined}>
                  <button
                    type="button"
                    className="conversation-row"
                    aria-current={current ? 'true' : undefined}
                    onClick={() => { setOpen(false); if (!current) onSelect(session.id); }}
                  >
                    <span className="conversation-row-title">{label}</span>
                    <span className="conversation-row-time">{relativeTime(session.updated_at)}</span>
                  </button>
                  <button
                    type="button"
                    className="conversation-archive"
                    aria-label={`Archive ${label}`}
                    title="Archive this chat"
                    onClick={() => { setOpen(false); onArchive(session.id); }}
                  >
                    <Archive size={16} aria-hidden="true" />
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </div>
  );
}
