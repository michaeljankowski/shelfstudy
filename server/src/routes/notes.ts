import { NextFunction, Request, Response, Router } from 'express';
import multer from 'multer';
import { supabase } from '../config/supabase.js';
import { MAX_SOURCE_BYTES } from '../config/sourceFormats.js';
import { createOfficePreview } from '../services/officePreview.js';
import { prepareSource } from '../services/sourceIngestion.js';
import { validateUploadedSource } from '../services/sourceValidation.js';
import { BROWSER_URL_TTL_SECONDS, deleteImage, downloadSource, signSourceUrl, uploadSource } from '../services/storage.js';
import { authenticatedUserId } from '../middleware/auth.js';
import { indexNote } from '../services/retrieval.js';
import { readSourceWithVision } from '../services/openai.js';

const router = Router();

// Columns we send back. image_url is left out on purpose.
const NOTE_COLUMNS = 'id, class_id, file_type, filename, extracted_text, created_at';

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: MAX_SOURCE_BYTES,
  },
});

const configuredUploadLimit = Number(process.env.MAX_CONCURRENT_UPLOADS ?? 3);
const maxConcurrentUploads = Number.isSafeInteger(configuredUploadLimit) && configuredUploadLimit > 0
  ? configuredUploadLimit
  : 3;
let activeUploads = 0;

function admitUpload(_req: Request, res: Response, next: NextFunction) {
  if (activeUploads >= maxConcurrentUploads) {
    res.set('Retry-After', '5');
    return res.status(503).json({ error: 'The upload service is busy. Try again in a few seconds.' });
  }

  activeUploads += 1;
  let released = false;
  const releaseSlot = () => {
    if (released) return;
    released = true;
    activeUploads -= 1;
  };
  res.once('finish', releaseSlot);
  res.once('close', releaseSlot);
  next();
}

function receiveSource(req: Request, res: Response, next: NextFunction) {
  upload.single('image')(req, res, (error: unknown) => {
    if (error instanceof multer.MulterError && error.code === 'LIMIT_FILE_SIZE') {
      return res.status(413).json({ error: 'Files must be smaller than 20MB.' });
    }
    if (error) return res.status(400).json({ error: 'The upload could not be read.' });
    next();
  });
}

router.post('/', admitUpload, receiveSource, async (req, res) => {
  try {
    const ownerId = authenticatedUserId(req);
    const { classId } = req.body;
    const file = req.file;

    if (!classId || !file) {
      return res.status(400).json({ 
        error: 'Missing required fields: classId and image' 
      });
    }

    const numericClassId = Number(classId);
    if (!Number.isSafeInteger(numericClassId) || numericClassId <= 0) {
      return res.status(400).json({ error: 'classId must be a positive integer' });
    }

    const { data: ownedClass } = await supabase.from('classes').select('id')
      .eq('id', numericClassId).eq('owner_id', ownerId).maybeSingle();
    if (!ownedClass) return res.status(404).json({ error: 'Class not found' });

    const validation = validateUploadedSource(file);
    if (!validation.ok) {
      return res.status(validation.status).json({ error: validation.message });
    }

    console.log(`Preparing source for class ${numericClassId}`);
    const prepared = await prepareSource(file, validation.format);
    const storedFile: Express.Multer.File = {
      ...file,
      buffer: prepared.buffer,
      originalname: prepared.filename,
      mimetype: prepared.mimeType,
      size: prepared.buffer.byteLength,
    };
    const sourceUrl = await uploadSource(storedFile, numericClassId, ownerId);

    const { data, error } = await supabase
      .from('notes')
      .insert({
        class_id: numericClassId,
        owner_id: ownerId,
        image_url: sourceUrl,
        file_type: prepared.mimeType,
        filename: prepared.filename,
        extracted_text: prepared.extractedText,
      })
      .select(NOTE_COLUMNS)
      .single();

    if (error) {
      // The file should not stay behind if its note was never saved.
      await deleteImage(sourceUrl).catch((cleanupError) => {
        console.error('Could not clean up failed source upload:', cleanupError);
      });
      throw error;
    }

    console.log('Note created:', data.id);
    // Chunks make chat search possible. If this fails the note is still saved; chat indexes it on first use.
    await indexNote({ id: data.id, class_id: numericClassId, owner_id: ownerId, extracted_text: prepared.extractedText })
      .catch((indexError) => console.error('Could not index note:', indexError?.message ?? indexError));
    res.json(data);
  } catch (error: any) {
    console.error('Error creating note:', error.message);
    res.status(500).json({ 
      error: 'Failed to create note' 
    });
  }
});

router.get('/class/:classId', async (req, res) => {
  try {
    const ownerId = authenticatedUserId(req);
    const { classId } = req.params;

    console.log(`Fetching notes for class ${classId}`);

    const { data, error } = await supabase
      .from('notes')
      .select(NOTE_COLUMNS)
      .eq('class_id', classId)
      .eq('owner_id', ownerId)
      .order('created_at', { ascending: false });

    if (error) throw error;

    console.log(`Found ${data.length} notes`);
    res.json(data);
  } catch (error: any) {
    console.error('Error fetching notes:', error.message);
    res.status(500).json({ error: 'Failed to fetch notes' });
  }
});

