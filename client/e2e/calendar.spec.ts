import { expect, test } from '@playwright/test';

const authSession = {
  access_token: 'test-access-token', refresh_token: 'test-refresh-token', token_type: 'bearer',
  expires_in: 3600, expires_at: 4_102_444_800,
  user: { id: '00000000-0000-4000-8000-000000000001', aud: 'authenticated', role: 'authenticated', email: 'student@example.com', app_metadata: {}, user_metadata: {}, created_at: '2026-01-01T00:00:00Z' },
};

const classes = [
  { id: 7, name: 'Biology', folder_id: 3, exam_date: '2026-12-15', created_at: '2026-01-01T00:00:00Z' },
  { id: 8, name: 'Databases', folder_id: 3, exam_date: null, created_at: '2026-01-02T00:00:00Z' },
];
const assignment = (id: number, classId: number, title: string, due: string, done = false) => ({ id, class_id: classId, title, due_date: due, done, created_at: '2026-12-01T00:00:00Z' });

test.beforeEach(async ({ page }) => {
  // "today" is Monday 2026-12-07 for every test unless one overrides it
  await page.clock.setFixedTime(new Date('2026-12-07T12:00:00'));
  await page.addInitScript((session) => localStorage.setItem('sb-test-auth-token', JSON.stringify(session)), authSession);
  await page.route('**/auth/v1/**', (route) => route.fulfill({ json: { user: authSession.user } }));
  await page.route('**/api/classes', (route) => route.fulfill({ json: classes }));
  await page.route(/\/api\/assignments(\?.*)?$/, (route) => route.fulfill({ json: [
    assignment(1, 7, 'Lab report', '2026-12-10'),
    assignment(2, 8, 'ER diagram', '2026-12-10', true),
    assignment(3, 8, 'Homework 2', '2026-12-01'),
    assignment(4, 7, 'Quiz prep', '2026-12-20'),
    assignment(5, 8, 'Reading', '2026-12-20'),
    assignment(6, 7, 'Flashcards', '2026-12-20'),
  ] }));
});

test('lays out December 2026 with the 1st on a Tuesday and marks today', async ({ page }) => {
  await page.goto('/productivity/calendar');
  await expect(page.getByRole('heading', { name: 'December 2026', level: 1 })).toBeVisible();
  await expect(page.locator('tbody tr').first().locator('td').nth(2)).toHaveAttribute('data-date', '2026-12-01');
  await expect(page.locator('td[data-in-month="true"]')).toHaveCount(31);
  await expect(page.locator('tbody tr')).toHaveCount(6);
  await expect(page.locator('[data-date="2026-12-07"] button')).toHaveAttribute('aria-current', 'date');
});

test('gets February in a leap year right', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2028-02-10T12:00:00'));
  await page.goto('/productivity/calendar');
  await expect(page.getByRole('heading', { name: 'February 2028', level: 1 })).toBeVisible();
  await expect(page.locator('td[data-in-month="true"]')).toHaveCount(29);
  await expect(page.locator('[data-date="2028-02-29"]')).toHaveAttribute('data-in-month', 'true');
  await expect(page.locator('[data-date="2028-03-01"]')).toHaveAttribute('data-in-month', 'false');
});

test('shows assignments and the exam on their days, and lists them with links to the class', async ({ page }) => {
  await page.goto('/productivity/calendar');
  const tenth = page.locator('[data-date="2026-12-10"]');
  await expect(tenth).toContainText('Lab report');
  await expect(tenth.locator('.calendar-pill.done')).toHaveText('ER diagram');
  await expect(page.locator('[data-date="2026-12-15"]')).toContainText('Exam · Biology');

  await tenth.getByRole('button').click();
  await expect(page.getByRole('heading', { name: 'December 10, 2026', level: 2 })).toBeVisible();
  const detail = page.getByRole('region', { name: 'December 10, 2026' });
  await expect(detail.getByText('Lab report')).toBeVisible();
  await expect(detail.getByRole('link', { name: 'Biology' })).toHaveAttribute('href', '/folders/3/classes/7');
  await expect(detail.getByText('Done')).toBeVisible();

  await page.locator('[data-date="2026-12-15"]').getByRole('button').click();
  const examDetail = page.getByRole('region', { name: 'December 15, 2026' });
  await expect(examDetail.getByText('Exam', { exact: true })).toBeVisible();
  await expect(examDetail.getByRole('link', { name: 'Open class' })).toHaveAttribute('href', '/folders/3/classes/7');
});

