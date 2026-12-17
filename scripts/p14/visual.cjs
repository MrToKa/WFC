/*
 * Run after npm run build. Supply playwright-core via NODE_PATH and a Chrome installation
 * via CHROME_PATH. Optional arguments are the evidence directory and build directory.
 * Zoom is simulated by adjusting CSS pixels, not by changing the Chrome preference.
 */
const fs = require('node:fs'),
  path = require('node:path'),
  assert = require('node:assert/strict');
const { chromium } = require('playwright-core');
const output = path.resolve(process.argv[2] || '../p14-visual');
const build = path.resolve(process.argv[3] || 'dist');
const origin = 'http://127.0.0.1:5314';
const records = [];
fs.mkdirSync(output, { recursive: true });
const projectId = '00000000-0000-4000-8000-000000000003',
  project = {
    id: projectId,
    name: 'Тест',
    projectNumber: 'P-001',
    canEdit: false,
    customer: 'Client',
    supportDistanceOverrides: {},
    trayPurposeTemplates: { Lighting: { fileId: 'f' } },
    cableLayout: {},
    createdAt: '2026-01-01',
    updatedAt: '2026-01-01',
  };
const file = {
  id: 'f',
  projectId,
  fileName: 'Пример.docx',
  sizeBytes: 12,
  uploadedAt: '2026-01-01T00:00:00Z',
  canDelete: false,
};
const user = {
  id: 'u',
  role: 'engineer',
  firstName: 'Test',
  lastName: 'Engineer',
  email: 'test@example.com',
  isAdmin: false,
};

async function fixtures(page, errors) {
  page.on('pageerror', (e) => errors.push(e.message));
  await page.addInitScript(() => {
    localStorage.setItem('wfc_auth_token', 'test');
    localStorage.setItem('theme', 'light');
  });
  await page.route('**/*', async (r) => {
    const u = new URL(r.request().url()),
      p = u.pathname;
    if (u.origin !== origin) {
      errors.push('Outside fixture origin: ' + u.origin);
      return r.abort();
    }
    if (p.startsWith('/api/')) {
      if (r.request().method() !== 'GET' && !p.endsWith('/template-check')) {
        errors.push('Unexpected mutation: ' + p);
        return r.abort();
      }
      const json = p.endsWith('/template-check')
        ? { errors: [], occurrences: [] }
        : p.endsWith('/variables')
          ? { version: 1, base: null, revision: 1, changes: [], resolverRevision: 3 }
          : p.endsWith('/me')
            ? { user }
            : p.endsWith('/openai-key')
              ? { configured: false }
              : p.endsWith(projectId)
                ? { project }
                : p.endsWith('/templates') || p.endsWith('/files')
                  ? { files: [file] }
                  : {
                      projects: [project],
                      columns: [],
                      trays: [],
                      supports: [],
                      cableTypes: [],
                      cableInstallationMaterials: [],
                      trayInstallationMaterials: [],
                      instrumentInstallationMaterials: [],
                      instruments: [],
                      loadCurves: [],
                      pagination: { page: 1, pageSize: 50, total: 0, totalItems: 0, totalPages: 1 },
                    };
      return r.fulfill({ json });
    }

    return r.fulfill({
      path: path.join(build, p.startsWith('/assets/') || p === '/2jcp.png' ? p : 'index.html'),
    });
  });
}

