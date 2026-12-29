import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Folder as FolderIcon, GraduationCap, Search } from 'lucide-react';
import { getClasses, getFolders } from '../api';
import { Class, Folder } from '../types';
import { SearchHit, searchHits } from '../utils/searchHits';
import './GlobalSearch.css';

interface Props {
  // 'bar' is an always-visible field (app header). 'icon' is a button that opens the field (class workspace header).
  variant?: 'bar' | 'icon';
}

// Folders and classes are small lists, so they are fetched when the field is first used and filtered
// in the browser. Refetched when the field is used again after a short while, to pick up new ones.
const STALE_MS = 15_000;

export default function GlobalSearch({ variant = 'bar' }: Props) {
  const navigate = useNavigate();
  const listId = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const loadedAt = useRef(0);

  const [query, setQuery] = useState('');
  const [panelOpen, setPanelOpen] = useState(variant === 'bar');
  const [listOpen, setListOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [data, setData] = useState<{ folders: Folder[]; classes: Class[] } | null>(null);
  const [loadError, setLoadError] = useState(false);

  const hits = useMemo(() => (data ? searchHits(query, data.folders, data.classes) : []), [data, query]);
  const showList = listOpen && query.trim().length > 0;

  const load = () => {
    if (Date.now() - loadedAt.current < STALE_MS) return;
    loadedAt.current = Date.now();
    Promise.all([getFolders(), getClasses()])
      .then(([folders, classes]) => { setData({ folders: folders.data, classes: classes.data }); setLoadError(false); })
      .catch(() => { loadedAt.current = 0; setLoadError(true); });
  };

  const close = () => {
    setListOpen(false);
    setQuery('');
    if (variant === 'icon') setPanelOpen(false);
  };

  const choose = (hit: SearchHit) => {
    close();
    inputRef.current?.blur();
    navigate(hit.to);
  };

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setPanelOpen(true);
        setListOpen(true);
        load();
        requestAnimationFrame(() => inputRef.current?.focus());
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  useEffect(() => {
    if (!listOpen && !(variant === 'icon' && panelOpen)) return;
    const onPointerDown = (event: MouseEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) close();
    };
    window.addEventListener('mousedown', onPointerDown);
    return () => window.removeEventListener('mousedown', onPointerDown);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [listOpen, panelOpen, variant]);

  useEffect(() => {
    if (variant === 'icon' && panelOpen) inputRef.current?.focus();
  }, [variant, panelOpen]);

  const onKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      if (hits.length === 0) return;
      event.preventDefault();
      setListOpen(true);
      setActive((index) => (event.key === 'ArrowDown' ? index + 1 : index - 1 + hits.length) % hits.length);
    } else if (event.key === 'Enter') {
      const hit = hits[active];
      if (showList && hit) { event.preventDefault(); choose(hit); }
    } else if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      close();
    } else if (event.key === 'Tab') {
      setListOpen(false);
    }
  };

  const field = (
    <div className="global-search-field">
      <Search size={18} aria-hidden="true" />
      <input
        ref={inputRef}
        type="text"
        role="combobox"
        aria-label="Search folders and classes"
        aria-expanded={showList}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={showList && hits[active] ? `${listId}-${active}` : undefined}
        placeholder="Search folders and classes…"
        autoComplete="off"
        value={query}
        onFocus={() => { setListOpen(true); load(); }}
        onChange={(event) => { setQuery(event.target.value); setActive(0); setListOpen(true); }}
        onKeyDown={onKeyDown}
      />
      {variant === 'bar' && <kbd className="global-search-hint" aria-hidden="true">Ctrl K</kbd>}
    </div>
  );

  const results = showList && (
    <ul id={listId} role="listbox" aria-label="Search results" className="global-search-list">
      {hits.map((hit, index) => (
        <li
          key={`${hit.kind}-${hit.id}`}
          id={`${listId}-${index}`}
          role="option"
          aria-selected={index === active}
          className={index === active ? 'active' : undefined}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => choose(hit)}
          onMouseMove={() => setActive(index)}
        >
          {hit.kind === 'folder' ? <FolderIcon size={18} aria-hidden="true" /> : <GraduationCap size={18} aria-hidden="true" />}
          <span className="global-search-label">{hit.label}</span>
          <span className="global-search-meta">{hit.kind === 'folder' ? 'Folder' : hit.context ? `Class in ${hit.context}` : 'Class'}</span>
        </li>
      ))}
      {hits.length === 0 && (
        <li role="presentation" className="global-search-empty">
          {loadError ? 'Search is unavailable right now.' : data ? `No folders or classes match “${query.trim()}”.` : 'Searching…'}
        </li>
      )}
    </ul>
  );

  return (
    <div className={`global-search global-search-${variant}`} ref={rootRef}>
      {variant === 'icon' && (
        <button
          type="button"
          className="global-search-trigger"
          aria-label="Search folders and classes"
          aria-expanded={panelOpen}
          onClick={() => { setPanelOpen((open) => !open); load(); }}
        >
          <Search size={24} strokeWidth={2.1} aria-hidden="true" />
        </button>
      )}
      {panelOpen && (variant === 'bar' ? <>{field}{results}</> : <div className="global-search-panel">{field}{results}</div>)}
      <div className="sr-only" role="status" aria-live="polite">
        {showList && data ? `${hits.length} ${hits.length === 1 ? 'result' : 'results'}` : ''}
      </div>
    </div>
  );
}
