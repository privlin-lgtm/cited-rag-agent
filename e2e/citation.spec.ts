import { expect, test, type Page } from '@playwright/test';
import { extractText } from 'unpdf';
import { loadManifest, readCorpusFile } from '../lib/corpus';
import { cited, question } from './cited';

const ask = async (page: Page, text: string) => {
  await page.getByLabel('Your question').fill(text);
  await page.getByRole('button', { name: 'Ask', exact: true }).click();
};

const collapse = (text: string) => text.replace(/\s+/g, ' ');

test('a citation opens the right document at the page that holds the cited sentence', async ({ page, context, baseURL }) => {
  await context.route(
    (url) => url.origin !== baseURL,
    (route) => route.fulfill({ contentType: 'text/html', body: 'source' }),
  );
  await page.goto('/');
  await ask(page, question);

  const { documents } = await loadManifest();
  for (const [i, { file, page: citedPage, quote }] of cited.entries()) {
    await page.getByRole('region', { name: 'Answer' }).getByRole('link', { name: `[${i + 1}]` }).click();
    const excerpt = page.locator('article:target');
    await expect(excerpt.locator('header')).toContainText(file);
    await expect(excerpt.locator('header')).toContainText(`p. ${citedPage}`);
    await expect(excerpt.locator('mark').filter({ visible: true })).toContainText(quote);

    const [source] = await Promise.all([page.waitForEvent('popup'), excerpt.getByRole('link', { name: 'Open source' }).click()]);
    await source.waitForURL(/^https:/);
    const opened = new URL(source.url());
    const openedPage = Number(new URLSearchParams(opened.hash.slice(1)).get('page'));
    opened.hash = '';
    const document = documents.find(({ sourceUrl }) => sourceUrl === opened.href);
    expect(document?.filename).toBe(file);
    const { text } = await extractText(new Uint8Array(await readCorpusFile(file)), { mergePages: false });
    expect(collapse(text[openedPage - 1] ?? ''), `the link opens page ${openedPage}, which does not hold the cited sentence`).toContain(quote);
    await source.close();
  }
});

test('an earlier answer stays on the page with its own excerpts, and is not sent with the next question', async ({ page }) => {
  const sent: unknown[] = [];
  page.on('request', (request) => {
    if (request.url().endsWith('/api/ask')) sent.push(request.postDataJSON());
  });
  const next = 'Does the same hold for a second question?';
  const current = page.getByRole('region', { name: 'Answer', exact: true });
  await page.goto('/');
  await expect(page.getByLabel('Your question')).toHaveAccessibleDescription(/answered on its own/);
  await ask(page, question);
  await expect(current).toContainText('2 of 2 citations checked');
  await expect(page.getByRole('region', { name: 'Earlier questions' })).toHaveCount(0);

  await ask(page, next);
  await expect(current).toContainText('2 of 2 citations checked');
  expect(sent).toEqual([{ question }, { question: next }]);
  await expect(page.getByLabel('Your question')).toBeInViewport();

  const earlier = page.getByRole('region', { name: 'Earlier questions' });
  await expect(earlier.getByRole('heading', { level: 3 })).toHaveText([`Question 1${question}`]);
  await page.getByRole('link', { name: 'Previous answer' }).click();
  await expect(earlier.getByRole('heading', { level: 3 })).toBeInViewport();
  await earlier.getByRole('link', { name: '[2]' }).click();
  await expect(earlier.locator('article:target')).toContainText(cited[1].file);
  await expect(earlier.locator('article:target')).toBeInViewport();
  await current.getByRole('link', { name: '[2]' }).click();
  await expect(page.getByRole('region', { name: 'Excerpts', exact: true }).locator('article:target')).toContainText(cited[1].file);
  expect(await page.evaluate(() => [...document.querySelectorAll('[id]')].map(({ id }) => id).filter((id, i, ids) => ids.indexOf(id) !== i))).toEqual([]);

  await earlier.getByRole('link', { name: 'Go to the question box' }).click();
  await expect(page.getByLabel('Your question')).toBeFocused();

  await page.route('**/api/ask', (route) => route.fulfill({ status: 429, json: { error: 'Try later.' } }), { times: 4 });
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 400 });
    for (let attempt = 0; attempt < 2; attempt++) {
      await page.evaluate(() => window.scrollTo(0, 0));
      await ask(page, 'A refused question');
      await expect(current).toContainText('Try later.');
      expect(Math.round((await page.getByLabel('Your question').boundingBox())!.y)).toBeLessThan(40);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
  }
  await expect(earlier.getByRole('heading', { level: 3 })).toHaveCount(2);
});
