import { expect, test, type Page } from '@playwright/test';

const authSession = {
  access_token: 'test-access-token', refresh_token: 'test-refresh-token', token_type: 'bearer',
  expires_in: 3600, expires_at: 4_102_444_800,
  user: { id: '00000000-0000-4000-8000-000000000001', aud: 'authenticated', role: 'authenticated', email: 'student@example.com', app_metadata: {}, user_metadata: {}, created_at: '2026-01-01T00:00:00Z' },
};

const JOINS = '20000000-0000-4000-8000-000000000001';
const INDEXES = '20000000-0000-4000-8000-000000000002';
const CREATED = '20000000-0000-4000-8000-000000000003';

type Session = { id: string; class_id: number; kind: 'general' | 'study_plan'; title: string | null; study_plan: null | { outline: string; instructions: string }; status: 'active' | 'paused' | 'archived'; created_at: string; updated_at: string };
const general = (id: string, title: string | null, updated: string): Session => ({ id, class_id: 7, kind: 'general', title, study_plan: null, status: 'active', created_at: '2026-01-01T00:00:00Z', updated_at: updated });

const transcripts: Record<string, { id: number; role: 'user' | 'assistant'; content: string }[]> = {
  [JOINS]: [{ id: 1, role: 'user', content: 'What is a join?' }, { id: 2, role: 'assistant', content: 'A join combines rows from two tables.' }],
  [INDEXES]: [{ id: 3, role: 'user', content: 'Explain B-trees' }, { id: 4, role: 'assistant', content: 'A B-tree keeps keys sorted for fast lookup.' }],
  [CREATED]: [],
};

async function mockApi(page: Page, initial: Session[], opts: { chatDelayMs?: number } = {}) {
  let sessions = initial.map((s) => ({ ...s }));
  const patches: { id: string; status?: string }[] = [];
  const creates: unknown[] = [];

  await page.addInitScript((session) => localStorage.setItem('sb-test-auth-token', JSON.stringify(session)), authSession);
  await page.route('**/auth/v1/**', (route) => route.fulfill({ json: { user: authSession.user } }));
  await page.route('**/api/classes/7', (route) => route.fulfill({ json: { id: 7, name: 'Databases', folder_id: 3, created_at: '2026-01-01T00:00:00Z' } }));
  await page.route('**/api/classes', (route) => route.fulfill({ json: [{ id: 7, name: 'Databases', folder_id: 3, created_at: '2026-01-01T00:00:00Z' }] }));
  await page.route('**/api/notes/class/7', (route) => route.fulfill({ json: [] }));

  await page.route('**/api/chat/sessions?classId=7', (route) => route.fulfill({ json: sessions.filter((s) => s.status !== 'archived') }));
  await page.route('**/api/chat/sessions', async (route) => {
    const body = route.request().postDataJSON();
    creates.push(body);
    const created = general(CREATED, null, '2026-01-05T00:00:00Z');
    sessions = [created, ...sessions];
    await route.fulfill({ status: 201, json: created });
  });
  await page.route(/\/api\/chat\/sessions\/[0-9a-f-]{36}\/messages$/, (route) => {
    const id = route.request().url().match(/sessions\/([0-9a-f-]{36})\/messages/)![1];
    return route.fulfill({ json: (transcripts[id] ?? []).map((m) => ({ ...m, session_id: id, created_at: '2026-01-02T00:00:00Z' })) });
  });
  await page.route(/\/api\/chat\/sessions\/[0-9a-f-]{36}$/, async (route) => {
    const id = route.request().url().split('/').pop()!;
    const body = route.request().postDataJSON() as { status?: Session['status'] };
    patches.push({ id, status: body.status });
    sessions = sessions.map((s) => (s.id === id ? { ...s, status: body.status ?? s.status } : s));
    await route.fulfill({ json: sessions.find((s) => s.id === id) });
  });
  await page.route('**/api/chat', async (route) => {
    const body = route.request().postDataJSON() as { sessionId: string; message: string };
    if (opts.chatDelayMs) await new Promise((resolve) => setTimeout(resolve, opts.chatDelayMs));
    sessions = sessions.map((s) => (s.id === body.sessionId && !s.title ? { ...s, title: body.message.slice(0, 60) } : s));
    await route.fulfill({ json: { reply: 'SLOW-REPLY-FOR-JOINS', sessionId: body.sessionId, message: { id: 99, role: 'assistant', content: 'SLOW-REPLY-FOR-JOINS' } } });
  });

  return { patches, creates };
}

