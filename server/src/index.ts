import express from 'express';
import cors from 'cors';
import dotenv from 'dotenv';
import classesRouter from './routes/classes.js';
import notesRouter from './routes/notes.js';
import chatRouter from './routes/chat.js';
import foldersRouter from './routes/folders.js';
import assignmentsRouter from './routes/assignments.js';
import flashcardsRouter from './routes/flashcards.js';
import studySessionsRouter from './routes/studySessions.js';
import { requireAuth } from './middleware/auth.js';
import { aiRateLimit, apiRateLimit, uploadRateLimit } from './middleware/rateLimits.js';

dotenv.config();

const app = express();
const PORT = process.env.PORT || 3000;

app.set('trust proxy', 1);
app.use(cors({ origin: process.env.CLIENT_ORIGIN?.split(',').map((origin) => origin.trim()) ?? 'http://localhost:5173' }));
app.use(express.json({ limit: '1mb' }));

app.get('/', (req, res) => {
  res.json({ message: 'Note-taking API is running' });
});

app.use('/api', requireAuth, apiRateLimit);
app.use('/api/classes', classesRouter);
// Re-reading a source is a paid vision call, so it gets the stricter limit too.
app.use('/api/notes/:id/reread', aiRateLimit);
app.use('/api/notes', uploadRateLimit, notesRouter);
app.use('/api/chat', aiRateLimit, chatRouter);
app.use('/api/folders', foldersRouter);
app.use('/api/assignments', assignmentsRouter);
app.use('/api/study-sessions', studySessionsRouter);
// Building a set calls the model, so only that route gets the stricter limit.
app.use('/api/flashcards/sets', aiRateLimit);
app.use('/api/flashcards', flashcardsRouter);


const server = app.listen(PORT, () => {
  console.log(`\n Server running on http://localhost:${PORT}`);
  console.log(` API endpoints available at http://localhost:${PORT}/api`);
});

// A deploy or `docker stop` sends SIGTERM. Stop taking connections, let in-flight requests (an AI
// reply can take many seconds) finish, then exit 0. Without this, Node dies at once with code 143
// and the student's chat message is cut off mid-answer.
for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.once(signal, () => {
    console.log(`${signal} received, finishing open requests`);
    server.close(() => process.exit(0));
    // Docker waits 10 seconds before SIGKILL; leave it a margin.
    setTimeout(() => process.exit(1), 8_000).unref();
  });
}
