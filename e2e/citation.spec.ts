import { expect, test } from '@playwright/test';
import { extractText } from 'unpdf';
import { loadManifest, readCorpusFile } from '../lib/corpus';
import { cited, question } from './cited';

const collapse = (text: string) => text.replace(/\s+/g, ' ');

test('a citation opens the right document at the page that holds the cited sentence', async ({ page, context, baseURL }) => {
  await context.route(
    (url) => url.origin !== baseURL,
    (route) => route.fulfill({ contentType: 'text/html', body: 'source' }),
  );
  await page.goto('/');
  await page.getByLabel('Your question').fill(question);
  await page.getByRole('button', { name: 'Ask', exact: true }).click();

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
