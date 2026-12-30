import { expect, test, type Page } from '@playwright/test';

const authSession = {
  access_token: 'test-access-token', refresh_token: 'test-refresh-token', token_type: 'bearer',
  expires_in: 3600, expires_at: 4_102_444_800,
  user: { id: '00000000-0000-4000-8000-000000000001', aud: 'authenticated', role: 'authenticated', email: 'student@example.com', app_metadata: {}, user_metadata: {}, created_at: '2026-01-01T00:00:00Z' },
};
const CHAT = '30000000-0000-4000-8000-000000000001';

type NoteRow = { id: number; class_id: number; file_type: string; filename: string; extracted_text: string | null; created_at: string };
const note = (id: number, filename: string): NoteRow => ({ id, class_id: 7, file_type: 'application/pdf', filename, extracted_text: 'text', created_at: '2026-01-02T00:00:00Z' });

// A mocked API whose notes list changes when a rename or delete goes through, like the real one.
async function mockApi(page: Page, opts: { renameError?: string; deleteError?: string; rereadError?: string; rereadDelayMs?: number; withHtmlNote?: boolean } = {}) {
  let notes = [note(1, 'week1.pdf'), note(2, 'week2.pdf')];
  if (opts.withHtmlNote) notes.push({ ...note(3, 'my-notes'), file_type: 'text/html' });
  const rereads: string[] = [];
  const renames: { id: string; body: { filename: string } }[] = [];
  const deletes: string[] = [];
  const chatBodies: { noteId?: number }[] = [];

  await page.addInitScript((session) => localStorage.setItem('sb-test-auth-token', JSON.stringify(session)), authSession);
  await page.route('**/auth/v1/**', (route) => route.fulfill({ json: { user: authSession.user } }));
  await page.route('**/api/classes/7', (route) => route.fulfill({ json: { id: 7, name: 'Biology', folder_id: 3, created_at: '2026-01-01T00:00:00Z' } }));
  await page.route('**/api/classes', (route) => route.fulfill({ json: [{ id: 7, name: 'Biology', folder_id: 3, created_at: '2026-01-01T00:00:00Z' }] }));
  await page.route('**/api/chat/sessions?classId=7', (route) => route.fulfill({ json: [
    { id: CHAT, class_id: 7, kind: 'general', title: null, study_plan: null, status: 'active', created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z' },
  ] }));
  await page.route(/\/api\/chat\/sessions\/[0-9a-f-]{36}\/messages$/, (route) => route.fulfill({ json: [] }));
  await page.route('**/api/chat', async (route) => {
    chatBodies.push(route.request().postDataJSON());
    await route.fulfill({ json: { reply: 'ok', sessionId: CHAT, message: { id: 1, role: 'assistant', content: 'ok' } } });
  });
  await page.route('**/api/notes/class/7', (route) => route.fulfill({ json: notes }));
  await page.route(/\/api\/notes\/\d+\/reread$/, async (route) => {
    rereads.push(route.request().url().split('/').at(-2)!);
    if (opts.rereadDelayMs) await new Promise((resolve) => setTimeout(resolve, opts.rereadDelayMs));
    if (opts.rereadError) return route.fulfill({ status: 502, json: { error: opts.rereadError } });
    await route.fulfill({ json: notes[0] });
  });
  await page.route(/\/api\/notes\/\d+$/, async (route) => {
    const request = route.request();
    const id = request.url().split('/').at(-1)!;
    if (request.method() === 'PATCH') {
      const body = request.postDataJSON();
      renames.push({ id, body });
      if (opts.renameError) return route.fulfill({ status: 400, json: { error: opts.renameError } });
      notes = notes.map((row) => (String(row.id) === id ? { ...row, filename: body.filename } : row));
      return route.fulfill({ json: notes.find((row) => String(row.id) === id) });
    }
    if (request.method() === 'DELETE') {
      deletes.push(id);
      if (opts.deleteError) return route.fulfill({ status: 500, json: { error: opts.deleteError } });
      notes = notes.filter((row) => String(row.id) !== id);
      return route.fulfill({ json: { message: 'Note deleted successfully' } });
    }
    return route.fallback();
  });
  return { renames, deletes, chatBodies, rereads };
}

async function openSources(page: Page, rows = 2) {
  await page.goto('/folders/3/classes/7');
  await page.getByRole('button', { name: 'View all sources' }).click();
  await expect(page.locator('.source-tree-row')).toHaveCount(rows);
}

const row = (page: Page, name: string) => page.locator('.source-tree-row', { hasText: name });
const dots = (page: Page, name: string) => page.getByRole('button', { name: `Actions for ${name}` });

test('shows the three dots beside the date only while hovering or focusing the row', async ({ page }) => {
  await mockApi(page);
  await openSources(page);

  await expect(dots(page, 'week1.pdf')).toHaveCSS('opacity', '0');
  await expect(row(page, 'week1.pdf').locator('.source-tree-item-date')).toBeVisible();
  await row(page, 'week1.pdf').hover();
  await expect(dots(page, 'week1.pdf')).toHaveCSS('opacity', '1');
  await expect(dots(page, 'week2.pdf')).toHaveCSS('opacity', '0');

  // the dots must not sit on top of the date
  const date = await row(page, 'week1.pdf').locator('.source-tree-item-date').boundingBox();
  const trigger = await dots(page, 'week1.pdf').boundingBox();
  expect(date!.x + date!.width).toBeLessThanOrEqual(trigger!.x);
});

test('re-reads a PDF with the vision model from the menu, showing progress and then the result', async ({ page }) => {
  const api = await mockApi(page, { rereadDelayMs: 600 });
  await openSources(page);

  await row(page, 'week1.pdf').hover();
  await dots(page, 'week1.pdf').click();
  await page.getByRole('menuitem', { name: 'Re-read for formulas' }).click();

  await expect(row(page, 'week1.pdf').locator('.source-tree-reading')).toHaveText('Reading…');
  await expect(dots(page, 'week1.pdf')).toBeDisabled();
  await expect(page.locator('.source-tree-feedback.success')).toHaveText('week1.pdf was read again. Chat and new flash cards will use the new text.');
  await expect(row(page, 'week1.pdf').locator('.source-tree-reading')).toHaveCount(0);
  await expect(dots(page, 'week1.pdf')).toBeEnabled();
  expect(api.rereads).toEqual(['1']);
});

test('shows the server message and keeps the source when a re-read fails', async ({ page }) => {
  await mockApi(page, { rereadError: 'Could not read this source. Try again in a moment.' });
  await openSources(page);

  await row(page, 'week2.pdf').hover();
  await dots(page, 'week2.pdf').click();
  await page.getByRole('menuitem', { name: 'Re-read for formulas' }).click();

  await expect(page.locator('.source-tree .source-tree-feedback.error')).toHaveText('Could not read this source. Try again in a moment.');
  await expect(row(page, 'week2.pdf')).toBeVisible();
  await expect(dots(page, 'week2.pdf')).toBeEnabled();
});

test('offers no re-read for an in-app note, which has no pages to read', async ({ page }) => {
  await mockApi(page, { withHtmlNote: true });
  await openSources(page, 2);   // the documents group is open; the note sits in the in-app group
  await page.getByRole('button', { name: /In-app Notes/ }).click();   // opening it closes the documents group
  await expect(page.locator('.source-tree-row')).toHaveCount(1);

  await row(page, 'my-notes').hover();
  await dots(page, 'my-notes').click();
  await expect(page.getByRole('menuitem', { name: 'Rename' })).toBeVisible();
  await expect(page.getByRole('menuitem', { name: 'Re-read for formulas' })).toHaveCount(0);
});

test('renames a source from the menu with Enter, and the list shows the new name', async ({ page }) => {
  const api = await mockApi(page);
  await openSources(page);

  await row(page, 'week1.pdf').hover();
  await dots(page, 'week1.pdf').click();
  await page.getByRole('menuitem', { name: 'Rename' }).click();
  const field = page.getByRole('textbox', { name: 'New name for week1.pdf' });
  await expect(field).toBeFocused();
  await field.fill('  Midterm review.pdf  ');
  await field.press('Enter');

  await expect(row(page, 'Midterm review.pdf')).toBeVisible();
  await expect(row(page, 'week1.pdf')).toHaveCount(0);
  await expect(page.locator('.source-tree-feedback.success')).toHaveText('Renamed to Midterm review.pdf.');
  expect(api.renames).toEqual([{ id: '1', body: { filename: 'Midterm review.pdf' } }]);
});

test('clicking away saves a rename, Escape cancels it, and an unchanged or blank name sends nothing', async ({ page }) => {
  const api = await mockApi(page);
  await openSources(page);

  const startRename = async (name: string) => {
    await row(page, name).hover();
    await dots(page, name).click();
    await page.getByRole('menuitem', { name: 'Rename' }).click();
    return page.getByRole('textbox', { name: `New name for ${name}` });
  };

  let field = await startRename('week1.pdf');
  await field.fill('Discarded.pdf');
  await field.press('Escape');
  await expect(row(page, 'week1.pdf')).toBeVisible();

  field = await startRename('week1.pdf');
  await field.press('Enter');
  field = await startRename('week1.pdf');
  await field.fill('   ');
  await field.press('Enter');
  expect(api.renames).toEqual([]);

  field = await startRename('week2.pdf');
  await field.fill('Lab notes.pdf');
  await page.getByText('Your class sources, grouped by type.').click();
  await expect(row(page, 'Lab notes.pdf')).toBeVisible();
  expect(api.renames).toEqual([{ id: '2', body: { filename: 'Lab notes.pdf' } }]);
});

test('keeps the old name and shows the server message when a rename fails', async ({ page }) => {
  await mockApi(page, { renameError: 'Name must be 1 to 200 characters, on one line.' });
  await openSources(page);

  await row(page, 'week1.pdf').hover();
  await dots(page, 'week1.pdf').click();
  await page.getByRole('menuitem', { name: 'Rename' }).click();
  const field = page.getByRole('textbox', { name: 'New name for week1.pdf' });
  await field.fill('Something else.pdf');
  await field.press('Enter');

  await expect(page.locator('.source-tree .source-tree-feedback.error')).toHaveText('Name must be 1 to 200 characters, on one line.');
  await expect(row(page, 'week1.pdf')).toBeVisible();
});

test('asks before deleting, defaults to Cancel, and Cancel keeps the source', async ({ page }) => {
  const api = await mockApi(page);
  await openSources(page);

  await row(page, 'week1.pdf').hover();
  await dots(page, 'week1.pdf').click();
  await page.getByRole('menuitem', { name: 'Delete' }).click();

  const dialog = page.getByRole('alertdialog', { name: 'Delete this source?' });
  await expect(dialog).toContainText('week1.pdf');
  await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused();
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog).toBeHidden();
  await expect(row(page, 'week1.pdf')).toBeVisible();
  expect(api.deletes).toEqual([]);

  // Escape also cancels
  await row(page, 'week1.pdf').hover();
  await dots(page, 'week1.pdf').click();
  await page.getByRole('menuitem', { name: 'Delete' }).click();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  expect(api.deletes).toEqual([]);
});

