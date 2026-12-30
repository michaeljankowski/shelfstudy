import axios from 'axios';
import { Assignment, ChatSession, Class, FlashcardReviewResult, FlashcardSet, FlashcardSetSummary, Folder, Grade, Note, OfficePreview, SavedFlashcardSet, StoredChatMessage, StudyPlanContext, StudySession } from './types';
import { supabase } from './config/supabase';

const API_BASE = '/api';

axios.interceptors.request.use(async (config) => {
  if (!config.url?.startsWith(API_BASE)) return config;
  const { data } = await supabase.auth.getSession();
  if (data.session?.access_token) config.headers.Authorization = `Bearer ${data.session.access_token}`;
  return config;
});

export const getClasses = () =>
  axios.get<Class[]>(`${API_BASE}/classes`);

export const createClass = (name: string, folderId?: number | null) =>
  axios.post<Class>(`${API_BASE}/classes`, { name, folder_id: folderId ?? null });

export const updateClass = (id: number, updates: { name?: string; folderId?: number | null; examDate?: string | null }) =>
  axios.put<Class>(`${API_BASE}/classes/${id}`, {
    name: updates.name,
    folder_id: updates.folderId,
    exam_date: updates.examDate,
  });

export const deleteClass = (id: number) =>
  axios.delete(`${API_BASE}/classes/${id}`);

export const getClass = (id: number) =>
  axios.get<Class>(`${API_BASE}/classes/${id}`);

export const getFolders = () =>
  axios.get<Folder[]>(`${API_BASE}/folders`);

export const getFolder = (id: number) =>
  axios.get<Folder>(`${API_BASE}/folders/${id}`);

export const createFolder = (name: string, icon: string) =>
  axios.post<Folder>(`${API_BASE}/folders`, { name, icon });

export const updateFolder = (id: number, updates: { name?: string; icon?: string | null }) =>
  axios.put<Folder>(`${API_BASE}/folders/${id}`, updates);

export const deleteFolder = (id: number) =>
  axios.delete(`${API_BASE}/folders/${id}`);

export const getNotesByClass = (classId: number) =>
  axios.get<Note[]>(`${API_BASE}/notes/class/${classId}`);

export const uploadNote = (classId: number, file: File) => {
  const formData = new FormData();
  formData.append('classId', classId.toString());
  formData.append('image', file);
  
  return axios.post<Note>(`${API_BASE}/notes`, formData, {
    headers: {
      'Content-Type': 'multipart/form-data',
    },
  });
};

export const deleteNote = (noteId: number) =>
  axios.delete(`${API_BASE}/notes/${noteId}`);

export const rereadNote = (noteId: number) =>
  axios.post<Note>(`${API_BASE}/notes/${noteId}/reread`);

export const renameNote = (noteId: number, filename: string) =>
  axios.patch<Note>(`${API_BASE}/notes/${noteId}`, { filename });

export const getOfficePreview = (noteId: number) =>
  axios.get<OfficePreview>(`${API_BASE}/notes/${noteId}/preview`);

export const getNoteFileUrl = (noteId: number) =>
  axios.get<{ url: string; expiresIn: number }>(`${API_BASE}/notes/${noteId}/file`);

export const sendChatMessage = (
  sessionId: string,
  message: string,
  clientMessageId: string,
  noteId?: number,
) =>
  axios.post<{ reply: string; sessionId: string; message: StoredChatMessage }>(`${API_BASE}/chat`, {
    message,
    sessionId,
    clientMessageId,
    noteId,
  });

export const getChatSessions = (classId: number) =>
  axios.get<ChatSession[]>(`${API_BASE}/chat/sessions`, { params: { classId } });

export const createChatSession = (classId: number, kind: ChatSession['kind'], studyPlan?: StudyPlanContext) =>
  axios.post<ChatSession>(`${API_BASE}/chat/sessions`, { classId, kind, studyPlan });

export const getChatMessages = (sessionId: string) =>
  axios.get<StoredChatMessage[]>(`${API_BASE}/chat/sessions/${sessionId}/messages`);

export const updateChatSession = (sessionId: string, status: ChatSession['status']) =>
  axios.patch<ChatSession>(`${API_BASE}/chat/sessions/${sessionId}`, { status });

export const updateStudyPlan = (sessionId: string, studyPlan: StudyPlanContext) =>
  axios.patch<ChatSession>(`${API_BASE}/chat/sessions/${sessionId}`, { studyPlan });

export const generateStudyPlanSuggestion = (classId: number, prompt: string, noteId?: number) =>
  axios.post<{ reply: string }>(`${API_BASE}/chat/plan-suggestion`, { classId, prompt, noteId });

export const generateQuiz = (classId: number, numQuestions: number = 5) =>
  axios.post<{ questions: string[] }>(`${API_BASE}/chat/quiz`, {
    classId,
    numQuestions,
  });

export const buildFlashcardSet = (classId: number, prompt?: string, size?: number) =>
  axios.post<FlashcardSet>(`${API_BASE}/flashcards/sets`, { classId, prompt, size });

export const getFlashcardSets = (classId: number) =>
  axios.get<{ sets: FlashcardSetSummary[] }>(`${API_BASE}/flashcards/class/${classId}/sets`);

export const getFlashcardSetDetail = (classId: number, setId: string) =>
  axios.get<SavedFlashcardSet>(`${API_BASE}/flashcards/class/${classId}/sets/${setId}`);

export const resetFlashcards = (classId: number) =>
  axios.delete<{ deleted: number }>(`${API_BASE}/flashcards/class/${classId}`);

export const reviewFlashcard = (id: number, grade: Grade, sessionId: string, responseMs?: number) =>
  axios.post<FlashcardReviewResult>(`${API_BASE}/flashcards/${id}/review`, { grade, sessionId, responseMs });

export const getAssignments = (classId?: number) =>
  axios.get<Assignment[]>(`${API_BASE}/assignments`, { params: classId === undefined ? undefined : { classId } });

export const createAssignment = (classId: number, title: string, dueDate: string) =>
  axios.post<Assignment>(`${API_BASE}/assignments`, { classId, title, dueDate });

export const updateAssignment = (id: number, updates: { title?: string; dueDate?: string; done?: boolean }) =>
  axios.patch<Assignment>(`${API_BASE}/assignments/${id}`, updates);

export const deleteAssignment = (id: number) =>
  axios.delete(`${API_BASE}/assignments/${id}`);

export const getStudySessions = () =>
  axios.get<StudySession[]>(`${API_BASE}/study-sessions`);

export const startStudySession = (classId?: number) =>
  axios.post<StudySession>(`${API_BASE}/study-sessions/start`, { classId });

export const pauseStudySession = (id: number) =>
  axios.post<StudySession>(`${API_BASE}/study-sessions/${id}/pause`);

export const resumeStudySession = (id: number) =>
  axios.post<StudySession>(`${API_BASE}/study-sessions/${id}/resume`);

export const stopStudySession = (id: number) =>
  axios.post<StudySession>(`${API_BASE}/study-sessions/${id}/stop`);

export const deleteStudySession = (id: number) =>
  axios.delete(`${API_BASE}/study-sessions/${id}`);
