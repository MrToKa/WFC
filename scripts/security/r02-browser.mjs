// Optional headless test. Only called by r02-pilot.mjs against its disposable local fixtures.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright');

export async function testBrowser(base, credentials, revoke, restore) {
  assert.match(base, /^http:\/\/127\.0\.0\.1:\d+$/);
  const browser = await chromium.launch({ executablePath: process.env.R02_CHROMIUM || undefined });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    page.setDefaultTimeout(7500);
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.name));
    await page.goto(base);
    const signIn = async () => {
      await page.getByLabel('Email').fill(credentials.email);
      await page.getByLabel('Password').fill(credentials.password);
      await page.getByRole('button', { name: 'Sign in' }).click();
      await page.getByText('28 cables', { exact: true }).waitFor();
    };
    await signIn();
    const sheet = page.getByRole('table');
    assert.equal(await sheet.getByRole('columnheader').count(), 4);
    assert.equal(await sheet.locator('tbody tr').count(), 25);
    assert.equal(await page.getByText(/export|import|remarks|overview|download/i).count(), 0);
    assert.equal(await page.evaluate(() => localStorage.length + sessionStorage.length), 0);
    await page.getByRole('button', { name: 'Next' }).click();
    await page.getByText('Page 2 of 2').waitFor();
    assert.equal(await sheet.locator('tbody tr').count(), 3);
    await page.getByRole('button', { name: /Cable no/ }).click();
    await page.getByText('Page 1 of 2').waitFor();
    assert.equal(await sheet.locator('tbody td').first().textContent(), '28');
    await page.setViewportSize({ width: 360, height: 740 });
    await page.getByRole('searchbox').fill('A18');
    await page.getByText('1 cable', { exact: true }).waitFor();
    assert.equal(await sheet.locator('tbody td').first().textContent(), '18');
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
    await page.getByRole('searchbox').fill('private-note');
    await page.getByText('No matching cables.').waitFor();
    await page.getByRole('button', { name: 'Sign out' }).click();
    await signIn();
    await revoke();
    await page.getByRole('button', { name: 'Next' }).click();
    await page.getByRole('alert').waitFor();
    assert.equal(await sheet.count(), 0);
    await restore();
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
}

// Simulate the two HTTPS origins in Chromium. Route every request to the
// disposable loopback fixture or the local test form. Never contact an IdP.
export async function testCorporateBrowser(base, origin, begin, enable, fetch) {
  assert.match(base, /^https:\/\/127\.0\.0\.1:\d+$/);
  const browser = await chromium.launch({ executablePath: process.env.R02_CHROMIUM || undefined });
  try {
    const page = await browser.newPage({ serviceWorkers: 'block' });
    page.setDefaultTimeout(7500);
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.name));
    const outside = [];
    page.on('worker', () => outside.push('worker'));
    page.on('websocket', () => outside.push('websocket'));
    let form;
    let throttleOnce = false;
    await page.route('**/*', async (route) => {
      const req = route.request();
      const url = new URL(req.url());
      if (url.origin === origin) {
        if (throttleOnce && url.pathname.endsWith('/cables')) {
          throttleOnce = false;
          return route.fulfill({ status: 429, headers: { 'retry-after': '2' } });
        }
        const headers = await req.allHeaders();
        const response = await fetch(base + url.pathname + url.search, {
          method: req.method(),
          headers,
          redirect: 'manual',
          body: req.postDataBuffer() ?? undefined,
        });
        const fields = Object.fromEntries(response.headers);

        fields['set-cookie'] = response.headers.getSetCookie().join('\n');
        if (!fields['set-cookie']) delete fields['set-cookie'];
        // Chromium can follow a 303 outside Playwright's route handler. Keep
        // both redirect hops on reserved test hosts, including the IdP form.
        if (response.status === 303) {
          const start = url.pathname === '/api/auth/entra';
          if (start) form = begin(fields.location);
          else assert.equal(fields.location, '/');
          const target = start ? 'https://provider.example.test/' : origin + '/';
          return route.fulfill({
            status: 200,
            headers: { 'set-cookie': fields['set-cookie'] },
            contentType: 'text/html',
            body: `<script>location.replace("${target}")</script>`,
          });
        }
        return route.fulfill({
          status: response.status,
          headers: fields,
          body: Buffer.from(await response.arrayBuffer()),
        });
      }
      if (req.url() === 'https://provider.example.test/') {
        const { code, state } = form;
        assert.match(state, /^[a-zA-Z0-9_-]+$/);
        return route.fulfill({
          contentType: 'text/html',
          body: `<form method="post" action="${origin}/api/auth/callback">
          <input name="state" value="${state}"><input name="code" value="${code}"></form>
          <script>document.forms[0].submit()</script>`,
        });
      }
      outside.push(req.resourceType());
      return route.abort();
    });
    await page.goto(origin);
    const button = page.getByRole('button', { name: 'Sign in with Microsoft' });
    await button.waitFor();
    assert.equal(await page.locator('input[type=password]').count(), 0);
    await button.click();
    await page.getByText('28 cables', { exact: true }).waitFor();
    assert.doesNotMatch(await page.locator('body').innerText(), /assistant|openai|R08_SENTINEL/i);
    throttleOnce = true;
    const busy = page.waitForResponse((r) => r.status() === 429);
    await page.getByRole('button', { name: 'Next' }).click();
    await busy;
    await page.getByText('Loading cable list…').waitFor();
    assert.equal(await page.locator('tbody tr').count(), 0);
    await page.getByText('28 cables', { exact: true }).waitFor({ timeout: 8000 });
    assert.equal(await page.locator('tbody tr').count(), 3);
    assert.equal(await page.evaluate(() => document.cookie), '');
    assert.equal(await page.evaluate(() => localStorage.length + sessionStorage.length), 0);
    await page.reload();
    await page.getByText('28 cables', { exact: true }).waitFor();
    const logout = page.waitForResponse((r) => r.url() === origin + '/api/auth/logout');
    await page.getByRole('button', { name: 'Sign out' }).click();
    assert.equal((await logout).status(), 204);
    await page.reload();
    await button.click();
    await page.getByText('28 cables', { exact: true }).waitFor();
    await enable(false);
    await page.getByRole('button', { name: 'Next' }).click();
    await button.waitFor();
    assert.equal(await page.getByRole('table').count(), 0);
    assert.deepEqual(outside, []);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
}