test('deletes after confirming, and a deleted source is no longer sent with the next question', async ({ page }) => {
  const api = await mockApi(page);
  await openSources(page);

  await row(page, 'week1.pdf').locator('.source-tree-item').click();
  await expect(row(page, 'week1.pdf').locator('.source-tree-item')).toHaveAttribute('aria-pressed', 'true');

  await row(page, 'week1.pdf').hover();
  await dots(page, 'week1.pdf').click();
  await page.getByRole('menuitem', { name: 'Delete' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Delete source' }).click();

  await expect(row(page, 'week1.pdf')).toHaveCount(0);
  await expect(row(page, 'week2.pdf')).toBeVisible();
  await expect(page.locator('.source-tree-feedback.success')).toHaveText('week1.pdf was deleted.');
  expect(api.deletes).toEqual(['1']);

  await page.getByPlaceholder('Start typing…').fill('what is in my notes');
  await page.getByRole('button', { name: 'Send' }).click();
  await expect.poll(() => api.chatBodies.length).toBe(1);
  expect(api.chatBodies[0].noteId).toBeUndefined();
});

test('keeps the dialog open and shows the reason when a delete fails', async ({ page }) => {
  await mockApi(page, { deleteError: 'Failed to delete note' });
  await openSources(page);

  await row(page, 'week1.pdf').hover();
  await dots(page, 'week1.pdf').click();
  await page.getByRole('menuitem', { name: 'Delete' }).click();
  const dialog = page.getByRole('alertdialog');
  await dialog.getByRole('button', { name: 'Delete source' }).click();

  await expect(dialog.getByRole('alert')).toHaveText('Failed to delete note');
  await expect(row(page, 'week1.pdf')).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Delete source' })).toBeEnabled();
});

test('works from the keyboard alone: Tab to the dots, arrows in the menu, Escape returns focus', async ({ page }) => {
  await mockApi(page);
  await openSources(page);

  await row(page, 'week1.pdf').locator('.source-tree-item').focus();
  await page.keyboard.press('Tab');
  await expect(dots(page, 'week1.pdf')).toBeFocused();
  await expect(dots(page, 'week1.pdf')).toHaveCSS('opacity', '1');

  await page.keyboard.press('Enter');
  await expect(page.getByRole('menuitem', { name: 'Rename' })).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(page.getByRole('menuitem', { name: 'Re-read for formulas' })).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(page.getByRole('menuitem', { name: 'Delete' })).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(page.getByRole('menuitem', { name: 'Rename' })).toBeFocused();

  await page.keyboard.press('Escape');
  await expect(page.getByRole('menu')).toBeHidden();
  await expect(dots(page, 'week1.pdf')).toBeFocused();
});

test('closes the menu when clicking elsewhere, and only one menu is open at a time', async ({ page }) => {
  await mockApi(page);
  await openSources(page);

  // a menu opens downward over the row below it, so reach the other trigger from the row above
  await row(page, 'week2.pdf').hover();
  await dots(page, 'week2.pdf').click();
  await expect(page.getByRole('menu')).toHaveCount(1);
  await row(page, 'week1.pdf').hover();
  await dots(page, 'week1.pdf').click();
  await expect(page.getByRole('menu')).toHaveCount(1);
  await expect(page.getByRole('menu')).toHaveAccessibleName('Actions for week1.pdf');
  await page.getByText('Your class sources, grouped by type.').click();
  await expect(page.getByRole('menu')).toBeHidden();
});

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 800 }, hasTouch: true, isMobile: true });

  test('the dots are always visible and are a full-size touch target', async ({ page }) => {
    await mockApi(page);
    await page.goto('/folders/3/classes/7');
    await page.getByRole('button', { name: 'Toggle sidebar' }).click();
    await page.getByRole('button', { name: 'View all sources' }).click();
    await expect(page.locator('.source-tree-row')).toHaveCount(2);

    await expect(dots(page, 'week1.pdf')).toHaveCSS('opacity', '1');
    const box = await dots(page, 'week1.pdf').boundingBox();
    expect(box!.width).toBeGreaterThanOrEqual(44);
    expect(box!.height).toBeGreaterThanOrEqual(44);

    await dots(page, 'week1.pdf').tap();
    await page.getByRole('menuitem', { name: 'Delete' }).tap();
    const dialog = await page.getByRole('alertdialog').boundingBox();
    expect(dialog!.x).toBeGreaterThanOrEqual(0);
    expect(dialog!.x + dialog!.width).toBeLessThanOrEqual(390);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(0);

    if (process.env.SHOTS_DIR) await page.screenshot({ path: `${process.env.SHOTS_DIR}/source-menu-390.png` });
  });
});

// Opt-in visual check: SHOTS_DIR=/some/dir npx playwright test source-menu -g screenshots
test('screenshots of the source menu on desktop', async ({ page }) => {
  test.skip(!process.env.SHOTS_DIR, 'set SHOTS_DIR to write screenshots');
  await mockApi(page);
  await page.setViewportSize({ width: 1280, height: 800 });
  await openSources(page);
  await row(page, 'week1.pdf').hover();
  await dots(page, 'week1.pdf').click();
  await page.screenshot({ path: `${process.env.SHOTS_DIR}/source-menu-1280.png`, clip: { x: 0, y: 300, width: 400, height: 420 } });
});
