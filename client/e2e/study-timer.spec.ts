import { expect, Page, test } from '@playwright/test';

const authSession = {
  access_token: 'test-access-token', refresh_token: 'test-refresh-token', token_type: 'bearer',
  expires_in: 3600, expires_at: 4_102_444_800,
  user: { id: '00000000-0000-4000-8000-000000000001', aud: 'authenticated', role: 'authenticated', email: 'student@example.com', app_metadata: {}, user_metadata: {}, created_at: '2026-01-01T00:00:00Z' },
};

const classes = [
  { id: 7, name: 'Biology', folder_id: 3, exam_date: null, created_at: '2026-01-01T00:00:00Z' },
  { id: 8, name: 'Databases', folder_id: 3, exam_date: null, created_at: '2026-01-02T00:00:00Z' },
];

// "now" is Monday 2026-12-07 12:00 local. Times are built from local strings so the tests hold in any timezone.
const NOW = '2026-12-07T12:00:00';
const at = (local: string) => new Date(local).toISOString();

// clock.install keeps the fake clock running in real time. Freezing it at NOW after the page loads means
// time only moves when a test calls runFor, so the clock readings below cannot drift by a second.
async function pinClock(page: Page) {
  await page.clock.install({ time: new Date(new Date(NOW).getTime() - 60_000) });
}
async function freezeClock(page: Page) {
  await page.clock.pauseAt(new Date(NOW));
}

interface Row { id: number; class_id: number | null; started_at: string; ended_at: string | null; paused_at: string | null; paused_ms: number }
const session = (id: number, classId: number | null, start: string, end: string | null, extra: Partial<Row> = {}): Row => (
  { id, class_id: classId, started_at: at(start), ended_at: end ? at(end) : null, paused_at: null, paused_ms: 0, ...extra }
);

// A stateful stand-in for the API, so start / pause / resume / stop / reload behave like the real thing.
// It stamps times from the browser's own (pinned) clock, the way the real server stamps them from its clock.
async function stubApi(page: Page, initial: Row[]) {
  const rows = [...initial];
  let nextId = 100;
  const browserNow = () => page.evaluate(() => Date.now());
  const idOf = (url: string) => Number(url.match(/study-sessions\/(\d+)/)![1]);
  await page.addInitScript((value) => localStorage.setItem('sb-test-auth-token', JSON.stringify(value)), authSession);
  await page.route('**/auth/v1/**', (route) => route.fulfill({ json: { user: authSession.user } }));
  await page.route('**/api/classes', (route) => route.fulfill({ json: classes }));
  await page.route('**/api/study-sessions', (route) => route.fulfill({ json: [...rows].sort((a, b) => b.started_at.localeCompare(a.started_at)) }));
  await page.route('**/api/study-sessions/start', async (route) => {
    const body = route.request().postDataJSON() ?? {};
    const row: Row = { id: nextId++, class_id: body.classId ?? null, started_at: new Date(await browserNow()).toISOString(), ended_at: null, paused_at: null, paused_ms: 0 };
    rows.push(row);
    return route.fulfill({ status: 201, json: row });
  });
  await page.route(/\/api\/study-sessions\/\d+\/pause$/, async (route) => {
    const row = rows.find((item) => item.id === idOf(route.request().url()))!;
    row.paused_at ??= new Date(await browserNow()).toISOString();
    return route.fulfill({ json: row });
  });
  await page.route(/\/api\/study-sessions\/\d+\/resume$/, async (route) => {
    const row = rows.find((item) => item.id === idOf(route.request().url()))!;
    if (row.paused_at) {
      row.paused_ms += (await browserNow()) - Date.parse(row.paused_at);
      row.paused_at = null;
    }
    return route.fulfill({ json: row });
  });
  await page.route(/\/api\/study-sessions\/\d+\/stop$/, async (route) => {
    const row = rows.find((item) => item.id === idOf(route.request().url()))!;
    row.ended_at = row.paused_at ?? new Date(await browserNow()).toISOString();   // a paused session ends where the pause began
    row.paused_at = null;
    return route.fulfill({ json: row });
  });
  await page.route(/\/api\/study-sessions\/\d+$/, (route) => {
    const id = Number(route.request().url().split('/').pop());
    rows.splice(rows.findIndex((item) => item.id === id), 1);
    return route.fulfill({ json: { message: 'Study session deleted successfully' } });
  });
  return rows;
}

