import { expect, Page, test } from '@playwright/test';

const authSession = {
  access_token: 'test-access-token', refresh_token: 'test-refresh-token', token_type: 'bearer',
  expires_in: 3600, expires_at: 4_102_444_800,
  user: { id: '00000000-0000-4000-8000-000000000001', aud: 'authenticated', role: 'authenticated', email: 'student@example.com', app_metadata: {}, user_metadata: {}, created_at: '2026-01-01T00:00:00Z' },
};

const folder = { id: 3, name: 'Fall Semester', icon: null, created_at: '2026-01-01T00:00:00Z' };
const classes = [
  { id: 7, name: 'Biology', folder_id: 3, exam_date: null, created_at: '2026-01-01T00:00:00Z' },
  { id: 8, name: 'Databases', folder_id: 3, exam_date: null, created_at: '2026-01-02T00:00:00Z' },
];

test.beforeEach(async ({ page }) => {
  await page.addInitScript((session) => localStorage.setItem('sb-test-auth-token', JSON.stringify(session)), authSession);
  await page.route('**/auth/v1/**', (route) => route.fulfill({ json: { user: authSession.user } }));
  await page.route('**/api/folders', (route) => route.fulfill({ json: [folder] }));
  await page.route('**/api/folders/3', (route) => route.fulfill({ json: folder }));
  await page.route(/\/api\/classes(\?.*)?$/, (route) => route.fulfill({ json: classes }));
  await page.route(/\/api\/assignments(\?.*)?$/, (route) => route.fulfill({ json: [] }));
  await page.route('**/api/study-sessions', (route) => route.fulfill({ json: [] }));
});

async function width(page: Page, selector: string) {
  return (await page.locator(selector).first().boundingBox())!.width;
}

// The page content should use the space beside the sidebar, not stop at a fixed column and leave the rest blank.
test.describe('wide screen', () => {
  test.use({ viewport: { width: 1600, height: 900 } });

  test('the timer page fills the content area with the clock beside the history', async ({ page }) => {
    await page.goto('/productivity/timer');
    await expect(page.getByRole('timer')).toBeVisible();

    expect(await width(page, '.timer-page')).toBeGreaterThan((await width(page, '.app-shell-content')) - 80);
    const card = (await page.locator('.timer-card').boundingBox())!;
    const side = (await page.locator('.timer-side').boundingBox())!;
    expect(side.x).toBeGreaterThanOrEqual(card.x + card.width);   // side by side, not stacked
  });

  test('the folder page fills the content area and its class cards have an icon', async ({ page }) => {
    await page.goto('/folders/3');
    await expect(page.getByRole('link', { name: 'Open class Biology' })).toBeVisible();

    expect(await width(page, '.folder-detail-panel')).toBeGreaterThan((await width(page, '.app-shell-content')) - 80);
    await expect(page.getByRole('link', { name: 'Open class Biology' }).locator('.folder-card-icon svg')).toBeVisible();
  });
});

test.describe('narrow screen', () => {
  test.use({ viewport: { width: 700, height: 900 } });

  test('the timer page stacks its two columns', async ({ page }) => {
    await page.goto('/productivity/timer');
    await expect(page.getByRole('timer')).toBeVisible();

    const card = (await page.locator('.timer-card').boundingBox())!;
    const side = (await page.locator('.timer-side').boundingBox())!;
    expect(side.y).toBeGreaterThanOrEqual(card.y + card.height);
  });
});
