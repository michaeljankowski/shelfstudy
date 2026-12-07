import { expect, test, type Page } from '@playwright/test';

const authSession = {
  access_token: 'test-access-token', refresh_token: 'test-refresh-token', token_type: 'bearer',
  expires_in: 3600, expires_at: 4_102_444_800,
  user: { id: '00000000-0000-4000-8000-000000000001', aud: 'authenticated', role: 'authenticated', email: 'student@example.com', app_metadata: {}, user_metadata: {}, created_at: '2026-01-01T00:00:00Z' },
};
const SESSION = '3f2c9d0e-5b1a-4c3d-8e7f-0a1b2c3d4e5f';
const cls = { id: 7, name: 'Biology', folder_id: 3, exam_date: null, created_at: '2026-01-01T00:00:00Z' };
const cards = ['A', 'B', 'C', 'D'].map((letter, index) => ({ id: index + 1, front: `Front ${letter}`, back: `Back ${letter}` }));

test.beforeEach(async ({ page }) => {
  await page.addInitScript((session) => localStorage.setItem('sb-test-auth-token', JSON.stringify(session)), authSession);
  await page.route('**/auth/v1/**', async (route) => route.fulfill({ json: { user: authSession.user } }));
  await page.route('**/api/classes/7', async (route) => route.fulfill({ json: cls }));
  await page.route('**/api/classes', async (route) => route.fulfill({ json: [cls] }));
  await page.route('**/api/notes/class/7', async (route) => route.fulfill({ json: [] }));
  await page.route('**/api/chat/sessions?classId=7', async (route) => route.fulfill({ json: [
    { id: '10000000-0000-4000-8000-000000000002', class_id: 7, kind: 'general', title: null, study_plan: null, status: 'active', created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z' },
  ] }));
  await page.route('**/api/chat/sessions/10000000-0000-4000-8000-000000000002/messages', async (route) => route.fulfill({ json: [] }));
});

async function openFlashcards(page: Page) {
  await page.goto('/folders/3/classes/7');
  await page.getByRole('button', { name: 'Flash Cards' }).click();
  await expect(page.getByRole('heading', { name: 'Flash Cards' })).toBeVisible();
}

const question = (page: Page) => page.locator('.flashcard-content');

async function reveal(page: Page) {
  await page.locator('button.flashcard').click();
  await expect(page.getByRole('button', { name: 'Good' })).toBeVisible();
}

test('runs a set: grades appear after reveal, a miss comes back where the server says, reviews match the contract', async ({ page }) => {
  let setRequest: unknown;
  await page.route('**/api/flashcards/sets', async (route) => {
    setRequest = route.request().postDataJSON();
    await route.fulfill({ json: { sessionId: SESSION, size: 4, cards } });
  });
  const reviews: { id: string; body: { grade: string; sessionId: string; responseMs: number } }[] = [];
  await page.route('**/api/flashcards/*/review', async (route) => {
    const body = route.request().postDataJSON();
    reviews.push({ id: route.request().url().split('/').at(-2)!, body });
    await route.fulfill({ json: { counted: true, dueAt: '2026-12-10T00:00:00Z', requeueAfter: body.grade === 'again' ? 2 : null } });
  });

  await openFlashcards(page);
  await page.getByPlaceholder(/chapter 4/).fill('chapter 4');
  await page.getByRole('button', { name: 'Build set' }).click();

  await expect(question(page)).toHaveText('Front A');
  await expect(page.getByRole('button', { name: 'Good' })).toBeHidden();
  await expect(page.getByText('0 of 4 done')).toBeVisible();

  await reveal(page);
  await expect(question(page)).toHaveText('Back A');
  await page.getByRole('button', { name: 'Again' }).click();

  // requeueAfter is 2, so the order is B, C, A, D
  for (const front of ['Front B', 'Front C', 'Front A', 'Front D']) {
    await expect(question(page)).toHaveText(front);
    await expect(page.getByRole('button', { name: 'Good' })).toBeHidden();
    await reveal(page);
    await page.getByRole('button', { name: 'Good' }).click();
  }

  await expect(page.getByRole('heading', { name: 'Set complete' })).toBeVisible();
  await expect(page.getByText('4 cards reviewed, 1 missed on the first try.')).toBeVisible();

  expect(setRequest).toEqual({ classId: 7, prompt: 'chapter 4' });
  expect(reviews.map((review) => review.id)).toEqual(['1', '2', '3', '1', '4']);
  expect(reviews.map((review) => review.body.grade)).toEqual(['again', 'good', 'good', 'good', 'good']);
  for (const { body } of reviews) {
    expect(body.sessionId).toBe(SESSION);
    expect(Number.isInteger(body.responseMs) && body.responseMs >= 0).toBe(true);
  }
});

test('keeps the card on screen when saving an answer fails, and the retry goes through', async ({ page }) => {
  await page.route('**/api/flashcards/sets', async (route) => route.fulfill({ json: { sessionId: SESSION, size: 2, cards: cards.slice(0, 2) } }));
  let fail = true;
  await page.route('**/api/flashcards/*/review', async (route) => {
    if (fail) {
      fail = false;
      return route.fulfill({ status: 500, json: { error: 'Failed to save the answer' } });
    }
    await route.fulfill({ json: { counted: true, dueAt: '2026-12-10T00:00:00Z', requeueAfter: null } });
  });

  await openFlashcards(page);
  await page.getByRole('button', { name: 'Build set' }).click();
  await reveal(page);
  await page.getByRole('button', { name: 'Good' }).click();

  await expect(page.getByRole('alert')).toHaveText('Failed to save the answer');
  await expect(question(page)).toHaveText('Back A');
  await expect(page.getByText('0 of 2 done')).toBeVisible();

  await page.getByRole('button', { name: 'Good' }).click();
  await expect(question(page)).toHaveText('Front B');
  await expect(page.getByText('1 of 2 done')).toBeVisible();
});

test('shows the server message when there is nothing to study', async ({ page }) => {
  await page.route('**/api/flashcards/sets', async (route) => route.fulfill({ status: 409, json: { error: 'Nothing to study yet. Upload a source first.' } }));
  await openFlashcards(page);
  await page.getByRole('button', { name: 'Build set' }).click();
  await expect(page.getByRole('alert')).toContainText('Nothing to study yet. Upload a source first.');
});

test('saves the exam date, and clears it with null', async ({ page }) => {
  const updates: unknown[] = [];
  await page.route('**/api/classes/7', async (route) => {
    if (route.request().method() === 'PUT') {
      updates.push(route.request().postDataJSON());
      return route.fulfill({ json: cls });
    }
    await route.fulfill({ json: cls });
  });

  await openFlashcards(page);
  const date = page.getByLabel('Exam date (optional)');
  await date.fill('2026-12-15');
  await expect.poll(() => updates.length).toBe(1);
  await date.fill('');
  await expect.poll(() => updates.length).toBe(2);
  expect(updates).toEqual([{ exam_date: '2026-12-15' }, { exam_date: null }]);
});
