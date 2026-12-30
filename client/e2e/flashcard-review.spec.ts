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
  await page.route('**/api/flashcards/class/7/sets', async (route) => route.fulfill({ json: { sets: [] } }));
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

test('renders math on both sides of a card, and a long formula never widens the page on a phone', async ({ page }) => {
  const mathCards = [{
    id: 1,
    front: 'For a Poisson process with rate $\\lambda$, what is $P\\{N_1(t) = N_2(t) = N_3(t) = 1\\}$?',
    back: '$$P\\{N_1(t)=N_2(t)=N_3(t)=1\\} = \\left[e^{-\\lambda t/3}\\,\\frac{\\lambda t}{3}\\right]^3 = e^{-\\lambda t}\\left(\\frac{\\lambda t}{3}\\right)^3$$',
  }];
  await page.route('**/api/flashcards/sets', async (route) => route.fulfill({ json: { sessionId: SESSION, size: 1, cards: mathCards } }));
  await page.setViewportSize({ width: 390, height: 844 });

  // the class sidebar starts collapsed on a phone, so open the view by its URL
  await page.goto('/folders/3/classes/7?view=flashcards');
  await page.getByRole('button', { name: 'Build set' }).click();
  await expect(question(page).locator('.katex').first()).toBeVisible();
  // KaTeX keeps the TeX in a hidden annotation for screen readers, so look only at text outside the math
  const textOutsideMath = () => question(page).evaluate((element) => {
    const copy = element.cloneNode(true) as HTMLElement;
    copy.querySelectorAll('.katex').forEach((math) => math.remove());
    return copy.textContent ?? '';
  });
  expect(await textOutsideMath()).toBe('For a Poisson process with rate , what is ?');
  await expect(question(page).locator('msub')).toHaveCount(3);   // N_1, N_2, N_3 read as subscripts by screen readers too

  await reveal(page);
  // a one-line $$...$$, as the model writes it inside JSON, renders inline and can wrap at "="
  await expect(question(page).locator('.katex').first()).toBeVisible();
  await expect(question(page).locator('msup').first()).toBeAttached();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  const card = await page.locator('button.flashcard').boundingBox();
  expect(card!.x + card!.width).toBeLessThanOrEqual(390);

  if (process.env.SHOTS_DIR) await page.screenshot({ path: `${process.env.SHOTS_DIR}/flashcard-math-390.png` });
});

test.describe('how many cards', () => {
  const cardsField = (page: Page) => page.getByRole('spinbutton', { name: 'Cards' });

  async function watchSets(page: Page, reply: object = { sessionId: SESSION, size: 4, cards }) {
    const requests: unknown[] = [];
    await page.route('**/api/flashcards/sets', async (route) => {
      requests.push(route.request().postDataJSON());
      await route.fulfill({ json: reply });
    });
    return requests;
  }

  test('says too many above 40 in the app, and sends nothing', async ({ page }) => {
    const requests = await watchSets(page);
    await openFlashcards(page);
    await cardsField(page).fill('41');
    await page.getByRole('button', { name: 'Build set' }).click();
    await expect(page.getByRole('alert')).toContainText('Too many cards. A set holds up to 40.');
    expect(requests).toHaveLength(0);
  });

  test('says a set has at least 10 below that, and sends nothing', async ({ page }) => {
    const requests = await watchSets(page);
    await openFlashcards(page);
    await cardsField(page).fill('3');
    await page.getByRole('button', { name: 'Build set' }).click();
    await expect(page.getByRole('alert')).toContainText('A set has at least 10 cards.');
    expect(requests).toHaveLength(0);
  });

  test('sends the limits themselves, 10 and 40, and Auto sends no size', async ({ page }) => {
    const requests = await watchSets(page);
    await openFlashcards(page);
    for (const value of ['10', '40']) {
      await cardsField(page).fill(value);
      await page.getByRole('button', { name: 'Build set' }).click();
      await expect(question(page)).toBeVisible();
      await page.getByRole('button', { name: 'End set' }).click();
    }
    await cardsField(page).fill('');
    await page.getByRole('button', { name: 'Build set' }).click();
    await expect(question(page)).toBeVisible();
    expect(requests).toEqual([{ classId: 7, size: 10 }, { classId: 7, size: 40 }, { classId: 7 }]);
  });

  test('shows the notice the server sends when a set is short, above the card', async ({ page }) => {
    await watchSets(page, { sessionId: SESSION, size: 4, cards, notice: 'Your sources only have enough left for 4 cards right now. Add sources or reset cards for more.' });
    await openFlashcards(page);
    await page.getByRole('button', { name: 'Build set' }).click();
    await expect(page.locator('.flashcard-set-notice')).toContainText('only have enough left for 4 cards');
    await expect(page.locator('.flashcard-set-notice')).toHaveAttribute('role', 'status');
  });

  test('shows no notice when the set is full', async ({ page }) => {
    await watchSets(page);
    await openFlashcards(page);
    await page.getByRole('button', { name: 'Build set' }).click();
    await expect(question(page)).toBeVisible();
    await expect(page.locator('.flashcard-set-notice')).toHaveCount(0);
  });
});