test('shows an idle clock, the totals, and recent sessions', async ({ page }) => {
  await page.clock.setFixedTime(new Date(NOW));
  await stubApi(page, [
    session(1, 7, '2026-12-07T09:00:00', '2026-12-07T10:00:00'),   // today, 1h
    session(2, null, '2026-12-06T10:00:00', '2026-12-06T10:30:00'), // Sunday, this week
    session(3, 8, '2026-11-30T10:00:00', '2026-11-30T11:00:00'),    // last week, not counted
  ]);
  await page.goto('/productivity/timer');

  await expect(page.getByRole('timer')).toHaveText('00:00');
  await expect(page.getByRole('button', { name: 'Start' })).toBeEnabled();
  await expect(page.getByLabel('Time studied').getByText('1h 00m')).toBeVisible();
  await expect(page.getByLabel('Time studied').getByText('1h 30m')).toBeVisible();

  const recent = page.getByRole('region', { name: 'Recent sessions' });
  await expect(recent.getByRole('listitem')).toHaveCount(3);
  await expect(recent.getByRole('listitem').first()).toContainText('Biology');
  await expect(recent.getByRole('listitem').nth(1)).toContainText('No class');
});

test('splits a session that runs past midnight between the two days', async ({ page }) => {
  await page.clock.setFixedTime(new Date(NOW));
  await stubApi(page, [session(1, null, '2026-12-06T23:30:00', '2026-12-07T00:30:00')]);
  await page.goto('/productivity/timer');

  const totals = page.getByLabel('Time studied');
  await expect(totals.locator('div', { hasText: 'Today' }).getByText('30m')).toBeVisible();
  await expect(totals.locator('div', { hasText: 'This week' }).getByText('1h 00m')).toBeVisible();
});

test('starts with a class, counts up, and saves the session on stop', async ({ page }) => {
  await pinClock(page);
  await stubApi(page, []);
  await page.goto('/productivity/timer');
  await freezeClock(page);

  await page.getByLabel('Class (optional)').selectOption('7');
  await page.getByRole('button', { name: 'Start' }).click();
  await expect(page.getByRole('button', { name: 'Stop' })).toBeVisible();
  await expect(page.getByLabel('Class (optional)')).toBeDisabled();

  await page.clock.runFor(65_000);
  await expect(page.getByRole('timer')).toHaveText('01:05');

  await page.getByRole('button', { name: 'Stop' }).click();
  await expect(page.getByRole('button', { name: 'Start' })).toBeVisible();
  await expect(page.getByRole('timer')).toHaveText('00:00');
  const recent = page.getByRole('region', { name: 'Recent sessions' });
  await expect(recent.getByRole('listitem')).toHaveCount(1);
  await expect(recent.getByRole('listitem')).toContainText('Biology');
  await expect(recent.getByRole('listitem')).toContainText('1m');
});

test('picks a running session back up after a reload', async ({ page }) => {
  await page.clock.setFixedTime(new Date(NOW));
  await stubApi(page, [session(5, 8, '2026-12-07T10:55:00', null)]);
  await page.goto('/productivity/timer');

  await expect(page.getByRole('timer')).toHaveText('1:05:00');
  await expect(page.getByRole('button', { name: 'Stop' })).toBeVisible();
  await expect(page.getByLabel('Class (optional)')).toHaveValue('8');
  await expect(page.getByLabel('Class (optional)')).toBeDisabled();
});

test('shows the session another tab already started when the server says 409', async ({ page }) => {
  await page.clock.setFixedTime(new Date(NOW));
  const rows = await stubApi(page, []);
  await page.route('**/api/study-sessions/start', async (route) => {
    rows.push(session(9, null, '2026-12-07T11:30:00', null));   // the other tab's session lands first
    await route.fulfill({ status: 409, json: { error: 'A study session is already running' } });
  });
  await page.goto('/productivity/timer');

  await page.getByRole('button', { name: 'Start' }).click();
  await expect(page.getByRole('alert')).toContainText('already running in another tab');
  await expect(page.getByRole('timer')).toHaveText('30:00');
  await expect(page.getByRole('button', { name: 'Stop' })).toBeVisible();
});

test('says so and stays idle when starting fails', async ({ page }) => {
  await page.clock.setFixedTime(new Date(NOW));
  await stubApi(page, []);
  await page.route('**/api/study-sessions/start', (route) => route.fulfill({ status: 500, json: { error: 'Failed to start study session' } }));
  await page.goto('/productivity/timer');

  await page.getByRole('button', { name: 'Start' }).click();
  await expect(page.getByRole('alert')).toContainText('Could not start the timer');
  await expect(page.getByRole('button', { name: 'Start' })).toBeEnabled();
});

test('deletes a past session', async ({ page }) => {
  await page.clock.setFixedTime(new Date(NOW));
  const rows = await stubApi(page, [session(1, 7, '2026-12-07T09:00:00', '2026-12-07T10:00:00')]);
  await page.goto('/productivity/timer');

  await page.getByRole('button', { name: /Delete session from/ }).click();
  await expect(page.getByText('No sessions yet.')).toBeVisible();
  expect(rows).toHaveLength(0);
});

