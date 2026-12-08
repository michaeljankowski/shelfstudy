import { expect, test, type Page } from '@playwright/test';

const authSession = {
  access_token: 'test-access-token', refresh_token: 'test-refresh-token', token_type: 'bearer',
  expires_in: 3600, expires_at: 4_102_444_800,
  user: { id: '00000000-0000-4000-8000-000000000001', aud: 'authenticated', role: 'authenticated', email: 'student@example.com', app_metadata: {}, user_metadata: {}, created_at: '2026-01-01T00:00:00Z' },
};

const folders = [
  { id: 3, name: 'Fall Semester', icon: null, created_at: '2026-01-01T00:00:00Z' },
  { id: 4, name: 'Spring Semester', icon: null, created_at: '2026-01-02T00:00:00Z' },
];
const classes = [
  { id: 7, name: 'Biology', folder_id: 3, created_at: '2026-01-01T00:00:00Z' },
  { id: 8, name: 'Databases', folder_id: 3, created_at: '2026-01-02T00:00:00Z' },
  { id: 9, name: 'Chemistry', folder_id: 4, created_at: '2026-01-03T00:00:00Z' },
];

type Row = { id: number; class_id: number; title: string; due_date: string; done: boolean; created_at: string };
let rows: Row[] = [];
let nextId = 10;

// A small in-memory stand-in for /api/assignments, so a change made on one page is visible on the next.
async function stubAssignments(page: Page) {
  await page.route(/\/api\/assignments(\?.*)?$/, async (route) => {
    const request = route.request();
    if (request.method() === 'POST') {
      const body = request.postDataJSON() as { classId: number; title: string; dueDate: string };
      const row = { id: nextId++, class_id: body.classId, title: body.title, due_date: body.dueDate, done: false, created_at: '2026-12-06T00:00:00Z' };
      rows.push(row);
      return route.fulfill({ status: 201, json: row });
    }
    const classId = new URL(request.url()).searchParams.get('classId');
    return route.fulfill({ json: rows.filter((row) => classId === null || row.class_id === Number(classId)) });
  });
  await page.route(/\/api\/assignments\/\d+$/, async (route) => {
    const request = route.request();
    const id = Number(request.url().split('/').pop());
    if (request.method() === 'DELETE') {
      rows = rows.filter((row) => row.id !== id);
      return route.fulfill({ json: { message: 'Assignment deleted successfully' } });
    }
    const row = rows.find((item) => item.id === id)!;
    const body = request.postDataJSON() as { done?: boolean };
    if (body.done !== undefined) row.done = body.done;
    return route.fulfill({ json: row });
  });
}

