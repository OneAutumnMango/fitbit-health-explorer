// Opens every tab of the demo dashboard and checks that each one draws, with no
// browser errors and no failed requests.
const base = require('@playwright/test');

const { expect } = base;

// Collects what went wrong in the page, and fails the test if anything did.
const test = base.test.extend({
  problems: [async ({ page }, use) => {
    const problems = [];
    page.on('console', (message) => {
      if (message.type() === 'error') problems.push(`console error: ${message.text()}`);
    });
    page.on('pageerror', (error) => problems.push(`page error: ${error.message}`));
    page.on('requestfailed', (request) => problems.push(`request failed: ${request.url()} ${request.failure()?.errorText}`));
    page.on('response', (response) => {
      if (response.status() >= 400) problems.push(`HTTP ${response.status()}: ${response.url()}`);
    });
    await use(problems);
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
    });
  }
});
