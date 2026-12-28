import { BrowserRouter, Routes, Route } from 'react-router-dom';
import IntroHero from './routes/IntroHero';
import FoldersGrid from './routes/FoldersGrid';
import FolderDetail from './routes/FolderDetail';
import ClassWorkspace from './routes/ClassWorkspace';
import LibraryStatus from './routes/LibraryStatus';
import AssignmentsPage from './routes/AssignmentsPage';
import CalendarPage from './routes/CalendarPage';
import StudyTimerPage from './routes/StudyTimerPage';
import ProductivityStatus from './routes/ProductivityStatus';
import './styles/App.css';
import { useAuth } from './auth/AuthProvider';
import AuthPage from './routes/AuthPage';
import { StudyTimerProvider } from './timer/StudyTimerProvider';

function App() {
  const { session, loading, passwordRecovery, completePasswordRecovery } = useAuth();
  if (loading) return <main aria-busy="true">Loading ShelfStudy…</main>;
  if (passwordRecovery) return <AuthPage passwordRecovery onPasswordRecovered={completePasswordRecovery} />;
  if (!session) return <AuthPage />;
  return (
    <BrowserRouter>
      <StudyTimerProvider>
      <Routes>
        <Route path="/" element={<IntroHero />} />
        <Route path="/folders" element={<FoldersGrid />} />
        <Route path="/recent" element={<LibraryStatus view="recent" />} />
        <Route path="/trash" element={<LibraryStatus view="trash" />} />
        <Route path="/productivity/todo" element={<ProductivityStatus view="todo" />} />
        <Route path="/productivity/assignments" element={<AssignmentsPage />} />
        <Route path="/productivity/timer" element={<StudyTimerPage />} />
        <Route path="/productivity/calendar" element={<CalendarPage />} />
        <Route path="/folders/:folderId" element={<FolderDetail />} />
        <Route path="/folders/:folderId/classes/:classId" element={<ClassWorkspace />} />
      </Routes>
      </StudyTimerProvider>
    </BrowserRouter>
  );
}

export default App;
