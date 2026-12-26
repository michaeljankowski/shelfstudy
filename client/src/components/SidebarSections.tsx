import { ReactNode, useEffect, useState } from 'react';
import {
  BellRing, BookOpenCheck, BrainCircuit, Calculator, CalendarDays, ChevronRight,
  CircleStop, ClipboardList, FileText, FileText as SummaryIcon, Highlighter,
  Image as ImageIcon, Layers3, ListTodo, ListTree, MessageCircle, Network, Plus, Timer,
} from 'lucide-react';
import { Note } from '../types';
import StudyTimerPopover from './StudyTimerPopover';
import { useStudyTimer } from '../timer/StudyTimerProvider';
import { formatClock, sessionMs } from '../utils/studyTime';
import './SidebarSections.css';

type Category = 'documents' | 'photos' | 'links' | 'notes';

interface Props {
  notes: Note[];
  onOpenSourceTree: (category?: Category) => void;
  onChat: () => void;
  onQuiz: () => void;
  onSummarize: () => void;
  onConnectConcepts: () => void;
  onExtractDefinitions: () => void;
  onExtractFormulas: () => void;
  onStudyPlan: () => void;
  studyPlanActive: boolean;
  pausedStudyPlan: boolean;
  onPauseStudyChat: () => void;
  onResumeStudyChat: () => void;
  onEndStudyChat: () => void;
  onFlashcards: () => void;
  onAssignments: () => void;
  onCalendar: () => void;
  classId: number;
  onComingSoon: (tool: string) => void;
}

const AI_TOOLS = [
  { label: 'Explain this', icon: MessageCircle },
  { label: 'Summarize', icon: SummaryIcon },
  { label: 'Study Guide', icon: BookOpenCheck },
  { label: 'Flash Cards', icon: Layers3 },
  { label: 'Quiz Me', icon: BrainCircuit },
  { label: 'Connect Concepts', icon: Network },
];
const NOTE_TOOLS = [
  { label: 'Save to Notes', icon: BellRing },
  { label: 'Highlight Important', icon: Highlighter },
  { label: 'Extract Definitions', icon: BookOpenCheck },
  { label: 'Extract Formulas', icon: Calculator },
  { label: 'Create Outline', icon: ListTree },
];
const PRODUCTIVITY = [
  { label: 'To-Do List', icon: ListTodo },
  { label: 'Assignments', icon: ClipboardList },
  { label: 'Study Timer', icon: Timer },
  { label: 'Calendar', icon: CalendarDays },
];
const AVAILABLE_AI_TOOLS = new Set(['Explain this', 'Summarize', 'Study Guide', 'Flash Cards', 'Quiz Me', 'Connect Concepts']);
const AVAILABLE_NOTE_TOOLS = new Set(['Extract Definitions', 'Extract Formulas']);
const AVAILABLE_PRODUCTIVITY = new Set(['Assignments', 'Study Timer', 'Calendar']);

