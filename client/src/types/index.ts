export interface Class {
    id: number;
    name: string;
    folder_id: number | null;
    exam_date?: string | null;
    created_at: string;
  }

  export interface Folder {
    id: number;
    name: string;
    icon: string | null;
    created_at: string;
  }
  
  export interface Note {
    id: number;
    class_id: number;
    file_type?: string;
    filename?: string;
    extracted_text?: string | null;
    created_at: string;
  }
  
  export interface ChatMessage {
    id?: number;
    role: 'user' | 'assistant';
    content: string;
    timestamp: Date;
  }

  export interface ChatSession {
    id: string;
    class_id: number;
    kind: 'general' | 'study_plan';
    title: string | null;
    study_plan: StudyPlanContext | null;
    status: 'active' | 'paused' | 'archived';
    created_at: string;
    updated_at: string;
  }

  export interface StoredChatMessage {
    id: number;
    session_id: string;
    role: 'user' | 'assistant';
    content: string;
    created_at: string;
  }

  export interface StudyPlanContext {
    instructions: string;
    outline: string;
    guideNoteId?: number;
    guideName?: string;
  }

  export interface Flashcard {
    id: number;
    front: string;
    back: string;
  }

  export type Grade = 'again' | 'hard' | 'good' | 'easy';

  export interface FlashcardSet {
    sessionId: string;
    size: number;
    cards: Flashcard[];
    notice?: string;   // why the set is shorter than planned
  }

  export interface FlashcardSetSummary {
    id: string;
    prompt: string | null;
    createdAt: string;
    size: number;
    answered: number;
  }

  export interface SavedFlashcard extends Flashcard {
    answers: Grade[];   // every answer given in this set, in order
  }

  export interface SavedFlashcardSet {
    id: string;
    prompt: string | null;
    createdAt: string;
    cards: SavedFlashcard[];
  }

  export interface FlashcardReviewResult {
    counted: boolean;
    dueAt: string;
    requeueAfter: number | null;
  }

  export interface OfficePreview {
    kind: 'slides' | 'document';
    html: string;
  }

  export interface StudySession {
    id: number;
    class_id: number | null;
    started_at: string;        // ISO timestamps stamped by the server
    ended_at: string | null;   // null while the session is running
    paused_at: string | null;  // set while paused
    paused_ms: number;         // total time spent in earlier pauses
  }

  export interface Assignment {
    id: number;
    class_id: number;
    title: string;
    due_date: string;   // a calendar day, YYYY-MM-DD
    done: boolean;
    created_at: string;
  }
