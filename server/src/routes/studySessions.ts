import { Router } from 'express';
import { supabase } from '../config/supabase.js';
import { authenticatedUserId } from '../middleware/auth.js';

const router = Router();

// Never select owner_id: the browser has no use for it.
const COLUMNS = 'id, class_id, started_at, ended_at, paused_at, paused_ms';
const LIST_LIMIT = 200;
// Same limit as the check constraint in 0009. It applies to time studied, so breaks do not count toward it.
export const MAX_SESSION_MS = 12 * 60 * 60 * 1000;
const UNIQUE_VIOLATION = '23505';

interface SessionRow {
  id: number;
  class_id: number | null;
  started_at: string;
  ended_at: string | null;
  paused_at: string | null;
  paused_ms: number;
}

function positiveId(value: unknown): number | null {
  const id = Number(value);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

async function ownsClass(classId: number, ownerId: string) {
  const { data } = await supabase.from('classes').select('id').eq('id', classId).eq('owner_id', ownerId).maybeSingle();
  return Boolean(data);
}

const findOwned = (id: number, ownerId: string) =>
  supabase.from('study_sessions').select(COLUMNS).eq('id', id).eq('owner_id', ownerId).maybeSingle();

router.get('/', async (req, res) => {
  try {
    const ownerId = authenticatedUserId(req);
    const { data, error } = await supabase
      .from('study_sessions')
      .select(COLUMNS)
      .eq('owner_id', ownerId)
      .order('started_at', { ascending: false })
      .limit(LIST_LIMIT);
    if (error) throw error;

    res.json(data);
  } catch (error: any) {
    console.error('Error fetching study sessions:', error.message);
    res.status(500).json({ error: 'Failed to fetch study sessions' });
  }
});

router.post('/start', async (req, res) => {
  try {
    const ownerId = authenticatedUserId(req);
    const rawClassId = req.body?.classId;

    let classId: number | null = null;
    if (rawClassId !== undefined && rawClassId !== null) {
      classId = positiveId(rawClassId);
      if (classId === null) return res.status(400).json({ error: 'classId must be a positive integer' });
      if (!(await ownsClass(classId, ownerId))) return res.status(404).json({ error: 'Class not found' });
    }

    // started_at comes from the API clock, the same one that stamps every later change, so a session can never end before it began
    const { data, error } = await supabase
      .from('study_sessions')
      .insert({ owner_id: ownerId, class_id: classId, started_at: new Date().toISOString() })
      .select(COLUMNS)
      .single();
    if (error) {
      // the unique index on running sessions is what decides a race between two tabs
      if ((error as { code?: string }).code === UNIQUE_VIOLATION) return res.status(409).json({ error: 'A study session is already running' });
      throw error;
    }

    res.status(201).json(data);
  } catch (error: any) {
    console.error('Error starting study session:', error.message);
    res.status(500).json({ error: 'Failed to start study session' });
  }
});

// Pause, resume and stop are all "change a running session". Each one is safe to repeat (a double click,
// two tabs): when the session is already in the state asked for, the current row comes back unchanged.
router.post('/:id/pause', async (req, res) => {
  try {
    const ownerId = authenticatedUserId(req);
    const id = positiveId(req.params.id);
    if (id === null) return res.status(400).json({ error: 'Invalid study session id' });

    const { data: found, error: findError } = await findOwned(id, ownerId);
    if (findError) throw findError;
    const session = found as SessionRow | null;
    if (!session) return res.status(404).json({ error: 'Study session not found' });
    if (session.ended_at || session.paused_at) return res.json(session);

    const { data: paused, error } = await supabase
      .from('study_sessions')
      .update({ paused_at: new Date().toISOString() })
      .eq('id', id)
      .eq('owner_id', ownerId)
      .is('ended_at', null)
      .is('paused_at', null)
      .select(COLUMNS)
      .maybeSingle();
    if (error) throw error;
    if (paused) return res.json(paused);

    // another request changed it between our read and write: report what it saved
    const { data: current, error: currentError } = await findOwned(id, ownerId);
    if (currentError) throw currentError;
    if (!current) return res.status(404).json({ error: 'Study session not found' });
    res.json(current);
  } catch (error: any) {
    console.error('Error pausing study session:', error.message);
    res.status(500).json({ error: 'Failed to pause study session' });
  }
});

router.post('/:id/resume', async (req, res) => {
  try {
    const ownerId = authenticatedUserId(req);
    const id = positiveId(req.params.id);
    if (id === null) return res.status(400).json({ error: 'Invalid study session id' });

    const { data: found, error: findError } = await findOwned(id, ownerId);
    if (findError) throw findError;
    const session = found as SessionRow | null;
    if (!session) return res.status(404).json({ error: 'Study session not found' });
    if (session.ended_at || !session.paused_at) return res.json(session);

    const pausedFor = Math.max(0, Date.now() - new Date(session.paused_at).getTime());
    // matching on paused_at means two resumes cannot both add the same pause to paused_ms
    const { data: resumed, error } = await supabase
      .from('study_sessions')
      .update({ paused_at: null, paused_ms: session.paused_ms + pausedFor })
      .eq('id', id)
      .eq('owner_id', ownerId)
      .is('ended_at', null)
      .eq('paused_at', session.paused_at)
      .select(COLUMNS)
      .maybeSingle();
    if (error) throw error;
    if (resumed) return res.json(resumed);

    const { data: current, error: currentError } = await findOwned(id, ownerId);
    if (currentError) throw currentError;
    if (!current) return res.status(404).json({ error: 'Study session not found' });
    res.json(current);
  } catch (error: any) {
    console.error('Error resuming study session:', error.message);
    res.status(500).json({ error: 'Failed to resume study session' });
  }
});

router.post('/:id/stop', async (req, res) => {
  try {
    const ownerId = authenticatedUserId(req);
    const id = positiveId(req.params.id);
    if (id === null) return res.status(400).json({ error: 'Invalid study session id' });

    const { data: found, error: findError } = await findOwned(id, ownerId);
    if (findError) throw findError;
    const session = found as SessionRow | null;
    if (!session) return res.status(404).json({ error: 'Study session not found' });
    // stopping twice must not move the end time
    if (session.ended_at) return res.json(session);

    const started = new Date(session.started_at).getTime();
    // stopping a paused session ends it where the pause began: the break is not study time
    const wanted = session.paused_at ? new Date(session.paused_at).getTime() : Date.now();
    const ended = Math.min(Math.max(wanted, started), started + session.paused_ms + MAX_SESSION_MS);

    const { data: stopped, error } = await supabase
      .from('study_sessions')
      .update({ ended_at: new Date(ended).toISOString(), paused_at: null })
      .eq('id', id)
      .eq('owner_id', ownerId)
      .is('ended_at', null)
      .select(COLUMNS)
      .maybeSingle();
    if (error) throw error;
    if (stopped) return res.json(stopped);

    const { data: current, error: currentError } = await findOwned(id, ownerId);
    if (currentError) throw currentError;
    if (!current) return res.status(404).json({ error: 'Study session not found' });
    res.json(current);
  } catch (error: any) {
    console.error('Error stopping study session:', error.message);
    res.status(500).json({ error: 'Failed to stop study session' });
  }
});

router.delete('/:id', async (req, res) => {
  try {
    const ownerId = authenticatedUserId(req);
    const id = positiveId(req.params.id);
    if (id === null) return res.status(400).json({ error: 'Invalid study session id' });

    const { data, error } = await supabase
      .from('study_sessions')
      .delete()
      .eq('id', id)
      .eq('owner_id', ownerId)
      .select('id')
      .maybeSingle();
    if (error) throw error;
    if (!data) return res.status(404).json({ error: 'Study session not found' });

    res.json({ message: 'Study session deleted successfully' });
  } catch (error: any) {
    console.error('Error deleting study session:', error.message);
    res.status(500).json({ error: 'Failed to delete study session' });
  }
});

export default router;