test.beforeEach(async ({ page }) => {
  rows = [
    { id: 1, class_id: 7, title: 'Lab report', due_date: '2099-01-10', done: false, created_at: '2026-12-01T00:00:00Z' },
    { id: 2, class_id: 8, title: 'ER diagram', due_date: '2099-01-05', done: false, created_at: '2026-12-01T00:00:00Z' },
    { id: 3, class_id: 9, title: 'Titration write-up', due_date: '2020-01-01', done: false, created_at: '2026-12-01T00:00:00Z' },
  ];
  nextId = 10;

  await page.addInitScript((session) => localStorage.setItem('sb-test-auth-token', JSON.stringify(session)), authSession);
  await page.route('**/auth/v1/**', (route) => route.fulfill({ json: { user: authSession.user } }));
  await page.route('**/api/folders', (route) => route.fulfill({ json: folders }));
  await page.route('**/api/folders/3', (route) => route.fulfill({ json: folders[0] }));
  await page.route('**/api/classes', (route) => route.fulfill({ json: classes }));
  await page.route('**/api/classes/7', (route) => route.fulfill({ json: classes[0] }));
  await page.route('**/api/notes/class/7', (route) => route.fulfill({ json: [] }));
  await page.route('**/api/chat/sessions?classId=7', (route) => route.fulfill({ json: [
    { id: '10000000-0000-4000-8000-000000000002', class_id: 7, kind: 'general', title: null, study_plan: null, status: 'active', created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z' },
  ] }));
  await page.route('**/api/chat/sessions/10000000-0000-4000-8000-000000000002/messages', (route) => route.fulfill({ json: [] }));
  await stubAssignments(page);
});

test('an assignment added in a class shows up on the folder page and the all-assignments page', async ({ page }) => {
  await page.goto('/folders/3/classes/7');
  await page.getByRole('button', { name: 'Assignments' }).click();
  await expect(page.getByRole('heading', { name: 'Biology assignments' })).toBeVisible();
  await expect(page.getByText('Lab report')).toBeVisible();
  await expect(page.getByText('ER diagram')).toHaveCount(0);   // that class only

  await page.getByLabel('Assignment name').fill('Quiz prep');
  await page.getByLabel('Due date').fill('2099-02-01');
  const created = page.waitForRequest((request) => request.method() === 'POST' && request.url().endsWith('/api/assignments'));
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  expect((await created).postDataJSON()).toEqual({ classId: 7, title: 'Quiz prep', dueDate: '2099-02-01' });
  await expect(page.getByRole('checkbox', { name: 'Quiz prep' })).toBeVisible();

  await page.goto('/folders/3');
  const folderList = page.getByRole('region', { name: 'Assignments in this folder' });
  await expect(folderList.getByRole('checkbox', { name: 'Quiz prep' })).toBeVisible();
  await expect(folderList.getByRole('checkbox', { name: 'ER diagram' })).toBeVisible();
  await expect(folderList.getByRole('checkbox', { name: 'Titration write-up' })).toHaveCount(0);   // a class in another folder

  await page.goto('/productivity/assignments');
  for (const name of ['Quiz prep', 'ER diagram', 'Lab report', 'Titration write-up']) {
    await expect(page.getByRole('checkbox', { name })).toBeVisible();
  }
});

test('sorts by class on a folder page and by folder on the all-assignments page', async ({ page }) => {
  const groupTitles = page.locator('.assignments-group-title');   // the class cards on a folder page are h3s too

  await page.goto('/folders/3');
  await page.getByLabel('Sort by').selectOption('class');
  await expect(groupTitles).toHaveText(['Biology', 'Databases']);

  await page.goto('/productivity/assignments');
  await page.getByLabel('Sort by').selectOption('folder');
  await expect(groupTitles).toHaveText(['Fall Semester', 'Spring Semester']);
});

test('lists the soonest due date first and flags overdue work', async ({ page }) => {
  await page.goto('/productivity/assignments');
  const titles = page.locator('.assignment-title');
  await expect(titles).toHaveText(['Titration write-up', 'ER diagram', 'Lab report']);
  await expect(page.getByText('Overdue · Jan 1, 2020')).toBeVisible();
});

test('checks off, hides completed and deletes an assignment', async ({ page }) => {
  await page.goto('/folders/3/classes/7');
  await page.getByRole('button', { name: 'Assignments' }).click();

  await page.getByRole('checkbox', { name: 'Lab report' }).check();
  await expect(page.getByText('0 open')).toBeVisible();
  await page.reload();
  await page.getByRole('button', { name: 'Assignments' }).click();
  await expect(page.getByRole('checkbox', { name: 'Lab report' })).toBeChecked();   // saved, not just local state

  await page.getByLabel('Hide completed').check();
  await expect(page.getByRole('checkbox', { name: 'Lab report' })).toHaveCount(0);
  await page.getByLabel('Hide completed').uncheck();

  await page.getByRole('button', { name: 'Delete Lab report' }).click();
  await expect(page.getByRole('checkbox', { name: 'Lab report' })).toHaveCount(0);
  expect(rows.some((row) => row.title === 'Lab report')).toBe(false);
});

test('puts the checkbox back and says so when saving fails', async ({ page }) => {
  await page.route(/\/api\/assignments\/1$/, (route) => route.fulfill({ status: 500, json: { error: 'Failed to update assignment' } }));
  await page.goto('/folders/3/classes/7');
  await page.getByRole('button', { name: 'Assignments' }).click();

  // click, not check(): check() fails if the box has already reverted by the time it looks, which a fast 500 makes likely
  await page.getByRole('checkbox', { name: 'Lab report' }).click();
  await expect(page.getByRole('alert')).toContainText('Could not update that assignment');
  await expect(page.getByRole('checkbox', { name: 'Lab report' })).not.toBeChecked();
});