const twoChats = [general(JOINS, 'What is a join?', '2026-01-03T00:00:00Z'), general(INDEXES, 'Explain B-trees', '2026-01-02T00:00:00Z')];

test('opens the most recent chat and lists the others in the picker', async ({ page }) => {
  await mockApi(page, twoChats);
  await page.goto('/folders/3/classes/7');
  await expect(page.getByText('A join combines rows from two tables.')).toBeVisible();
  await page.locator('.conversation-current').click();
  await expect(page.locator('.conversation-row', { hasText: 'Explain B-trees' })).toBeVisible();
});

test('switching chats loads that chat transcript only', async ({ page }) => {
  await mockApi(page, twoChats);
  await page.goto('/folders/3/classes/7');
  await page.locator('.conversation-current').click();
  await page.locator('.conversation-row', { hasText: 'Explain B-trees' }).click();
  await expect(page.getByText('A B-tree keeps keys sorted for fast lookup.')).toBeVisible();
  await expect(page.getByText('A join combines rows from two tables.')).toHaveCount(0);
});

test('a reply that lands after switching chats stays out of the chat on screen', async ({ page }) => {
  await mockApi(page, twoChats, { chatDelayMs: 600 });
  await page.goto('/folders/3/classes/7');
  await expect(page.getByText('A join combines rows from two tables.')).toBeVisible();
  await page.getByPlaceholder('Start typing…').fill('and a left join?');
  await page.getByRole('button', { name: 'Send' }).click();
  await page.locator('.conversation-current').click();
  await page.locator('.conversation-row', { hasText: 'Explain B-trees' }).click();
  await expect(page.getByText('A B-tree keeps keys sorted for fast lookup.')).toBeVisible();
  await page.waitForTimeout(900);
  await expect(page.getByText('SLOW-REPLY-FOR-JOINS')).toHaveCount(0);
});

test('New chat creates a session, and is disabled while the current chat is empty', async ({ page }) => {
  const api = await mockApi(page, twoChats);
  await page.goto('/folders/3/classes/7');
  await expect(page.getByText('A join combines rows from two tables.')).toBeVisible();
  const newChat = page.locator('.conversation-new');
  await newChat.click();
  await expect(page.getByText('Ready when you are')).toBeVisible();
  expect(api.creates).toHaveLength(1);
  await expect(newChat).toBeDisabled();
});

test('archiving the open chat falls back to another one', async ({ page }) => {
  const api = await mockApi(page, twoChats);
  await page.goto('/folders/3/classes/7');
  await page.locator('.conversation-current').click();
  await page.getByRole('button', { name: 'Archive What is a join?' }).click();
  expect(api.patches).toEqual([{ id: JOINS, status: 'archived' }]);
  await expect(page.getByText('A B-tree keeps keys sorted for fast lookup.')).toBeVisible();
});

test('the picker is locked while a study plan chat is active', async ({ page }) => {
  const studyId = '20000000-0000-4000-8000-000000000009';
  const study: Session = { ...general(studyId, null, '2026-01-04T00:00:00Z'), kind: 'study_plan', study_plan: { outline: '# Joins', instructions: 'Quiz me' } };
  await mockApi(page, [study, ...twoChats]);
  await page.goto('/folders/3/classes/7');
  await expect(page.getByRole('button', { name: 'Study plan chat' })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'New chat' })).toBeDisabled();
});

test('the conversation bar stays usable on a phone viewport', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 800 });
  await mockApi(page, twoChats);
  await page.goto('/folders/3/classes/7');
  await expect(page.getByRole('button', { name: 'New chat' })).toBeVisible();
  // The workspace clips overflow, so scrollWidth alone cannot catch a bar squeezed to nothing.
  const box = await page.locator('.conversation-current').boundingBox();
  expect(box?.width ?? 0).toBeGreaterThan(120);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
});

// Opt-in visual check: SHOTS_DIR=/some/dir npx playwright test multi-chat -g screenshots
test('screenshots of the conversation picker', async ({ page }) => {
  test.skip(!process.env.SHOTS_DIR, 'set SHOTS_DIR to write screenshots');
  await mockApi(page, twoChats);
  for (const [width, height] of [[1280, 800], [390, 800]]) {
    await page.setViewportSize({ width, height });
    await page.goto('/folders/3/classes/7');
    await expect(page.getByText('A join combines rows from two tables.')).toBeVisible();
    await page.locator('.conversation-current').click();
    await expect(page.locator('.conversation-menu')).toBeVisible();
    await page.screenshot({ path: `${process.env.SHOTS_DIR}/picker-${width}.png` });
  }
});
