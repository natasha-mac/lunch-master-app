import { test, expect } from '@playwright/test';
import { TEST_CODE } from '../../scripts/test-server.mjs';

const PIN = '2468';

/** Enter the group code, pick or type a name, then choose or enter the PIN, like a person would. */
async function signIn(page, name, pin = PIN) {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Lunch Master' })).toBeVisible();
  await page.getByLabel('Group code').fill(TEST_CODE);
  await page.getByRole('button', { name: 'Unlock' }).click();
  await expect(page.getByText('Who are you?')).toBeVisible();
  const chip = page.locator('#lnames [data-n]', { hasText: new RegExp(`^${name}$`) });
  if (await chip.count()) await chip.click(); else await page.getByLabel('Your name').fill(name);
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.locator('#pform')).toBeVisible();
  await page.getByLabel('PIN', { exact: true }).fill(pin);
  if (await page.locator('#lpin2').isVisible()) await page.getByLabel('Repeat the PIN').fill(pin);
  await page.getByRole('button', { name: 'Open' }).click();
  await expect(page.locator('#appShell')).toBeVisible();
}

function trackCspErrors(page) {
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error' && /Content Security Policy|Refused to/i.test(m.text())) errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push(String(e)));
  return errors;
}

/** New outing: the signed-in person is already on the list; `people` are added after them. */
async function newOuting(page, name, people) {
  await page.locator('#newTrip:visible, #startBtn:visible').first().click();
  await page.locator('#tName').fill(name);
  for (const p of people) { await page.locator('#tAdd').fill(p); await page.locator('#tAddBtn').click(); }
  await page.locator('#tSave').click();
  await expect(page.locator('#dTrip')).not.toBeVisible();
  await expect(page.locator('#tname')).toHaveText(name);
}

async function addExpense(page, desc, amount, payer) {
  await page.locator('#addTop').click();
  await page.locator('#eDesc').fill(desc);
  await page.locator('#eAmt').fill(amount);
  if (payer) await page.locator('#eBy').selectOption({ label: payer });
  await page.locator('#eSave').click();
  await expect(page.locator('#dExp')).not.toBeVisible();
}

test('a wrong code is refused on the lock screen', async ({ page }) => {
  await page.goto('/');
  await page.getByLabel('Group code').fill('not-the-code');
  await page.getByRole('button', { name: 'Unlock' }).click();
  await expect(page.locator('#lerr')).toHaveText('That code isn’t right.');
  await expect(page.locator('#appShell')).toBeHidden();
});

test('sign in, create an outing, add expenses, settle up and undo', async ({ page }) => {
  const csp = trackCspErrors(page);
  await signIn(page, 'Owner E2E');
  await newOuting(page, 'Goa', ['Asha', 'Bilal', 'Chen']);

  // the dialog stays open and explains a bad amount instead of losing the entry
  await page.locator('#addTop').click();
  await page.locator('#eDesc').fill('Dinner');
  await page.locator('#eAmt').fill('-300');
  await page.locator('#eSave').click();
  await expect(page.locator('#eErr')).toHaveText('Enter an amount above zero.');
  await expect(page.locator('#dExp')).toBeVisible();
  await page.locator('#eAmt').fill('2088-169-179');
  await expect(page.locator('#eCalc')).toHaveText('= ₹1,740');
  await page.locator('#eSave').click();
  await expect(page.locator('#dExp')).not.toBeVisible();

  await addExpense(page, 'Taxi', '300', 'Bilal');
  await expect(page.locator('#figs')).toContainText('₹2,040');
  await expect(page.locator('#exps tr')).toHaveCount(2);
  await expect(page.locator('#settle li')).toHaveCount(3);   // four people: the owner (first, so the default payer) and three friends

  // Mark as paid, then undo
  const first = await page.locator('#settle li').first().innerText();
  await page.locator('#settle [data-paid="0"]').click();
  await expect(page.locator('#toastMsg')).toContainText('paid');
  await expect(page.locator('#settle li')).toHaveCount(2);
  await page.locator('#toastUndo').click();
  await expect(page.locator('#settle li')).toHaveCount(3);
  expect(await page.locator('#settle li').first().innerText()).toBe(first);

  // edit an expense through the accessible button in its row
  await page.getByRole('button', { name: 'Edit Taxi' }).click();
  await expect(page.locator('#eTitle')).toHaveText('Edit expense');
  await page.locator('#eAmt').fill('600');
  await page.locator('#eSave').click();
  await expect(page.locator('#figs')).toContainText('₹2,340');

  // delete and undo
  await page.getByRole('button', { name: 'Edit Taxi' }).click();
  await page.locator('#eDel').click();
  await expect(page.locator('#exps tr')).toHaveCount(1);
  await page.locator('#toastUndo').click();
  await expect(page.locator('#exps tr')).toHaveCount(2);

  expect(csp).toEqual([]);
});