test('flags overdue work and says when a day is empty', async ({ page }) => {
  await page.goto('/productivity/calendar');
  await page.locator('[data-date="2026-12-01"]').getByRole('button').click();
  const detail = page.getByRole('region', { name: 'December 1, 2026' });
  await expect(detail.getByText('Homework 2')).toBeVisible();
  await expect(detail.getByText('Overdue', { exact: true })).toBeVisible();

  await page.locator('[data-date="2026-12-02"]').getByRole('button').click();
  await expect(page.getByText('Nothing due on this day.')).toBeVisible();
});

test('collapses a busy day to two entries and a count', async ({ page }) => {
  await page.goto('/productivity/calendar');
  const twentieth = page.locator('[data-date="2026-12-20"]');
  await expect(twentieth.locator('.calendar-pill')).toHaveCount(2);
  await expect(twentieth).toContainText('+1 more');
  await expect(twentieth.getByRole('button')).toHaveAccessibleName('December 20, 2026, 3 items');
});

test('moves between months and returns to today', async ({ page }) => {
  await page.goto('/productivity/calendar');
  await page.getByRole('button', { name: 'Next month' }).click();
  await expect(page.getByRole('heading', { name: 'January 2027', level: 1 })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'January 1, 2027', level: 2 })).toBeVisible();
  await expect(page.locator('td[data-in-month="true"]')).toHaveCount(31);

  await page.getByRole('button', { name: 'Previous month' }).click();
  await page.getByRole('button', { name: 'Previous month' }).click();
  await expect(page.getByRole('heading', { name: 'November 2026', level: 1 })).toBeVisible();
  await expect(page.locator('td[data-in-month="true"]')).toHaveCount(30);

  await page.getByRole('button', { name: 'Today' }).click();
  await expect(page.getByRole('heading', { name: 'December 2026', level: 1 })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'December 7, 2026', level: 2 })).toBeVisible();
});

test('opens from the class sidebar', async ({ page }) => {
  await page.route('**/api/classes/7', (route) => route.fulfill({ json: classes[0] }));
  await page.route('**/api/notes/class/7', (route) => route.fulfill({ json: [] }));
  await page.route('**/api/chat/sessions?classId=7', (route) => route.fulfill({ json: [
    { id: '10000000-0000-4000-8000-000000000002', class_id: 7, kind: 'general', title: null, study_plan: null, status: 'active', created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z' },
  ] }));
  await page.route('**/api/chat/sessions/10000000-0000-4000-8000-000000000002/messages', (route) => route.fulfill({ json: [] }));
  await page.goto('/folders/3/classes/7');
  await page.getByRole('button', { name: 'Calendar' }).click();
  await expect(page).toHaveURL(/\/productivity\/calendar$/);
  await expect(page.getByRole('heading', { name: 'December 2026', level: 1 })).toBeVisible();
});

test('goes back to the class it was opened from', async ({ page }) => {
  await page.route('**/api/classes/7', (route) => route.fulfill({ json: classes[0] }));
  await page.route('**/api/notes/class/7', (route) => route.fulfill({ json: [] }));
  await page.route('**/api/chat/sessions?classId=7', (route) => route.fulfill({ json: [
    { id: '10000000-0000-4000-8000-000000000002', class_id: 7, kind: 'general', title: null, study_plan: null, status: 'active', created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z' },
  ] }));
  await page.route('**/api/chat/sessions/10000000-0000-4000-8000-000000000002/messages', (route) => route.fulfill({ json: [] }));
  await page.goto('/folders/3/classes/7');
  await page.getByRole('button', { name: 'Calendar' }).click();
  await page.getByRole('button', { name: 'Back' }).click();
  await expect(page).toHaveURL(/\/folders\/3\/classes\/7$/);
});

test('goes back to the folder it was opened from', async ({ page }) => {
  await page.route('**/api/folders', (route) => route.fulfill({ json: [{ id: 3, name: 'Fall Semester', icon: null, created_at: '2026-01-01T00:00:00Z' }] }));
  await page.route('**/api/folders/3', (route) => route.fulfill({ json: { id: 3, name: 'Fall Semester', icon: null, created_at: '2026-01-01T00:00:00Z' } }));
  await page.goto('/folders/3');
  await page.getByRole('link', { name: 'Calendar' }).first().click();
  await expect(page).toHaveURL(/\/productivity\/calendar$/);
  await page.getByRole('button', { name: 'Back' }).click();
  await expect(page).toHaveURL(/\/folders\/3$/);
});

test('opened directly, the back button leads to My Folders', async ({ page }) => {
  await page.route('**/api/folders', (route) => route.fulfill({ json: [] }));
  await page.goto('/productivity/calendar');
  await page.getByRole('button', { name: 'My Folders' }).click();
  await expect(page).toHaveURL(/\/folders$/);
});
