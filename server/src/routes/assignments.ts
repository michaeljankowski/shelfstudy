import { Router } from 'express';
import { supabase } from '../config/supabase.js';
import { authenticatedUserId } from '../middleware/auth.js';

const router = Router();

// Never select owner_id: the browser has no use for it.
const COLUMNS = 'id, class_id, title, due_date, done, created_at';
const MAX_TITLE_LENGTH = 200;

function positiveId(value: unknown): number | null {
  const id = Number(value);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

// A real calendar day like 2026-12-15. new Date() rolls 2026-02-31 over to March, so compare it back.
function isCalendarDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function cleanTitle(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const title = value.trim();
  return title.length >= 1 && title.length <= MAX_TITLE_LENGTH ? title : null;
}

async function ownsClass(classId: number, ownerId: string) {
  const { data } = await supabase.from('classes').select('id').eq('id', classId).eq('owner_id', ownerId).maybeSingle();
  return Boolean(data);
}

router.get('/', async (req, res) => {
  try {
    const ownerId = authenticatedUserId(req);
    let query = supabase.from('assignments').select(COLUMNS).eq('owner_id', ownerId);

    if (req.query.classId !== undefined) {
      const classId = positiveId(req.query.classId);
      if (classId === null) return res.status(400).json({ error: 'classId must be a positive integer' });
      query = query.eq('class_id', classId);
    }

    const { data, error } = await query.order('due_date', { ascending: true }).order('id', { ascending: true });
    if (error) throw error;

    res.json(data);
  } catch (error: any) {
    console.error('Error fetching assignments:', error.message);
    res.status(500).json({ error: 'Failed to fetch assignments' });
  }
});

router.post('/', async (req, res) => {
  try {
    const ownerId = authenticatedUserId(req);
    const { classId: rawClassId, title: rawTitle, dueDate } = req.body ?? {};

    const classId = positiveId(rawClassId);
    const title = cleanTitle(rawTitle);
    if (classId === null) return res.status(400).json({ error: 'classId must be a positive integer' });
    if (title === null) return res.status(400).json({ error: `title is required, up to ${MAX_TITLE_LENGTH} characters` });
    if (!isCalendarDate(dueDate)) return res.status(400).json({ error: 'dueDate must be a date like 2026-12-15' });

    if (!(await ownsClass(classId, ownerId))) return res.status(404).json({ error: 'Class not found' });

    const { data, error } = await supabase
      .from('assignments')
      .insert({ owner_id: ownerId, class_id: classId, title, due_date: dueDate })
      .select(COLUMNS)
      .single();
    if (error) throw error;

    res.status(201).json(data);
  } catch (error: any) {
    console.error('Error creating assignment:', error.message);
    res.status(500).json({ error: 'Failed to create assignment' });
  }
});

router.patch('/:id', async (req, res) => {
  try {
    const ownerId = authenticatedUserId(req);
    const id = positiveId(req.params.id);
    if (id === null) return res.status(400).json({ error: 'Invalid assignment id' });

    const { title, dueDate, done } = req.body ?? {};
    const update: Record<string, unknown> = {};
    if (title !== undefined) {
      const cleaned = cleanTitle(title);
      if (cleaned === null) return res.status(400).json({ error: `title must be 1 to ${MAX_TITLE_LENGTH} characters` });
      update.title = cleaned;
    }
    if (dueDate !== undefined) {
      if (!isCalendarDate(dueDate)) return res.status(400).json({ error: 'dueDate must be a date like 2026-12-15' });
      update.due_date = dueDate;
    }
    if (done !== undefined) {
      if (typeof done !== 'boolean') return res.status(400).json({ error: 'done must be true or false' });
      update.done = done;
    }
    if (Object.keys(update).length === 0) return res.status(400).json({ error: 'Nothing to update' });

    const { data, error } = await supabase
      .from('assignments')
      .update(update)
      .eq('id', id)
      .eq('owner_id', ownerId)
      .select(COLUMNS)
      .maybeSingle();
    if (error) throw error;
    if (!data) return res.status(404).json({ error: 'Assignment not found' });

    res.json(data);
  } catch (error: any) {
    console.error('Error updating assignment:', error.message);
    res.status(500).json({ error: 'Failed to update assignment' });
  }
});

router.delete('/:id', async (req, res) => {
  try {
    const ownerId = authenticatedUserId(req);
    const id = positiveId(req.params.id);
    if (id === null) return res.status(400).json({ error: 'Invalid assignment id' });

    const { data, error } = await supabase
      .from('assignments')
      .delete()
      .eq('id', id)
      .eq('owner_id', ownerId)
      .select('id')
      .maybeSingle();
    if (error) throw error;
    if (!data) return res.status(404).json({ error: 'Assignment not found' });

    res.json({ message: 'Assignment deleted successfully' });
  } catch (error: any) {
    console.error('Error deleting assignment:', error.message);
    res.status(500).json({ error: 'Failed to delete assignment' });
  }
});

export default router;