test('Lock removes every figure from the page and the session from the server', async ({ page }) => {
  await signIn(page, 'Signout E2E');
  await newOuting(page, 'Private', ['P1', 'P2']);
  await addExpense(page, 'Secret dinner', '999');
  await page.locator('#lockBtn').click();
  await expect(page.locator('#lock')).toBeVisible();
  expect(await page.content()).not.toContain('Secret dinner');
  const r = await page.request.get('/api/me');
  expect(r.status()).toBe(401);
});

test('two people with the code see and edit the same outing', async ({ browser }) => {
  const aCtx = await browser.newContext(), bCtx = await browser.newContext();
  const a = await aCtx.newPage(), b = await bCtx.newPage();
  await signIn(a, 'Host');
  await newOuting(a, 'Shared trip', ['Guest']);
  await addExpense(a, 'Hotel', '4000', 'Host');

  await signIn(b, 'Guest');   // Guest sees only the outings they're listed on, so this one opens directly
  await expect(b.locator('#tname')).toHaveText('Shared trip');
  await expect(b.locator('#exps')).toContainText('Added by Host');
  await addExpense(b, 'Breakfast', '600', 'Guest');
  // the first page picks the change up when it regains focus (and every 20 s)
  await a.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(a.locator('#exps')).toContainText('Breakfast');
  await expect(a.locator('#exps')).toContainText('Added by Guest');
  await aCtx.close(); await bCtx.close();
});

test('two people pressing "Mark as paid" at the same moment record one payment', async ({ browser }) => {
  const aCtx = await browser.newContext(), bCtx = await browser.newContext();
  const a = await aCtx.newPage(), b = await bCtx.newPage();
  await signIn(a, 'Racer One');
  await newOuting(a, 'Race', ['Racer Two']);
  await addExpense(a, 'Pizza', '1000', 'Racer One');
  await signIn(b, 'Racer Two');
  await expect(b.locator('#tname')).toHaveText('Race');
  await expect(b.locator('#settle li')).toHaveCount(1);
  await a.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(a.locator('#settle [data-paid="0"]')).toBeVisible();

  await Promise.all([a.locator('#settle [data-paid="0"]').click(), b.locator('#settle [data-paid="0"]').click()]);
  await a.evaluate(() => window.dispatchEvent(new Event('focus')));
  await b.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(a.locator('#xl li')).toHaveCount(1);
  await expect(a.locator('#xl')).toContainText('paid');
  await expect(b.locator('#settle')).toContainText('Everyone is square.');
  const list = await (await a.request.get('/api/outings')).json();
  const race = list.outings.find((o) => o.name === 'Race');
  const o = await (await a.request.get(`/api/outings/${race.id}`)).json();
  expect(o.transfers.filter((t) => t.kind === 'paid')).toHaveLength(1);
  await aCtx.close(); await bCtx.close();
});