test.describe('the list of cards in the set', () => {
  const rows = (page: Page) => page.locator('.flashcard-list-row');

  async function startSet(page: Page, setCards = cards) {
    await page.route('**/api/flashcards/sets', async (route) => route.fulfill({ json: { sessionId: SESSION, size: setCards.length, cards: setCards } }));
    await page.route('**/api/flashcards/*/review', async (route) => {
      const body = route.request().postDataJSON();
      await route.fulfill({ json: { counted: true, dueAt: '2026-12-10T00:00:00Z', requeueAfter: body.grade === 'again' ? 1 : null } });
    });
    await openFlashcards(page);
    await page.getByRole('button', { name: 'Build set' }).click();
    await expect(question(page)).toBeVisible();
  }

  const answerAs = async (page: Page, grade: string) => {
    await reveal(page);
    await page.getByRole('button', { name: grade }).click();
  };

  const inGroup = (page: Page, label: string) => page.getByRole('list', { name: label, exact: true }).getByRole('listitem');
  const currentRow = (page: Page) => page.getByRole('list', { name: 'Current card' }).getByRole('listitem');

  test('keeps every card the student has met, grouped by how it went, hides the answers still to be asked, and shows them all at the end', async ({ page }) => {
    await startSet(page);

    // only the card on screen, with its answer held back, and no groups yet
    await expect(rows(page)).toHaveCount(1);
    await expect(page.getByRole('heading', { name: /Cards in this set/ })).toContainText('1 of 4');
    await expect(currentRow(page)).toContainText('Front A');
    await expect(currentRow(page)).toContainText('Now');
    await expect(currentRow(page)).not.toContainText('Back A');
    await expect(currentRow(page)).toHaveAttribute('aria-current', 'step');
    await expect(page.locator('.flashcard-list-group')).toHaveCount(0);

    // an answered card moves into the group for its grade, with both sides
    await answerAs(page, 'Good');
    await expect(rows(page)).toHaveCount(2);
    await expect(currentRow(page)).toContainText('Front B');
    await expect(inGroup(page, 'Good')).toHaveCount(1);
    await expect(inGroup(page, 'Good').first()).toContainText('Front A');
    await expect(inGroup(page, 'Good').first()).toContainText('Back A');
    await expect(inGroup(page, 'Good').first()).not.toHaveAttribute('aria-current', 'step');

    // a missed card is grouped as missed but keeps its answer hidden, since it will be asked again
    await answerAs(page, 'Again');
    await expect(inGroup(page, 'Missed')).toHaveCount(1);
    await expect(inGroup(page, 'Missed').first()).toContainText('Front B');
    await expect(inGroup(page, 'Missed').first()).toContainText('Coming back');
    await expect(inGroup(page, 'Missed').first()).not.toContainText('Back B');

    // the card on screen is the current row, not a group row, even while it is a returning card
    await answerAs(page, 'Easy');
    await expect(question(page)).toHaveText('Front B');
    await expect(currentRow(page)).toContainText('Front B');
    await expect(currentRow(page)).not.toContainText('Back B');
    await expect(page.getByRole('list', { name: 'Missed', exact: true })).toHaveCount(0);
    await expect(inGroup(page, 'Easy').first()).toContainText('Back C');

    // once it has left the queue it shows its answer, still grouped by the first try
    await answerAs(page, 'Good');
    await expect(inGroup(page, 'Missed').first()).toContainText('Back B');
    await expect(inGroup(page, 'Missed').first()).not.toContainText('Coming back');
    await answerAs(page, 'Hard');

    // the finished set keeps the whole list, hardest group first, each with its coloured dot
    await expect(page.getByRole('heading', { name: 'Set complete' })).toBeVisible();
    await expect(page.getByRole('heading', { name: /Cards in this set/ })).toContainText('4 of 4');
    await expect(rows(page)).toHaveCount(4);
    await expect(page.locator('.flashcard-list-group h4')).toContainText(['Missed', 'Hard', 'Good', 'Easy']);
    await expect(page.locator('.flashcard-list-group h4 .flashcard-dot')).toHaveClass([/ missed$/, / hard$/, / good$/, / easy$/]);
    for (const letter of ['A', 'B', 'C', 'D']) {
      const row = rows(page).filter({ hasText: `Front ${letter}` });
      await expect(row).toContainText(`Back ${letter}`);
    }
    await expect(rows(page).locator('.now')).toHaveCount(0);
  });

  test('puts a card missed again when it came back in its own group above the cards missed once', async ({ page }) => {
    await startSet(page);
    await answerAs(page, 'Again');   // A, comes back after one card
    await answerAs(page, 'Good');    // B
    await answerAs(page, 'Again');   // A again
    await answerAs(page, 'Good');    // C
    await answerAs(page, 'Good');    // A
    await answerAs(page, 'Good');    // D
    await expect(page.getByRole('heading', { name: 'Set complete' })).toBeVisible();
    await expect(page.locator('.flashcard-list-group h4')).toContainText(['Missed more than once', 'Good']);
    await expect(page.locator('.flashcard-list-group h4 .flashcard-dot')).toHaveClass([/missed-often/, / good$/]);
    await expect(inGroup(page, 'Missed more than once')).toHaveCount(1);
    await expect(inGroup(page, 'Missed more than once').first()).toContainText('Front A');
    await expect(inGroup(page, 'Good')).toHaveCount(3);
  });

  test('clears the list when the set ends, and starts a new one from the current card only', async ({ page }) => {
    await startSet(page);
    await answerAs(page, 'Good');
    await expect(rows(page)).toHaveCount(2);
    await page.getByRole('button', { name: 'End set' }).click();
    await expect(page.locator('.flashcard-list')).toHaveCount(0);
    await page.getByRole('button', { name: 'Build set' }).click();
    await expect(question(page)).toHaveText('Front A');
    await expect(rows(page)).toHaveCount(1);
  });

  test('lets a short desktop window scroll to the top of the card once the list makes the page taller', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 560 });
    await startSet(page);
    await answerAs(page, 'Good');
    await answerAs(page, 'Good');
    await expect(rows(page)).toHaveCount(3);
    // centred content that overflows loses its top for good, so the progress line must still be inside
    await page.locator('.flashcard-study-body').evaluate((element) => { element.scrollTop = 0; });
    const body = await page.locator('.flashcard-study-body').boundingBox();
    const progress = await page.locator('.flashcard-study-progress').boundingBox();
    expect(progress!.y).toBeGreaterThanOrEqual(body!.y);
  });

  test('renders math in the list and stays inside a phone screen', async ({ page }) => {
    const mathCards = [
      { id: 1, front: 'What is $\\lambda$ here?', back: '$$P\\{N_1(t)=N_2(t)=N_3(t)=1\\} = \\left[e^{-\\lambda t/3}\\,\\frac{\\lambda t}{3}\\right]^3 = e^{-\\lambda t}\\left(\\frac{\\lambda t}{3}\\right)^3$$' },
      { id: 2, front: 'Second question', back: 'Second answer' },
    ];
    await page.setViewportSize({ width: 390, height: 844 });
    await page.route('**/api/flashcards/sets', async (route) => route.fulfill({ json: { sessionId: SESSION, size: 2, cards: mathCards } }));
    await page.route('**/api/flashcards/*/review', async (route) => route.fulfill({ json: { counted: true, dueAt: '2026-12-10T00:00:00Z', requeueAfter: null } }));
    await page.goto('/folders/3/classes/7?view=flashcards');
    await page.getByRole('button', { name: 'Build set' }).click();
    await answerAs(page, 'Good');

    const answeredRow = page.locator('.flashcard-list-group .flashcard-list-row').first();
    await expect(answeredRow.locator('.katex').first()).toBeVisible();
    await expect(answeredRow.locator('msup').first()).toBeAttached();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    const row = await answeredRow.boundingBox();
    expect(row!.x).toBeGreaterThanOrEqual(0);
    expect(row!.x + row!.width).toBeLessThanOrEqual(390);

    if (process.env.SHOTS_DIR) {
      await page.locator('.flashcard-list').scrollIntoViewIfNeeded();
      await page.screenshot({ path: `${process.env.SHOTS_DIR}/flashcard-list-390.png` });
    }
  });
});