test('pauses and resumes, and the paused minutes are not counted', async ({ page }) => {
  await pinClock(page);
  await stubApi(page, []);
  await page.goto('/productivity/timer');
  await freezeClock(page);

  await page.getByRole('button', { name: 'Start' }).click();
  await page.clock.runFor(65_000);
  await expect(page.getByRole('timer')).toHaveText('01:05');

  await page.getByRole('button', { name: 'Pause' }).click();
  await expect(page.getByText('Paused', { exact: true })).toBeVisible();
  await expect(page.getByRole('timer', { name: 'Session paused' })).toHaveText('01:05');
  await page.clock.runFor(600_000);
  await expect(page.getByRole('timer')).toHaveText('01:05');   // ten minutes of break did not move it

  await page.getByRole('button', { name: 'Resume' }).click();
  await expect(page.getByText('Paused', { exact: true })).toHaveCount(0);
  await page.clock.runFor(10_000);
  await expect(page.getByRole('timer')).toHaveText('01:15');
});

test('stopping while paused saves the time up to the pause', async ({ page }) => {
  await pinClock(page);
  await stubApi(page, []);
  await page.goto('/productivity/timer');
  await freezeClock(page);

  await page.getByRole('button', { name: 'Start' }).click();
  await page.clock.runFor(120_000);
  await page.getByRole('button', { name: 'Pause' }).click();
  await page.clock.runFor(900_000);
  await page.getByRole('button', { name: 'Stop' }).click();

  const recent = page.getByRole('region', { name: 'Recent sessions' });
  await expect(recent.getByRole('listitem')).toContainText('2m');   // not 17m
});

test('shows a paused session as paused after a reload', async ({ page }) => {
  await page.clock.setFixedTime(new Date(NOW));
  await stubApi(page, [session(5, null, '2026-12-07T11:00:00', null, { paused_at: at('2026-12-07T11:20:00'), paused_ms: 5 * 60_000 })]);
  await page.goto('/productivity/timer');

  await expect(page.getByRole('timer', { name: 'Session paused' })).toHaveText('15:00');   // 20 minutes on the clock, 5 of them an earlier pause
  await expect(page.getByRole('button', { name: 'Resume' })).toBeVisible();
});

async function stubClassWorkspace(page: Page) {
  await page.route('**/api/classes/7', (route) => route.fulfill({ json: classes[0] }));
  await page.route('**/api/notes/class/7', (route) => route.fulfill({ json: [] }));
  await page.route('**/api/chat/sessions?classId=7', (route) => route.fulfill({ json: [
    { id: '10000000-0000-4000-8000-000000000002', class_id: 7, kind: 'general', title: null, study_plan: null, status: 'active', created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z' },
  ] }));
  await page.route('**/api/chat/sessions/10000000-0000-4000-8000-000000000002/messages', (route) => route.fulfill({ json: [] }));
}

test('runs the timer from a popup inside the class without leaving it', async ({ page }) => {
  await pinClock(page);
  await stubApi(page, []);
  await stubClassWorkspace(page);
  await page.goto('/folders/3/classes/7');
  await freezeClock(page);

  await page.getByRole('button', { name: /Study Timer/ }).click();
  const popup = page.getByRole('group', { name: 'Study timer' });
  await expect(popup.getByText('For Biology')).toBeVisible();

  await popup.getByRole('button', { name: 'Start' }).click();
  await expect(popup.getByText('Studying Biology')).toBeVisible();
  await page.clock.runFor(45_000);
  await expect(popup.getByRole('timer')).toHaveText('00:45');
  await expect(page.getByRole('button', { name: /Study Timer/ })).toContainText('00:45');   // visible on the button too

  await popup.getByRole('button', { name: 'Pause' }).click();
  await expect(popup.getByRole('timer', { name: 'Session paused' })).toBeVisible();
  await popup.getByRole('button', { name: 'Resume' }).click();
  await popup.getByRole('button', { name: 'Stop' }).click();
  await expect(popup.getByRole('button', { name: 'Start' })).toBeVisible();
  await expect(page).toHaveURL(/\/folders\/3\/classes\/7$/);

  await page.keyboard.press('Escape');
  await expect(popup).toHaveCount(0);
});

test('the popup and the timer page show the same running session, and Back returns to the class', async ({ page }) => {
  await pinClock(page);
  await stubApi(page, []);
  await stubClassWorkspace(page);
  await page.goto('/folders/3/classes/7');
  await freezeClock(page);

  await page.getByRole('button', { name: /Study Timer/ }).click();
  await page.getByRole('group', { name: 'Study timer' }).getByRole('button', { name: 'Start' }).click();
  await page.clock.runFor(30_000);

  await page.getByRole('link', { name: 'Open timer page' }).click();
  await expect(page).toHaveURL(/\/productivity\/timer$/);
  await expect(page.getByRole('timer')).toHaveText('00:30');
  await expect(page.getByLabel('Class (optional)')).toHaveValue('7');
  await expect(page.getByLabel('Class (optional)')).toBeDisabled();

  await page.getByRole('button', { name: 'Back' }).click();
  await expect(page).toHaveURL(/\/folders\/3\/classes\/7$/);
});