test('a new name chooses a PIN; after that only the right PIN opens it', async ({ browser }) => {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  await signIn(page, 'Pin E2E', '97531');
  await page.locator('#lockBtn').click();
  await expect(page.locator('#lock')).toBeVisible();
  await page.getByLabel('Group code').fill(TEST_CODE);
  await page.getByRole('button', { name: 'Unlock' }).click();
  await page.locator('#lnames [data-n]', { hasText: /^Pin E2E$/ }).click();
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.locator('#ptitle')).toHaveText('Enter your PIN, Pin E2E');
  await expect(page.locator('#lpin2')).toBeHidden();
  await page.getByLabel('PIN', { exact: true }).fill('11111');
  await page.getByRole('button', { name: 'Open' }).click();
  await expect(page.locator('#lerr')).toHaveText('That PIN isn’t right.');
  await expect(page.locator('#appShell')).toBeHidden();
  await page.getByLabel('PIN', { exact: true }).fill('97531');
  await page.getByRole('button', { name: 'Open' }).click();
  await expect(page.locator('#appShell')).toBeVisible();
  await ctx.close();
});

test('an outing is visible only to the people on its list', async ({ browser }) => {
  const aCtx = await browser.newContext(), bCtx = await browser.newContext();
  const a = await aCtx.newPage(), b = await bCtx.newPage();
  await signIn(a, 'Insider');
  await newOuting(a, 'Private lunch', ['Friend']);
  await expect(a.locator('#tWho')).toBeHidden();   // dialog closed
  await signIn(b, 'Outsider');
  await expect(b.locator('#trip option', { hasText: 'Private lunch' })).toHaveCount(0);
  await expect(b.locator('#tname')).not.toHaveText('Private lunch');
  // leaving yourself off a new outing asks for a second Save, then it doesn't appear for you
  await b.locator('#newTrip:visible, #startBtn:visible').first().click();
  await expect(b.locator('#tMem input').first()).toHaveValue('Outsider');
  await b.locator('#tName').fill('Gift for Insider');
  await b.locator('#tMem [data-rm="0"]').click();
  for (const p of ['Insider', 'Friend']) { await b.locator('#tAdd').fill(p); await b.locator('#tAddBtn').click(); }
  await b.locator('#tSave').click();
  await expect(b.locator('#tErr')).toContainText('won’t see this outing');
  await b.locator('#tSave').click();
  await expect(b.locator('#dTrip')).not.toBeVisible();
  await expect(b.locator('#trip option', { hasText: 'Gift for Insider' })).toHaveCount(0);
  await a.reload();
  await expect(a.locator('#appShell')).toBeVisible();
  await expect(a.locator('#trip option', { hasText: 'Gift for Insider' })).toHaveCount(1);
  await aCtx.close(); await bCtx.close();
});

test('"Mark as paid" shows only for the person who pays or gets paid', async ({ browser }) => {
  const aCtx = await browser.newContext(), cCtx = await browser.newContext();
  const a = await aCtx.newPage(), c = await cCtx.newPage();
  await signIn(a, 'Payee E2E');
  await newOuting(a, 'Who marks', ['Payer E2E', 'Watcher E2E']);
  await a.locator('#addTop').click();
  await a.locator('#eDesc').fill('Cab');
  await a.locator('#eAmt').fill('300');
  await a.locator('#eSplit [aria-pressed="true"]', { hasText: 'Watcher E2E' }).click();   // Watcher isn't in this cost
  await a.locator('#eSave').click();
  await expect(a.locator('#settle li')).toHaveCount(1);
  await expect(a.locator('#settle [data-paid="0"]')).toBeVisible();     // Payee is in the payment
  await signIn(c, 'Watcher E2E');
  await expect(c.locator('#tname')).toHaveText('Who marks');
  await expect(c.locator('#settle li')).toHaveCount(1);
  await expect(c.locator('#settle [data-paid]')).toHaveCount(0);        // Watcher isn't
  await c.locator('#xfrom').selectOption({ label: 'Payer E2E' });
  await c.locator('#xkind').selectOption('paid');
  await c.locator('#xto').selectOption({ label: 'Payee E2E' });
  await c.locator('#xamt').fill('150');
  await c.locator('#xadd').click();
  await expect(c.locator('#xerr')).toHaveText('You can only record a payment you made or received.');
  await aCtx.close(); await cCtx.close();
});