test.describe('earlier sets on the dashboard', () => {
  const SET_ONE = '11111111-1111-4111-8111-111111111111';
  const SET_TWO = '22222222-2222-4222-8222-222222222222';
  const summaries = [
    { id: SET_ONE, prompt: 'limits', createdAt: '2026-12-28T20:00:00Z', size: 4, answered: 2 },
    { id: SET_TWO, prompt: null, createdAt: '2026-12-27T20:00:00Z', size: 4, answered: 4 },
  ];
  const unfinished = {
    id: SET_ONE, prompt: 'limits', createdAt: '2026-12-28T20:00:00Z',
    cards: [
      { ...cards[0], answers: ['easy'] },
      { ...cards[1], answers: ['again'] },
      { ...cards[2], answers: [] },
      { ...cards[3], answers: ['again', 'again', 'good'] },
    ],
  };
  const finished = { ...unfinished, id: SET_TWO, prompt: null, cards: cards.map((item) => ({ ...item, answers: ['good'] })) };
  const inGroup = (page: Page, label: string) => page.getByRole('list', { name: label, exact: true }).getByRole('listitem');

  test('lists them in place of the empty prompt, with the prompt, size and how many were answered', async ({ page }) => {
    await page.route('**/api/flashcards/class/7/sets', async (route) => route.fulfill({ json: { sets: summaries } }));
    await openFlashcards(page);
    const history = page.getByRole('region', { name: 'Your sets' });
    await expect(history.getByRole('button')).toHaveCount(2);
    await expect(history.getByRole('button').nth(0)).toContainText('limits');
    await expect(history.getByRole('button').nth(0)).toContainText('4 cards');
    await expect(history.getByRole('button').nth(0)).toContainText('2 of 4 answered');
    await expect(history.getByRole('button').nth(1)).toContainText('All sources');
    await expect(page.getByRole('heading', { name: 'Build a study set' })).toHaveCount(0);
  });

  test('shows the original prompt when there are none, and when the list cannot be loaded', async ({ page }) => {
    await openFlashcards(page);
    await expect(page.getByRole('heading', { name: 'Build a study set' })).toBeVisible();
    await expect(page.getByRole('region', { name: 'Your sets' })).toHaveCount(0);

    await page.route('**/api/flashcards/class/7/sets', async (route) => route.fulfill({ status: 500, json: { error: 'Failed to load flash card sets' } }));
    await page.reload();
    await expect(page.getByRole('button', { name: 'Build set' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Build a study set' })).toBeVisible();
  });

  test('opens an unfinished set grouped by how each card went, with answers still to be asked held back', async ({ page }) => {
    await page.route('**/api/flashcards/class/7/sets', async (route) => route.fulfill({ json: { sets: summaries } }));
    await page.route(`**/api/flashcards/class/7/sets/${SET_ONE}`, async (route) => route.fulfill({ json: unfinished }));
    await openFlashcards(page);
    await page.getByRole('button', { name: /limits/ }).click();

    await expect(page.getByRole('heading', { name: 'limits' })).toBeVisible();
    await expect(page.locator('.flashcard-list-group h4')).toContainText(['Missed more than once', 'Missed', 'Easy', 'Not answered']);
    await expect(page.locator('.flashcard-list-group h4 .flashcard-dot')).toHaveClass([/missed-often/, / missed$/, / easy$/, /unanswered/]);

    // D was missed twice but did get an answer later, so its answer shows
    await expect(inGroup(page, 'Missed more than once').first()).toContainText('Back D');
    // B was missed and has not come back yet, C was never reached: both keep the answer hidden
    await expect(inGroup(page, 'Missed').first()).toContainText('Coming back');
    await expect(inGroup(page, 'Missed').first()).not.toContainText('Back B');
    await expect(inGroup(page, 'Not answered').first()).not.toContainText('Back C');
    await expect(inGroup(page, 'Easy').first()).toContainText('Back A');
    await expect(page.getByRole('button', { name: 'Build set' })).toHaveCount(0);

    await page.getByRole('button', { name: 'All sets' }).click();
    await expect(page.getByRole('region', { name: 'Your sets' })).toBeVisible();
  });

  test('carries on with the cards that are left, under the same session, and refreshes the list afterwards', async ({ page }) => {
    let listRequests = 0;
    await page.route('**/api/flashcards/class/7/sets', async (route) => { listRequests += 1; await route.fulfill({ json: { sets: summaries } }); });
    await page.route(`**/api/flashcards/class/7/sets/${SET_ONE}`, async (route) => route.fulfill({ json: unfinished }));
    const reviews: { id: string; sessionId: string; grade: string }[] = [];
    await page.route('**/api/flashcards/*/review', async (route) => {
      const body = route.request().postDataJSON();
      reviews.push({ id: route.request().url().split('/').at(-2)!, sessionId: body.sessionId, grade: body.grade });
      await route.fulfill({ json: { counted: false, dueAt: '2026-12-10T00:00:00Z', requeueAfter: null } });
    });
    await openFlashcards(page);
    await page.getByRole('button', { name: /limits/ }).click();
    await page.getByRole('button', { name: 'Continue this set, 2 left' }).click();

    // B (missed, still waiting) then C (never asked), in set order
    await expect(page.getByText('2 of 4 done')).toBeVisible();
    await expect(question(page)).toHaveText('Front B');
    await reveal(page);
    await page.getByRole('button', { name: 'Good' }).click();
    await expect(question(page)).toHaveText('Front C');
    await reveal(page);
    await page.getByRole('button', { name: 'Easy' }).click();

    await expect(page.getByRole('heading', { name: 'Set complete' })).toBeVisible();
    expect(reviews).toEqual([
      { id: '2', sessionId: SET_ONE, grade: 'good' },
      { id: '3', sessionId: SET_ONE, grade: 'easy' },
    ]);
    // the answers given earlier are still in the list, grouped by the first try
    await expect(page.locator('.flashcard-list-group h4')).toContainText(['Missed more than once', 'Missed', 'Easy']);
    await expect(inGroup(page, 'Easy')).toHaveCount(2);

    const before = listRequests;
    await page.getByRole('button', { name: 'Build another set' }).click();
    await expect.poll(() => listRequests).toBeGreaterThan(before);
  });

  test('offers no way to continue a set whose cards were all answered', async ({ page }) => {
    await page.route('**/api/flashcards/class/7/sets', async (route) => route.fulfill({ json: { sets: summaries } }));
    await page.route(`**/api/flashcards/class/7/sets/${SET_TWO}`, async (route) => route.fulfill({ json: finished }));
    await openFlashcards(page);
    await page.getByRole('button', { name: /All sources/ }).click();
    await expect(page.getByText('Every card in this set has been answered.')).toBeVisible();
    await expect(page.getByRole('button', { name: /Continue this set/ })).toHaveCount(0);
    await expect(inGroup(page, 'Good')).toHaveCount(4);
  });

  test('says so when a set cannot be opened and stays on the dashboard', async ({ page }) => {
    await page.route('**/api/flashcards/class/7/sets', async (route) => route.fulfill({ json: { sets: summaries } }));
    await page.route(`**/api/flashcards/class/7/sets/${SET_ONE}`, async (route) => route.fulfill({ status: 500, json: { error: 'Failed to load flash card set' } }));
    await openFlashcards(page);
    await page.getByRole('button', { name: /limits/ }).click();
    await expect(page.getByRole('alert')).toContainText('Failed to load flash card set');
    await expect(page.getByRole('region', { name: 'Your sets' })).toBeVisible();
  });

  // Opt-in visual check: SHOTS_DIR=/some/dir npx playwright test flashcard-review -g "earlier sets screenshots"
  test('earlier sets screenshots', async ({ page }) => {
    test.skip(!process.env.SHOTS_DIR, 'set SHOTS_DIR to write screenshots');
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.route('**/api/flashcards/class/7/sets', async (route) => route.fulfill({ json: { sets: summaries } }));
    await page.route(`**/api/flashcards/class/7/sets/${SET_ONE}`, async (route) => route.fulfill({ json: {
      ...unfinished,
      cards: [
        { id: 1, front: 'Front A', back: 'Back A', answers: ['easy'] },
        { id: 2, front: 'Front B', back: 'Back B', answers: ['good'] },
        { id: 3, front: 'Front C', back: 'Back C', answers: ['hard'] },
        { id: 4, front: 'Front D', back: 'Back D', answers: ['again', 'good'] },
        { id: 5, front: 'Front E', back: 'Back E', answers: ['again', 'again', 'good'] },
        { id: 6, front: 'Front F', back: 'Back F', answers: [] },
      ],
    } }));
    await openFlashcards(page);
    await page.screenshot({ path: `${process.env.SHOTS_DIR}/history-list-1280.png` });
    await page.getByRole('button', { name: /limits/ }).click();
    await expect(page.getByRole('button', { name: /Continue this set/ })).toBeVisible();
    await page.screenshot({ path: `${process.env.SHOTS_DIR}/history-detail-1280.png`, fullPage: true });
  });

  test('empties the list after the cards are reset', async ({ page }) => {
    await page.route('**/api/flashcards/class/7/sets', async (route) => route.fulfill({ json: { sets: summaries } }));
    await page.route('**/api/flashcards/class/7', async (route) => route.fulfill({ json: { deleted: 8 } }));
    await openFlashcards(page);
    await expect(page.getByRole('region', { name: 'Your sets' })).toBeVisible();
    await page.getByRole('button', { name: 'Reset cards' }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Reset all cards' }).click();
    await expect(page.getByRole('region', { name: 'Your sets' })).toHaveCount(0);
  });
});

test.describe('reset cards', () => {
  const resetButton = (page: Page) => page.getByRole('button', { name: 'Reset cards' });

  test('asks first, defaults to Cancel, and Cancel deletes nothing', async ({ page }) => {
    const deletes: string[] = [];
    await page.route('**/api/flashcards/class/7', async (route) => { deletes.push(route.request().method()); await route.fulfill({ json: { deleted: 3 } }); });
    await openFlashcards(page);

    await resetButton(page).click();
    const dialog = page.getByRole('alertdialog', { name: 'Reset flash cards for this class?' });
    await expect(dialog).toContainText('every flash card in this class');
    await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused();
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog).toBeHidden();

    await resetButton(page).click();
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    expect(deletes).toEqual([]);
  });

  test('deletes the cards after confirming and says how many, then builds a set from scratch', async ({ page }) => {
    const deletes: string[] = [];
    await page.route('**/api/flashcards/class/7', async (route) => { deletes.push(route.request().method()); await route.fulfill({ json: { deleted: 14 } }); });
    let setRequests = 0;
    await page.route('**/api/flashcards/sets', async (route) => { setRequests += 1; await route.fulfill({ json: { sessionId: SESSION, size: 4, cards } }); });
    await openFlashcards(page);

    await resetButton(page).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Reset all cards' }).click();

    await expect(page.getByRole('alertdialog')).toBeHidden();
    await expect(page.locator('.flashcard-reset-note')).toHaveText('Deleted 14 cards. Your next set is made from your sources.');
    expect(deletes).toEqual(['DELETE']);

    await page.getByRole('button', { name: 'Build set' }).click();
    await expect(question(page)).toHaveText('Front A');
    expect(setRequests).toBe(1);
  });

  test('says so when there was nothing to delete, and uses the singular for one card', async ({ page }) => {
    let deleted = 0;
    await page.route('**/api/flashcards/class/7', async (route) => route.fulfill({ json: { deleted } }));
    await openFlashcards(page);

    await resetButton(page).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Reset all cards' }).click();
    await expect(page.locator('.flashcard-reset-note')).toHaveText('There were no cards in this class. Your next set is made from your sources.');

    deleted = 1;
    await resetButton(page).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Reset all cards' }).click();
    await expect(page.locator('.flashcard-reset-note')).toHaveText('Deleted 1 card. Your next set is made from your sources.');
  });

  test('keeps the dialog open and shows the reason when the reset fails, and a retry works', async ({ page }) => {
    let fail = true;
    await page.route('**/api/flashcards/class/7', async (route) => {
      if (fail) { fail = false; return route.fulfill({ status: 500, json: { error: 'Failed to reset flash cards' } }); }
      await route.fulfill({ json: { deleted: 2 } });
    });
    await openFlashcards(page);

    await resetButton(page).click();
    const dialog = page.getByRole('alertdialog');
    await dialog.getByRole('button', { name: 'Reset all cards' }).click();
    await expect(dialog.getByRole('alert')).toHaveText('Failed to reset flash cards');
    await expect(page.locator('.flashcard-reset-note')).toHaveCount(0);

    await dialog.getByRole('button', { name: 'Reset all cards' }).click();
    await expect(dialog).toBeHidden();
    await expect(page.locator('.flashcard-reset-note')).toHaveText('Deleted 2 cards. Your next set is made from your sources.');
  });

  // Opt-in visual check: SHOTS_DIR=/some/dir npx playwright test flashcard-review -g "reset screenshots"
  test('reset screenshots', async ({ page }) => {
    test.skip(!process.env.SHOTS_DIR, 'set SHOTS_DIR to write screenshots');
    await page.setViewportSize({ width: 1280, height: 800 });
    await openFlashcards(page);
    await page.screenshot({ path: `${process.env.SHOTS_DIR}/reset-row-1280.png` });
  });

  test('is not offered while a set is being studied, and the dialog fits a phone', async ({ page }) => {
    await page.route('**/api/flashcards/sets', async (route) => route.fulfill({ json: { sessionId: SESSION, size: 4, cards } }));
    await page.route('**/api/flashcards/class/7', async (route) => route.fulfill({ json: { deleted: 0 } }));
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/folders/3/classes/7?view=flashcards');

    await resetButton(page).click();
    const box = await page.getByRole('alertdialog').boundingBox();
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(390);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(0);
    if (process.env.SHOTS_DIR) await page.screenshot({ path: `${process.env.SHOTS_DIR}/reset-dialog-390.png` });
    await page.keyboard.press('Escape');

    await page.getByRole('button', { name: 'Build set' }).click();
    await expect(question(page)).toHaveText('Front A');
    await expect(resetButton(page)).toHaveCount(0);
  });
});
