// Opens every tab of the demo dashboard and checks that each one draws, with no
// browser errors and no failed requests.
const base = require('@playwright/test');

const { expect } = base;

const QUIET_MS = 500;

// What the demo data must draw on each tab: `figures` is the number of line and
// bar charts, `drawn` the other graphics.
const EXPECTED = {
  home: { figures: 1, drawn: ['.ring-value', '.spark .bar:not(.gap)'] },
  sleep: { figures: 5, drawn: ['rect.sleep-graph-band', 'rect.reg-asleep'] },
  rhythm: { figures: 0, drawn: ['path.wave-line'] },
  recovery: { figures: 10, drawn: ['.ring-value', 'rect.contrib-up, rect.contrib-down', '.vitals-context'] },
  training: { figures: 5, drawn: [] },
  activity: { figures: 6, drawn: ['rect.heat-steps'] },
  day: { figures: 3, drawn: ['rect.worn'] },
  body: { figures: 3, drawn: [] },
  trends: { figures: 3, drawn: [] },
  info: { figures: 0, drawn: [] },
};
// The data marks of a line or bar chart, as opposed to its axes and grid.
const MARKS = 'path.chart-line, circle.chart-dot, g[data-tip] rect:not(.bar-zero)';
// Cards that the demo data leaves empty on purpose.
const MAY_BE_EMPTY = ['Irregular rhythm notifications'];

// Charts are drawn some frames after the tab, so each check waits.
async function expectDrawn(view, { figures, drawn }) {
  const charts = view.locator('figure.figure');
  await expect(charts).toHaveCount(figures);
  for (const chart of await charts.all()) {
    const name = await chart.locator('figcaption').textContent();
    await expect(chart.locator('.chart svg').locator(MARKS).first(), `marks of "${name}"`).toBeAttached();
  }
  for (const selector of drawn) await expect(view.locator(selector).first(), selector).toBeAttached();

  const empty = await view.locator('.empty-state, .empty-gauge').evaluateAll((elements, allowed) => elements
    .filter((el) => !allowed.includes(el.closest('.card')?.querySelector('h3')?.textContent))
    .map((el) => el.textContent), MAY_BE_EMPTY);
  expect(empty, 'empty states').toEqual([]);
}

// Collects what went wrong in the page, and fails the test if anything did.
const test = base.test.extend({
  problems: [async ({ page }, use) => {
    const problems = [];
    let pending = 0;
    let lastChange = Date.now();
    const track = (change) => () => {
      pending += change;
      lastChange = Date.now();
    };
    page.on('request', track(1));
    page.on('requestfinished', track(-1));
    page.on('requestfailed', track(-1));
    page.on('console', (message) => {
      if (message.type() === 'error') problems.push(`console error: ${message.text()}`);
    });
    page.on('pageerror', (error) => problems.push(`page error: ${error.message}`));
    page.on('requestfailed', (request) => problems.push(`request failed: ${request.url()} ${request.failure()?.errorText}`));
    page.on('response', (response) => {
      if (response.status() >= 400) problems.push(`HTTP ${response.status()}: ${response.url()}`);
    });
    await use(problems);
    // So that a late error or response is seen too.
    await expect.poll(() => pending === 0 && Date.now() - lastChange >= QUIET_MS, { message: 'network quiet' }).toBe(true);
    expect(problems).toEqual([]);
  }, { auto: true }],
});

// The links of a list, as [{ name, href }].
const linksIn = (list) => list.locator('a').evaluateAll(
  (links) => links.map((a) => ({ name: a.textContent, href: a.getAttribute('href') })));

test('every tab draws its content', async ({ page }) => {
  await page.goto('/');
  const view = page.locator('#view');
  const tabs = await linksIn(page.locator('#tab-list'));
  expect(tabs.length).toBeGreaterThan(1);

  for (const { name, href } of tabs) {
    await test.step(`${name} tab`, async () => {
      await page.locator(`#tab-list a[href="${href}"]`).click();
      // The renderer sets data-drawn once the tab has loaded, or to 'failed'.
      await expect(view).toHaveAttribute('data-drawn', new RegExp(`^${href.slice(1)}\\|`));
      await expect(view.locator('.page-title')).toHaveText(name);
      await expect(view.locator('.loading')).toHaveCount(0);
      await expect(view.locator('.card').filter({ visible: true }).first()).not.toBeEmpty();
      // Today may have no steps yet, so the Day tab's charts are checked on
      // yesterday, which is complete.
      if (href === '#day') {
        await view.locator('#day-previous').click();
        await expect(view).toHaveAttribute('data-drawn', /^day\|[^|]*\|\d{4}-\d{2}-\d{2}\|/);
      }
      expect(Object.keys(EXPECTED), 'list the new tab in EXPECTED').toContain(href.slice(1));
      await expectDrawn(view, EXPECTED[href.slice(1)]);
      // Errors that a card shows in place of its content.
      for (const error of await view.locator('.err').all()) await expect(error).toBeEmpty();

      const subTabs = await linksIn(view.locator('.info-toc'));
      if (href === '#info') expect(subTabs.length).toBeGreaterThan(1);
      for (const sub of subTabs) {
        await test.step(`${name}: ${sub.name}`, async () => {
          await view.locator(`.info-toc a[href="${sub.href}"]`).click();
          const shown = view.locator('.info-entry').filter({ visible: true });
          await expect(shown).toHaveCount(1);
          await expect(shown).toHaveAttribute('id', `info-${sub.href.split('/')[1]}`);
          await expect(shown.locator('p, li').first()).toHaveText(/\S/);
        });
      }
      if (href === '#day') await page.locator('#date-latest').click();
    });
  }
});
