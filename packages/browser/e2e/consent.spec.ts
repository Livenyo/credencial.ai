import type { Page } from '@playwright/test';
import type { createConsent } from '../src/consent.js';
import { expect, test } from './service.js';

declare global {
  interface Window {
    cookies: ReturnType<typeof createConsent>;
    counted?: boolean;
    withdrawn: string[];
  }
}

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const counted = (page: Page) => page.evaluate(() => window.counted === true);
const gone = (page: Page) => expect(page.locator('div[lang="pt-BR"]')).toHaveCount(0);
const focused = (page: Page) => page.evaluate(() => (document.activeElement?.shadowRoot?.activeElement ?? document.activeElement)?.id);
const look = (page: Page) =>
  page.evaluate(() => {
    const root = document.querySelector('div[lang="pt-BR"]')!.shadowRoot!;
    const dialog = root.querySelector('dialog')!;
    const buttons = [...root.querySelectorAll('button')];
    const styleOf = (name: string) => {
      const each = buttons.find(({ textContent }) => textContent === name)!;
      const { backgroundColor, color, borderColor, fontWeight } = getComputedStyle(each);
      return [backgroundColor, color, borderColor, fontWeight, each.offsetHeight, each.offsetWidth].join();
    };
    return {
      wider: dialog.scrollWidth > dialog.clientWidth || document.documentElement.scrollWidth > innerWidth,
      shortest: Math.min(...buttons.map(({ offsetHeight }) => offsetHeight)),
      hidden: buttons.filter((each) => each.getBoundingClientRect().top < 0 || each.getBoundingClientRect().bottom > innerHeight).length,
      sameWeight: styleOf('Aceitar todos') === styleOf('Rejeitar não necessários'),
      ticked: root.querySelectorAll('input:checked:not(:disabled)').length,
      background: getComputedStyle(dialog).backgroundColor,
    };
  });

for (const colorScheme of ['light', 'dark'] as const) {
  for (const [width, height] of [[320, 640], [360, 740], [768, 900], [1280, 800], [740, 360]] as const) {
    test(`waits for an answer and fits in the screen (${colorScheme}, ${width}x${height})`, async ({ page, service }) => {
      await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
      await page.setViewportSize({ width, height });
      await page.goto(`${service.page}/sobre`);
      await expect(button(page, 'Aceitar todos')).toBeVisible();
      const background = colorScheme === 'dark' ? 'rgb(27, 27, 27)' : 'rgb(255, 255, 255)';
      const good = { wider: false, sameWeight: true, ticked: 0, background, ...(height > 480 && { hidden: 0 }) };
      expect(await look(page)).toMatchObject(good);
      expect((await look(page)).shortest).toBeGreaterThanOrEqual(44);
      expect(await focused(page)).toBe('title');

      for (let times = 0; times < 3; times++) await page.keyboard.press('Escape');
      await page.mouse.click(5, 5);
      await page.mouse.wheel(0, 500);
      await page.waitForTimeout(100);
      await expect(button(page, 'Aceitar todos')).toBeVisible();
      expect(await page.evaluate(() => scrollY)).toBe(0);
      for (let times = 0; times < 8; times++) {
        await page.keyboard.press('Tab');
        expect(await focused(page)).not.toBe('choices');
      }

      await button(page, 'Escolher').click();
      await expect(button(page, 'Voltar')).toBeVisible();
      expect(await look(page)).toMatchObject(good);
      await page.evaluate(() => (document.querySelector('div[lang="pt-BR"]')!.shadowRoot!.querySelector('dialog')!.scrollTop = 1e5));
      await expect(button(page, 'Voltar')).toBeInViewport();
      await button(page, 'Voltar').click();
      await button(page, 'Escolher').click();
      await page.keyboard.press('Escape');
      await expect(button(page, 'Escolher')).toBeVisible();

      await page.mouse.click(5, 5);
      await button(page, 'Rejeitar não necessários').click();
      await gone(page);
      expect(await focused(page)).toBe('choices');
      expect([await counted(page), service.choices.map(({ categories }) => categories)]).toEqual([false, [[]]]);
    });
  }
}

test('what was accepted runs, stays accepted, and stops when it is withdrawn', async ({ page, service }) => {
  await page.goto(`${service.page}/sobre`);
  await button(page, 'Escolher').click();
  await page.getByLabel('Análise').check();
  await button(page, 'Salvar escolhas').click();
  await gone(page);
  expect(await counted(page)).toBe(true);
  expect(service.choices.at(-1)).toMatchObject({ version: '1', categories: ['analise'] });

  await page.reload();
  await expect(page.locator('#state')).toHaveText('chosen');
  expect([await counted(page), await page.evaluate(() => window.cookies.allows('anuncios'))]).toEqual([true, false]);

  await button(page, 'Escolhas de cookies').click();
  await expect(page.getByLabel('Análise')).toBeChecked();
  await Promise.all([page.waitForEvent('load'), button(page, 'Rejeitar não necessários').click()]);
  await expect(page.locator('#state')).toHaveText('chosen');
  // Told again after the page reloaded, when nothing optional is running any more.
  expect([await counted(page), await page.evaluate(() => window.withdrawn)]).toEqual([false, ['analise']]);
});

test('a choice that could not be kept runs nothing, and does not hold who refused', async ({ page, service }) => {
  service.failing = true;
  await page.goto(`${service.page}/sobre`);
  await button(page, 'Aceitar todos').click();
  await expect(page.getByText('Não foi possível guardar sua escolha')).toBeVisible();
  expect(await counted(page)).toBe(false);
  await button(page, 'Rejeitar não necessários').click();
  await gone(page);
  expect(await counted(page)).toBe(false);
});

test('only the arrival moves', async ({ page, service }) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.goto(`${service.page}/sobre`);
  const moving = () =>
    page.evaluate(() => {
      const dialog = document.querySelector('div[lang="pt-BR"]')!.shadowRoot!.querySelector('dialog')!;
      return [getComputedStyle(dialog).animationName, getComputedStyle(dialog, '::backdrop').animationName];
    });
  await expect(button(page, 'Escolher')).toBeVisible();
  expect(await moving()).toEqual(['rise', 'fade']);
  await button(page, 'Escolher').click();
  expect(await moving()).toEqual(['fade', 'none']);
});

test('nothing optional runs in a page with the login', async ({ page, service }) => {
  await page.goto(`${service.page}/juntos`);
  await expect(page.locator('#state')).toHaveText('login');
  expect([await counted(page), await page.evaluate(() => window.cookies.allows('analise'))]).toEqual([false, false]);
});