router.get('/:id/preview', async (req, res) => {
  try {
    const ownerId = authenticatedUserId(req);
    const id = Number(req.params.id);
    if (!Number.isSafeInteger(id) || id <= 0) {
      return res.status(400).json({ error: 'Note id must be a positive integer' });
    }

    const { data: note, error } = await supabase
      .from('notes')
      .select('image_url, file_type')
      .eq('id', id)
      .eq('owner_id', ownerId)
      .single();

    if (error || !note) return res.status(404).json({ error: 'Note not found' });

    const isOfficeFile = note.file_type === 'application/vnd.ms-powerpoint'
      || note.file_type === 'application/vnd.openxmlformats-officedocument.presentationml.presentation'
      || note.file_type === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

    if (!isOfficeFile) {
      return res.status(415).json({ error: 'This source does not need an Office preview' });
    }

    const buffer = await downloadSource(note.image_url);
    res.json(await createOfficePreview(buffer, note.file_type));
  } catch (error: any) {
    console.error('Error generating source preview:', error.message);
    res.status(500).json({ error: 'Could not generate this source preview' });
  }
});

router.get('/:id/file', async (req, res) => {
  try {
    const ownerId = authenticatedUserId(req);
    const id = Number(req.params.id);
    if (!Number.isSafeInteger(id) || id <= 0) {
      return res.status(400).json({ error: 'Note id must be a positive integer' });
    }

    const { data: note } = await supabase
      .from('notes')
      .select('image_url')
      .eq('id', id)
      .eq('owner_id', ownerId)
      .maybeSingle();

    if (!note) return res.status(404).json({ error: 'Note not found' });

    const url = await signSourceUrl(note.image_url, BROWSER_URL_TTL_SECONDS);
    // Send seconds left, not a time, because the browser clock can be off.
    res.set('Cache-Control', 'no-store');
    res.json({ url, expiresIn: BROWSER_URL_TTL_SECONDS });
  } catch (error: any) {
    console.error('Error signing source URL:', error.message);
    res.status(500).json({ error: 'Could not open this source' });
  }
});

router.get('/:id', async (req, res) => {
  try {
    const ownerId = authenticatedUserId(req);
    const { id } = req.params;

    const { data, error } = await supabase
      .from('notes')
      .select(NOTE_COLUMNS)
      .eq('id', id)
      .eq('owner_id', ownerId)
      .single();

    if (error) throw error;

    res.json(data);
  } catch (error: any) {
    console.error('Error fetching note:', error.message);
    res.status(404).json({ error: 'Note not found' });
  }
});

// Reads the pages with the vision model and replaces the saved text, for sources whose formulas
// came out of the PDF text layer as garbage. The limiter in index.ts is the AI one: each call is paid.
router.post('/:id/reread', async (req, res) => {
  try {
    const ownerId = authenticatedUserId(req);
    const id = Number(req.params.id);
    if (!Number.isSafeInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid note id' });

    const { data: note } = await supabase
      .from('notes')
      .select('id, class_id, file_type, image_url, extracted_text')
      .eq('id', id)
      .eq('owner_id', ownerId)
      .maybeSingle();
    if (!note) return res.status(404).json({ error: 'Note not found' });

    const type: string = note.file_type ?? '';
    if (type !== 'application/pdf' && !type.startsWith('image/')) {
      return res.status(400).json({ error: 'Only PDFs and images can be re-read.' });
    }

    try {
      await readSourceWithVision(note, ownerId);
    } catch (readError: any) {
      // only the status: the full error can carry a signed link
      console.error('Re-reading a source failed:', readError?.status ?? readError?.code ?? readError?.name);
      return res.status(502).json({ error: 'Could not read this source. Try again in a moment.' });
    }

    const { data, error } = await supabase.from('notes').select(NOTE_COLUMNS).eq('id', id).eq('owner_id', ownerId).single();
    if (error) throw error;
    res.json(data);
  } catch (error: any) {
    console.error('Error re-reading note:', error.message);
    res.status(500).json({ error: 'Failed to re-read note' });
  }
});

const MAX_FILENAME_LENGTH = 200;

// Only the name changes: the stored file, its text and its passages keep working under the new name.
router.patch('/:id', async (req, res) => {
  try {
    const ownerId = authenticatedUserId(req);
    const id = Number(req.params.id);
    const filename = typeof req.body?.filename === 'string' ? req.body.filename.trim() : '';

    if (!Number.isSafeInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid note id' });
    if (!filename || filename.length > MAX_FILENAME_LENGTH || /[\u0000-\u001f\u007f]/.test(filename)) {
      return res.status(400).json({ error: `Name must be 1 to ${MAX_FILENAME_LENGTH} characters, on one line.` });
    }

    const { data, error } = await supabase
      .from('notes')
      .update({ filename })
      .eq('id', id)
      .eq('owner_id', ownerId)
      .select(NOTE_COLUMNS)
      .maybeSingle();

    if (error) throw error;
    if (!data) return res.status(404).json({ error: 'Note not found' });
    res.json(data);
  } catch (error: any) {
    console.error('Error renaming note:', error.message);
    res.status(500).json({ error: 'Failed to rename note' });
  }
});

router.delete('/:id', async (req, res) => {
  try {
    const ownerId = authenticatedUserId(req);
    const { id } = req.params;

    const { data: note, error: fetchError } = await supabase
      .from('notes')
      .select('image_url')
      .eq('id', id)
      .eq('owner_id', ownerId)
      .single();

    if (fetchError || !note) return res.status(404).json({ error: 'Note not found' });

    const { error: deleteError } = await supabase
      .from('notes')
      .delete()
      .eq('id', id)
      .eq('owner_id', ownerId);

    if (deleteError) throw deleteError;

    await deleteImage(note.image_url);

    console.log('Note deleted');
    res.json({ message: 'Note deleted successfully' });
  } catch (error: any) {
    console.error('Error deleting note:', error.message);
    res.status(500).json({ error: 'Failed to delete note' });
  }
});

export default router;