export default function SidebarSections({
  notes, onOpenSourceTree, onChat, onQuiz, onSummarize, onConnectConcepts,
  onExtractDefinitions, onExtractFormulas, onStudyPlan, studyPlanActive,
  pausedStudyPlan, onPauseStudyChat, onResumeStudyChat, onEndStudyChat, onFlashcards, onAssignments, onCalendar, classId, onComingSoon,
}: Props) {
  const recent = notes.slice(0, 4);
  const [timerOpen, setTimerOpen] = useState(false);

  useEffect(() => {
    if (!timerOpen) return;
    const closeOnEscape = (event: KeyboardEvent) => { if (event.key === 'Escape') setTimerOpen(false); };
    document.addEventListener('keydown', closeOnEscape);
    return () => document.removeEventListener('keydown', closeOnEscape);
  }, [timerOpen]);

  const handleAiTool = (item: string) => {
    switch (item) {
      case 'Explain this': return onChat();
      case 'Summarize': return onSummarize();
      case 'Study Guide': return onStudyPlan();
      case 'Flash Cards': return onFlashcards();
      case 'Quiz Me': return onQuiz();
      case 'Connect Concepts': return onConnectConcepts();
      default: return onComingSoon(item);
    }
  };

  const handleNoteTool = (item: string) => {
    if (item === 'Extract Definitions') return onExtractDefinitions();
    if (item === 'Extract Formulas') return onExtractFormulas();
    return onComingSoon(item);
  };

  const handleProductivityTool = (item: string) => {
    if (item === 'Assignments') return onAssignments();
    if (item === 'Calendar') return onCalendar();
    if (item === 'Study Timer') return setTimerOpen((open) => !open);
    return onComingSoon(item);
  };

  return (
    <div className="sidebar-sections">
      <div className="sidebar-section">
        <div className="sidebar-section-header">
          <h4>Recent Sources</h4>
          <button type="button" className="sidebar-section-add" onClick={() => onOpenSourceTree('documents')} aria-label="Add source">
            <Plus size={16} />
          </button>
        </div>
        {recent.length === 0 ? <p className="sidebar-section-empty">No sources yet.</p> : (
          <ul className="sidebar-recent-list">
            {recent.map((note) => (
              <li key={note.id}>
                {note.file_type?.startsWith('image') ? <ImageIcon size={14} /> : <FileText size={14} />}
                <span>{note.filename ?? 'Untitled'}</span>
              </li>
            ))}
          </ul>
        )}
        <button type="button" className="sidebar-section-viewall" onClick={() => onOpenSourceTree()}>
          View all sources <ChevronRight size={14} />
        </button>
      </div>

      <ToolGroup title="AI Tools" items={AI_TOOLS} onAction={handleAiTool} availableItems={AVAILABLE_AI_TOOLS} />
      {studyPlanActive && (
        <section className="study-chat-sidebar-status" aria-label="Active study chat">
          <p>Study chat active</p>
          <button type="button" onClick={onPauseStudyChat}>Pause study chat</button>
          <button type="button" onClick={onEndStudyChat}><CircleStop size={16} /> End study chat</button>
        </section>
      )}
      {!studyPlanActive && pausedStudyPlan && (
        <section className="study-chat-sidebar-status" aria-label="Paused study chat">
          <p>Study chat paused</p>
          <button type="button" onClick={onResumeStudyChat}>Resume study chat</button>
        </section>
      )}
      <ToolGroup title="Note Tools" items={NOTE_TOOLS} onAction={handleNoteTool} availableItems={AVAILABLE_NOTE_TOOLS} />
      <ToolGroup
        title="Productivity"
        items={PRODUCTIVITY}
        onAction={handleProductivityTool}
        availableItems={AVAILABLE_PRODUCTIVITY}
        expandable={{ label: 'Study Timer', open: timerOpen, badge: <TimerBadge />, panel: <StudyTimerPopover classId={classId} /> }}
      />
    </div>
  );
}

// the running time, shown on the button so a timer is visible even with the popup closed
function TimerBadge() {
  const { running, now } = useStudyTimer();
  return running ? <span className="sidebar-timer-badge">{formatClock(sessionMs(running, now))}</span> : null;
}

function ToolGroup({ title, items, onAction, availableItems, expandable }: {
  title: string;
  items: { label: string; icon: typeof BrainCircuit }[];
  onAction: (item: string) => void;
  availableItems?: Set<string>;
  // one item can open a panel directly under itself
  expandable?: { label: string; open: boolean; badge: ReactNode; panel: ReactNode };
}) {
  return (
    <div className="sidebar-section">
      <div className="sidebar-section-header"><h4>{title}</h4></div>
      <ul className="sidebar-inert-list">
        {items.map(({ label, icon: Icon }) => (
          <li key={label}>
            <button
              type="button"
              onClick={() => onAction(label)}
              title={availableItems?.has(label) ? undefined : `${label} is coming soon`}
              aria-expanded={expandable?.label === label ? expandable.open : undefined}
            >
              <Icon size={16} /><span>{label}</span>
              {expandable?.label === label && expandable.badge}
            </button>
            {expandable?.label === label && expandable.open && expandable.panel}
          </li>
        ))}
      </ul>
    </div>
  );
}