async function matrix(browser, width, height, zoom) {
  const viewport = { width: Math.floor(width / zoom), height: Math.floor(height / zoom) };
  const page = await browser.newPage({
    viewport,
    deviceScaleFactor: zoom,
    serviceWorkers: 'block',
  });
  const errors = [];
  page.setDefaultTimeout(5000);
  await fixtures(page, errors);
  try {
    for (const [url, name] of [
      ['/projects/' + projectId + '?tab=files', 'files'],
      ['/templates', 'templates'],
      ['/materials', 'materials'],
    ]) {
      await page.goto(origin + url);
      const title = '2JCP engineering and installations management app';
      await page.getByRole('heading', { name: title, exact: true }).waitFor();
      assert(
        await page.locator('header img').evaluate((img) => img.naturalWidth > 0 && !img.hidden),
        'Missing bundled logo',
      );
      assert.equal(await page.getByText('ACS App').count(), 0);
      if (name === 'files') {
        await page.getByText(file.fileName, { exact: true }).click();
        assert.equal(await page.getByText('Delete', { exact: true }).count(), 0);
      } else if (name === 'templates') {
        await page.getByRole('button', { name: 'Check placeholders' }).waitFor();
      } else await page.getByText('Containment', { exact: true }).waitFor();
      for (const theme of ['light', 'dark']) {
        const record = { width, height, zoom, viewport, name, theme, checks: [] };
        records.push(record);
        const test = async (locator) => {
          await locator.click({ trial: true, timeout: 2200 });
          record.checks.push(
            (await locator.innerText()) || (await locator.getAttribute('aria-label')),
          );
        };
        try {
          const toggle = page.getByRole('switch', { name: 'Toggle dark mode' });
          if (theme === 'dark') await toggle.click();
          await page.locator('html[data-theme=' + theme + ']').waitFor();
          await test(page.getByRole('link', { name: 'Reports Variables', exact: true }).first());
          if (name === 'files') {
            await test(page.getByText('Version history', { exact: true }));
            await test(page.getByText('Preview file', { exact: true }));
          } else if (name === 'templates') {
            await page.getByRole('button', { name: 'Check placeholders' }).click();
            const panel = page.getByRole('dialog', { name: file.fileName });
            await panel.getByText(/0 matches/).waitFor();
            await test(panel.getByRole('link', { name: 'Reports Variables' }));
            await test(panel.getByRole('button', { name: 'Close' }));
          } else {
            await test(page.getByRole('tab', { name: 'Load curves' }));
            await test(page.getByRole('tab', { name: 'Instruments installation materials' }));
            await test(page.getByRole('button', { name: 'Refresh' }));
          }
          const linkSelector =
            name === 'templates'
              ? '[role="dialog"] a[href^="/reports-variables"]'
              : name === 'files'
                ? '.eg-panel a'
                : 'nav a[href="/materials"]';
          record.contrast = await page
            .locator(linkSelector)
            .first()
            .evaluate((el) => {
              const luminance = (color) => {
                const [red, green, blue] = color
                  .match(/[\d.]+/g)
                  .map(Number)
                  .map((value) => {
                    const v = value / 255;
                    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
                  });
                return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
              };
              const text = luminance(getComputedStyle(el).color);
              for (let node = el; node; node = node.parentElement) {
                const color = getComputedStyle(node).backgroundColor;
                if (color.startsWith('rgb(')) {
                  const back = luminance(color);
                  return (Math.max(back, text) + 0.05) / (Math.min(back, text) + 0.05);
                }
              }
              throw Error('Opaque background not found');
            });
          assert(record.contrast >= 4.5, 'Insufficient link contrast: ' + record.contrast);
          record.scrollWidth = await page.evaluate(() => document.documentElement.scrollWidth);
          assert(record.scrollWidth <= viewport.width + 1, 'Page overflow ' + record.scrollWidth);
          record.background = await page
            .locator('header')
            .first()
            .evaluate((h) => getComputedStyle(h).backgroundColor);
          assert.equal(
            record.background,
            theme === 'light' ? 'rgb(255, 255, 255)' : 'rgb(26, 32, 43)',
          );
        } catch (e) {
          record.error = e.message.slice(0, 800);
        }
        const image = name + '-' + width + '-' + zoom + '-' + theme + '.png';
        await page.screenshot({
          path: path.join(output, image),
          animations: 'disabled',
          scale: 'css',
        });
        if (name === 'templates') {
          await page.keyboard.press('Escape');
          await page.getByRole('dialog').waitFor({ state: 'hidden' });
        }
      }
    }
  } finally {
    if (errors.length) records.push({ width, height, zoom, error: errors });
    await page.close();
  }
}
(async () => {
  const browser = await chromium.launch({
    executablePath:
      process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe',
    headless: true,
  });
  try {
    for (const [width, height] of [
      [1280, 720],
      [1366, 768],
      [1920, 1080],
      [2560, 1440],
    ]) {
      await Promise.all(
        [1, 1.25, 1.5].map((zoom) =>
          matrix(browser, width, height, zoom).catch((error) =>
            records.push({ width, height, zoom, error: error.message }),
          ),
        ),
      );
    }
    const failures = records.filter((r) => r.error);
    console.log(records.length, 'checks,', failures.length, 'failures');
    assert.equal(failures.length, 0);
    assert.equal(records.length, 72);
  } finally {
    fs.writeFileSync(
      path.join(output, 'matrix.json'),
      JSON.stringify({ browser: browser.version(), records }, null, 2),
    );
    await browser.close();
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
