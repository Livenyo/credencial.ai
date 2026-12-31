import type { createLogin } from '../src/login.js';
import { expect, test } from './service.js';

declare global {
  interface Window {
    login: ReturnType<typeof createLogin>;
  }
}

test('a person enters, reloads without losing the session, and leaves', async ({ page, service }) => {
  const state = page.locator('#state');
  await page.goto(`${service.page}/entrar?tela=pedidos`);
  await expect(state).toHaveText('out');

  await page.evaluate(() => window.login.start());
  await expect(state).toHaveText('in');
  // Back where the person was, and the code is out of the address.
  expect(page.url()).toBe(`${service.page}/entrar?tela=pedidos`);
  expect(await page.evaluate(() => window.login.person)).toEqual({ id: 'person', name: 'Joana Conceição' });
  const token = await page.evaluate(() => window.login.token());
  expect(token).toMatch(/^h\./);
  // No token stays where another script could find it.
  expect(await page.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }, document.cookie]))).not.toMatch(/h\.|refresh/);

  await page.reload();
  await expect(state).toHaveText('in');

  await page.evaluate(() => window.login.end());
  await expect(state).toHaveText('out');
  expect(service.inside).toBe(false);
});

test('an answer that this tab did not ask for is refused', async ({ page, service }) => {
  await page.goto(`${service.page}/retorno?code=stolen&state=other&iss=other`);
  await expect(page.locator('#state')).toHaveText('refused');
  expect(page.url()).toBe(`${service.page}/retorno`);
});
