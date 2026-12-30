import { expect, test, type Page } from '@playwright/test';

const authSession = {
  access_token: 'test-access-token', refresh_token: 'test-refresh-token', token_type: 'bearer',
  expires_in: 3600, expires_at: 4_102_444_800,
  user: { id: '00000000-0000-4000-8000-000000000001', aud: 'authenticated', role: 'authenticated', email: 'student@example.com', app_metadata: {}, user_metadata: {}, created_at: '2026-01-01T00:00:00Z' },
};

const folders = [
  { id: 3, name: 'Fall Semester', icon: null, created_at: '2026-01-01T00:00:00Z' },
  { id: 4, name: 'Databases Lab', icon: null, created_at: '2026-01-02T00:00:00Z' },
];
const classes = [
  { id: 7, name: 'Biology', folder_id: 3, exam_date: null, created_at: '2026-01-01T00:00:00Z' },
  { id: 8, name: 'Database Systems', folder_id: 3, exam_date: null, created_at: '2026-01-02T00:00:00Z' },
  { id: 9, name: 'Loose Class', folder_id: null, exam_date: null, created_at: '2026-01-03T00:00:00Z' },
];

test.beforeEach(async ({ page }) => {
  await page.addInitScript((session) => localStorage.setItem('sb-test-auth-token', JSON.stringify(session)), authSession);
  await page.route('**/auth/v1/**', (route) => route.fulfill({ json: { user: authSession.user } }));
  await page.route('**/api/folders', (route) => route.fulfill({ json: folders }));
  await page.route(/\/api\/folders\/\d+$/, (route) => route.fulfill({ json: folders[0] }));
  await page.route(/\/api\/classes(\?.*)?$/, (route) => route.fulfill({ json: classes }));
  await page.route(/\/api\/classes\/\d+$/, (route) => {
    const id = Number(route.request().url().split('/').pop());
    return route.fulfill({ json: classes.find((item) => item.id === id) });
  });
  await page.route('**/api/notes/class/*', (route) => route.fulfill({ json: [] }));
  await page.route('**/api/chat/sessions?classId=*', (route) => route.fulfill({ json: [
    { id: '30000000-0000-4000-8000-000000000001', class_id: 7, kind: 'general', title: null, study_plan: null, status: 'active', created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z' },
  ] }));
  await page.route(/\/api\/chat\/sessions\/[0-9a-f-]{36}\/messages$/, (route) => route.fulfill({ json: [] }));
  await page.route(/\/api\/assignments(\?.*)?$/, (route) => route.fulfill({ json: [] }));
  await page.route('**/api/study-sessions', (route) => route.fulfill({ json: [] }));
  await page.route('**/api/flashcards/**', (route) => route.fulfill({ json: [] }));
  await page.route('**/api/flashcards/class/*/sets', (route) => route.fulfill({ json: { sets: [] } }));
});

const search = (page: Page) => page.getByRole('combobox', { name: 'Search folders and classes' });
// The folders page has its own sort <select>, so options are scoped to the search results.
const results = (page: Page) => page.getByRole('listbox', { name: 'Search results' }).getByRole('option');

test.describe('global search', () => {
  test('finds folders and classes, folders first, and opens a class with Enter', async ({ page }) => {
    await page.goto('/folders');
    await search(page).fill('data');
    const options = results(page);
    await expect(options).toHaveCount(2);
    await expect(options.nth(0)).toContainText('Databases Lab');
    await expect(options.nth(0)).toContainText('Folder');
    await expect(options.nth(1)).toContainText('Database Systems');
    await expect(options.nth(1)).toContainText('Class in Fall Semester');
    await search(page).press('ArrowDown');
    await search(page).press('Enter');
    await expect(page).toHaveURL('/folders/3/classes/8');
  });

  test('arrow keys move the highlight, and the first result is already highlighted', async ({ page }) => {
    await page.goto('/folders');
    await search(page).fill('data');
    await expect(results(page).nth(0)).toHaveAttribute('aria-selected', 'true');
    await search(page).press('ArrowDown');
    await expect(results(page).nth(1)).toHaveAttribute('aria-selected', 'true');
    await search(page).press('ArrowDown');
    await expect(results(page).nth(0)).toHaveAttribute('aria-selected', 'true');
    await search(page).press('ArrowUp');
    await expect(results(page).nth(1)).toHaveAttribute('aria-selected', 'true');
  });

  test('Escape closes the list and clears the field', async ({ page }) => {
    await page.goto('/folders');
    await search(page).fill('bio');
    await expect(results(page)).toHaveCount(1);
    await search(page).press('Escape');
    await expect(page.getByRole('listbox')).toHaveCount(0);
    await expect(search(page)).toHaveValue('');
  });

  test('says so when nothing matches, and never lists a class that has no folder', async ({ page }) => {
    await page.goto('/folders');
    await search(page).fill('loose');
    await expect(page.getByText('No folders or classes match')).toBeVisible();
    await expect(results(page)).toHaveCount(0);
  });

  test('a click opens the folder', async ({ page }) => {
    await page.goto('/folders');
    await search(page).fill('fall');
    await page.getByRole('listbox', { name: 'Search results' }).getByRole('option', { name: /Fall Semester/ }).click();
    await expect(page).toHaveURL('/folders/3');
  });

  test('Ctrl+K focuses the field from anywhere in the app shell', async ({ page }) => {
    await page.goto('/productivity/timer');
    await page.keyboard.press('Control+K');
    await expect(search(page)).toBeFocused();
  });

  test('has no "ask AI" promise, and the grid no longer has a second, folder-only filter', async ({ page }) => {
    await page.goto('/folders');
    await expect(page.getByText(/ask ai/i)).toHaveCount(0);
    await expect(page.getByRole('textbox', { name: 'Search folders' })).toHaveCount(0);
    await expect(page.getByRole('combobox', { name: /search/i })).toHaveCount(1);
  });

  test('the class workspace search button opens the field and jumps to another class', async ({ page }) => {
    await page.goto('/folders/3/classes/7');
    await expect(page.getByText('Ready when you are')).toBeVisible();
    await page.getByRole('button', { name: 'Search folders and classes' }).click();
    await expect(search(page)).toBeFocused();
    await search(page).fill('systems');
    await page.getByRole('listbox', { name: 'Search results' }).getByRole('option', { name: /Database Systems/ }).click();
    await expect(page).toHaveURL('/folders/3/classes/8');
  });
});

test.describe('class view in the URL', () => {
  test('opening Flash Cards puts ?view= in the URL and survives a reload', async ({ page }) => {
    await page.goto('/folders/3/classes/7');
    await page.getByRole('button', { name: 'Flash Cards' }).click();
    await expect(page).toHaveURL('/folders/3/classes/7?view=flashcards');
    await expect(page.getByRole('heading', { name: 'Flash Cards' })).toBeVisible();
    await page.reload();
    await expect(page.getByRole('heading', { name: 'Flash Cards' })).toBeVisible();
  });

  test('Back from another page returns to the flash cards, not the chat', async ({ page }) => {
    await page.goto('/folders/3/classes/7');
    await page.getByRole('button', { name: 'Flash Cards' }).click();
    await page.getByRole('button', { name: 'Calendar' }).click();
    await expect(page).toHaveURL('/productivity/calendar');
    await page.goBack();
    await expect(page).toHaveURL('/folders/3/classes/7?view=flashcards');
    await expect(page.getByRole('heading', { name: 'Flash Cards' })).toBeVisible();
  });

  test('an unknown ?view= value falls back to the chat', async ({ page }) => {
    await page.goto('/folders/3/classes/7?view=nonsense');
    await expect(page.getByText('Ready when you are')).toBeVisible();
  });

  test('switching class drops the view', async ({ page }) => {
    await page.goto('/folders/3/classes/7?view=flashcards');
    await page.getByRole('button', { name: 'Biology' }).click();
    await page.getByRole('menuitem', { name: 'Database Systems' }).click();
    await expect(page).toHaveURL('/folders/3/classes/8');
  });
});

// Opt-in visual check: SHOTS_DIR=/some/dir npx playwright test navigation -g screenshots
test('screenshots of the search UI', async ({ page }) => {
  test.skip(!process.env.SHOTS_DIR, 'set SHOTS_DIR to write screenshots');
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/folders');
  await search(page).fill('data');
  await expect(results(page)).toHaveCount(2);
  await page.screenshot({ path: `${process.env.SHOTS_DIR}/search-bar-1280.png` });
  await page.goto('/folders/3/classes/7');
  await page.getByRole('button', { name: 'Search folders and classes' }).click();
  await search(page).fill('data');
  await expect(results(page)).toHaveCount(2);
  await page.screenshot({ path: `${process.env.SHOTS_DIR}/search-class-1280.png` });
  await page.setViewportSize({ width: 390, height: 800 });
  await page.goto('/folders');
  await search(page).fill('data');
  await expect(results(page)).toHaveCount(2);
  await page.screenshot({ path: `${process.env.SHOTS_DIR}/search-bar-390.png` });
});