test('phone layout: no sideways scrolling, finger-sized buttons, Save always in view, sign keys work', async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 320, height: 620 }, isMobile: true, hasTouch: true });
  const page = await ctx.newPage();
  await signIn(page, 'Phone E2E');
  await newOuting(page, 'Phone', ['A', 'B', 'C']);
  await addExpense(page, 'Coffee', '450');
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  // every visible button and link is at least 44 px tall (the expense name sits in a row that is itself the tap target)
  const small = await page.evaluate(() => [...document.querySelectorAll('button:not(.cellbtn), a[href], select, input')]
    .filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(e).visibility !== 'hidden'; })
    .filter((e) => e.getBoundingClientRect().height < 44).map((e) => e.id || e.textContent.trim()));
  expect(small).toEqual([]);
  // the expense shows as a compact card: name and amount on top, details underneath
  const card = await page.locator('#exps tr[data-e]').first().evaluate((tr) => {
    const top = (l) => tr.querySelector(`[data-l="${l}"]`).getBoundingClientRect().top;
    return { sameLine: Math.abs(top('What') - top('Amount')) < 12, detailsBelow: top('Paid by') > top('What') + 20,
      label: getComputedStyle(tr.querySelector('[data-l="Paid by"]'), '::before').content };
  });
  expect(card).toEqual({ sameLine: true, detailsBelow: true, label: '"· paid by "' });
  // Save is visible without scrolling inside the dialog
  await page.locator('#addTop').click();
  const save = page.locator('#eSave');
  const box = await save.boundingBox();
  expect(box.y + box.height).toBeLessThanOrEqual(620);
  // the number pad has no signs, so the dialog offers + − × ÷ keys that type into the amount
  await page.locator('#eAmt').fill('2088');
  await page.locator('#eOps [data-op="-"]').click();
  await page.locator('#eAmt').pressSequentially('169');
  await expect(page.locator('#eAmt')).toHaveValue('2088-169');
  await expect(page.locator('#eCalc')).toContainText('1,919');
  await ctx.close();
});

test('the sign keys are only shown on touch screens', async ({ page }) => {
  await signIn(page, 'Desk E2E');
  await newOuting(page, 'Desk', ['A', 'B']);
  await page.locator('#addTop').click();
  await expect(page.locator('#eAmt')).toBeVisible();
  await expect(page.locator('#eOps')).toBeHidden();
  await page.keyboard.press('Escape');
  await expect(page.locator('#installBtn')).toBeHidden(); // the home-screen link is for phones and tablets
});

test('can be added to a phone home screen: manifest, icons and app tags', async ({ browser, request }) => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const page = await ctx.newPage();
  const m = await request.get('/manifest.webmanifest');
  expect(m.status()).toBe(200);
  expect(m.headers()['content-type']).toContain('manifest+json');
  const man = await m.json();
  expect(man).toMatchObject({ name: 'Lunch Master', short_name: 'Lunch Master', start_url: '/', display: 'standalone' });
  const png = man.icons.filter((i) => i.type === 'image/png');
  expect(png.map((i) => i.sizes)).toEqual(expect.arrayContaining(['192x192', '512x512']));
  expect(man.icons.some((i) => i.purpose === 'maskable')).toBe(true);
  for (const i of man.icons) {
    const r = await request.get(i.src);
    expect(r.status(), i.src).toBe(200);
    expect(r.headers()['content-type']).toBe(i.type);
  }
  await page.goto('/');
  const touch = await page.locator('link[rel=apple-touch-icon]').getAttribute('href');
  expect((await request.get(touch)).status()).toBe(200);
  await expect(page.locator('meta[name=theme-color]').first()).toHaveAttribute('content', '#6e1a37');
  await expect(page.locator('meta[name=apple-mobile-web-app-title]')).toHaveAttribute('content', 'Lunch Master');
  await signIn(page, 'Install E2E');
  await page.locator('#installBtn').click();
  await expect(page.locator('#dInstall')).toBeVisible();
  await expect(page.locator('#dInstall')).toContainText('Add to Home Screen');
  await ctx.close();
});
