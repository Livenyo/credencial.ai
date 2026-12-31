import { readFileSync } from 'node:fs';
import { Window } from 'happy-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createConsent, type CookieNotice } from '../src/consent.js';
import { createLogin } from '../src/login.js';

const API = 'https://api.example.com';
const KEPT = 'credencial.cookies';
const DAY = 86_400_000;
const SCRIPTS = `
  <script type="text/plain" data-credencial="analise" data-src="https://a.example.com/a.js" crossorigin="anonymous" integrity="sha256-x"></script>
  <script type="text/plain" data-credencial="anuncios">window.ads = 1</script>
  <script type="text/plain" data-credencial="outra" data-src="https://a.example.com/o.js"></script>`;
const NAMES = ['title', 'intro', 'optional', 'policy', 'accept', 'reject', 'choose', 'choices', 'always', 'term', 'recipients', 'save', 'back', 'controller', 'contact', 'rightsTitle', 'code'];
const use = (name: string) => ({ name, purpose: `Para ${name} <b>x</b>`, term: `Prazo ${name}`, recipients: `Destino ${name}` });
const notice = (version = '1.1') =>
  ({
    version, draft: false, validDays: 180, company: 'Empresa', contact: { name: 'Ana', email: 'ana@example.com' }, policyUrl: 'https://empresa.example.com/privacidade',
    necessary: use('Necessários'), categories: [{ id: 'analise', ...use('Análise') }, { id: 'anuncios', ...use('Anúncios') }],
    texts: { ...Object.fromEntries(NAMES.map((name) => [name, `t:${name}`])), rights: ['Direito 1', 'Direito 2'] },
  }) as CookieNotice;

let served: () => Response | Promise<Response>;
let answer: (body: { version: string; categories: string[]; code: string }) => Response | Promise<Response>;
let sent: { version: string; categories: string[]; code: string }[];
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const nothing = (status = 204) => new Response(null, { status });

beforeEach(() => {
  [served, answer, sent] = [() => json(notice()), () => nothing(), []];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    expect(init).toMatchObject({ credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer' });
    if (init?.method !== 'POST') {
      expect(String(input)).toBe(`${API}/v1/cookie-notices/empresa`);
      return served();
    }
    // The code never goes in the address.
    expect(String(input)).toBe(`${API}/v1/cookie-notices/empresa/choices`);
    sent.push(JSON.parse(init.body as string));
    return answer(sent.at(-1)!);
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  for (const name of ['credencial.login', 'credencial.optional']) delete (globalThis as Record<symbol, unknown>)[Symbol.for(name)];
});

/** A page that opens. With the same `stored`, it is the same browser. */
function visit({ stored = new Map<string, string>(), now = Date.parse('2027-01-10T12:00:00Z'), forbidden = false } = {}) {
  const window = new Window({ url: 'https://app.example.com/' });
  const document = window.document as unknown as Document;
  document.body.innerHTML = `<main>Página</main>${SCRIPTS}`;
  const told: string[][] = [];
  const accepted: string[][] = [];
  const state = { reloads: 0, otherTab: (() => {}) as (key: string | null) => void };
  // As the browser that forbids it.
  const storage = { getItem: (name: string) => (forbidden ? null : (stored.get(name) ?? null)), setItem: (name: string, value: string) => void (forbidden || stored.set(name, value)) };
  const consent = createConsent(
    { api: `${API}/`, tenant: 'empresa', onAccept: (list) => void accepted.push(list), onWithdraw: (list) => void told.push(list) },
    { document, storage, reload: () => void state.reloads++, now: () => now, onStorage: (listener) => void (state.otherTab = listener) },
  );
  const root = () => document.querySelector('div[lang]')?.shadowRoot;
  const text = () => root()?.textContent ?? '';
  const button = (name: string) => [...(root()?.querySelectorAll('button') ?? [])].find((each) => each.textContent === `t:${name}` || each.getAttribute('aria-label') === `t:${name}`)!;
  const press = async (name: string) => {
    button(name).click();
    await vi.waitFor(() => expect(root()?.querySelector('[aria-busy]') ?? null).toBeNull());
  };
  const running = () => [...document.querySelectorAll('script:not([type="text/plain"])')].map((script) => script.getAttribute('src') ?? script.textContent);
  const kept = () => JSON.parse(stored.get(KEPT) ?? 'null');
  const tick = (id: string) => root()!.querySelector<HTMLInputElement>(`input[name="${id}"]`)!;
  const dismiss = () => root()!.querySelector('dialog')!.dispatchEvent(new (window as unknown as { Event: typeof Event }).Event('cancel', { cancelable: true }));
  const locks = () => document.adoptedStyleSheets.length;
  return { consent, document, dismiss, locks, root, text, button, press, running, kept, tick, told, accepted, state, stored };
}
async function chosen(name: 'accept' | 'reject', options: Parameters<typeof visit>[0] = {}) {
  const page = visit(options);
  expect(await page.consent.open()).toBe('asking');
  await page.press(name);
  return page;
}

describe('the notice', () => {
  it('asks before anything optional runs, with three answers of the same weight (CA2, CA4)', async () => {
    const page = visit();
    expect(await page.consent.open()).toBe('asking');
    expect(page.running()).toEqual([]);
    expect(page.consent.allows('analise')).toBe(false);
    const [accept, reject, choose] = ['accept', 'reject', 'choose'].map(page.button);
    // To accept is never easier than to refuse.
    expect(accept!.className).toBe(reject!.className);
    expect(accept!.parentElement).toBe(choose!.parentElement);
    expect(page.document.body.firstElementChild).toBe(page.document.querySelector('div[lang="pt-BR"]'));
    const dialog = page.root()!.querySelector('dialog')!;
    expect([dialog.open, dialog.getAttribute('aria-labelledby')]).toEqual([true, 'title']);
    // The focus starts in the title, so no key answers by accident.
    expect(dialog.querySelector('[autofocus]')!.id).toBe('title');
  });

  it('waits for an answer: nothing closes it, and the page behind does not scroll', async () => {
    const page = visit();
    const before = page.locks();
    await page.consent.open();
    expect(page.root()!.querySelectorAll('button').length).toBe(3);
    expect(page.locks()).toBe(before + 1);
    expect(page.dismiss()).toBe(false);
    expect(page.root()!.querySelector('dialog')!.open).toBe(true);
    // The browser may close it without asking, as when Esc is pressed twice.
    page.root()!.querySelector('dialog')!.close();
    await vi.waitFor(() => expect(page.root()!.querySelector('dialog')!.open).toBe(true));
    expect([page.running(), sent, page.kept()]).toEqual([[], [], null]);
    await page.press('reject');
    expect([page.root(), page.locks()]).toEqual([undefined, before]);
  });

  it('gives the focus back, also when it had left the buttons', async () => {
    const page = visit();
    const link = page.document.body.appendChild(page.document.createElement('button'));
    link.focus();
    await page.consent.open();
    await page.press('choose');
    await page.press('back');
    (page.document.activeElement as HTMLElement | null)?.blur();
    await page.press('reject');
    expect(page.document.activeElement).toBe(link);
  });

  it('writes what comes from the tenant only as text (CA1)', async () => {
    const page = visit();
    await page.consent.open();
    await page.press('choose');
    expect(page.text()).toContain('Para Análise <b>x</b>');
    expect(page.root()!.querySelector('b')).toBeNull();
  });

  it('says when it is a draft', async () => {
    served = () => json({ ...notice(), draft: true });
    const page = visit();
    await page.consent.open();
    expect(page.text()).toContain('Minuta, sem validade jurídica');
  });

  it('the choices say who decides, whom to ask, the rights, and start off (CA2, CA3)', async () => {
    const page = visit();
    await page.consent.open();
    await page.press('choose');
    for (const part of ['Empresa', 'Ana', 'ana@example.com', 'Direito 1', 'Direito 2', 'Prazo Análise', 'Destino Anúncios', 'Prazo Necessários']) expect(page.text()).toContain(part);
    expect([page.tick('analise').checked, page.tick('anuncios').checked]).toEqual([false, false]);
    const always = page.root()!.querySelector<HTMLInputElement>('input:disabled')!;
    expect(always.checked).toBe(true);
    // Going back is not an answer either, by the button or by the keyboard, so it is not among the answers.
    expect([page.button('back').textContent, page.button('back').closest('.actions')]).toEqual(['×', null]);
    expect([...page.root()!.querySelectorAll('.actions button')].map((each) => each.textContent)).toEqual(['t:save', 't:accept', 't:reject']);
    await page.press('back');
    expect(page.button('accept')).toBeTruthy();
    await page.press('choose');
    page.dismiss();
    expect(page.button('choose')).toBeTruthy();
    expect(sent).toEqual([]);
  });

  it('the choices opened by the person close without an answer, and give the page back', async () => {
    const { stored } = await chosen('accept');
    const page = visit({ stored });
    await page.consent.open();
    const before = page.locks();
    for (const leave of [() => page.press('back'), () => page.dismiss(), () => page.root()!.querySelector('dialog')!.close()]) {
      await page.consent.choose();
      expect(page.locks()).toBe(before + 1);
      await leave();
      await vi.waitFor(() => expect([page.root(), page.locks()]).toEqual([undefined, before]));
    }
    expect([sent.length, page.kept().categories]).toEqual([1, ['analise', 'anuncios']]);
  });
});

describe('a choice', () => {
  it('runs only what was accepted, as it was written in the page', async () => {
    const page = visit();
    await page.consent.open();
    await page.press('choose');
    page.tick('analise').checked = true;
    await page.press('save');
    expect(sent).toEqual([{ version: '1.1', categories: ['analise'], code: expect.stringMatching(/^[0-9a-f]{32}$/) }]);
    expect(page.running()).toEqual(['https://a.example.com/a.js']);
    const script = page.document.querySelector('script[src]')!;
    expect([script.getAttribute('integrity'), script.getAttribute('crossorigin'), script.hasAttribute('data-src'), script.hasAttribute('async')]).toEqual(['sha256-x', 'anonymous', false, false]);
    expect([page.consent.allows('analise'), page.consent.allows('anuncios'), page.accepted, page.root()]).toEqual([true, false, [['analise']], undefined]);
  });

  it('is remembered for its days, and only for the version that was read (CA6, CA7)', async () => {
    const start = Date.parse('2027-01-10T12:00:00Z');
    const { stored } = await chosen('accept', { now: start });
    const open = async (days: number) => {
      const page = visit({ stored: new Map(stored), now: start + days * DAY });
      return [await page.consent.open(), page.running().length];
    };
    expect(await open(179)).toEqual(['chosen', 2]);
    expect(await open(180)).toEqual(['asking', 0]);
    served = () => json(notice('1.2'));
    expect(await open(1)).toEqual(['asking', 0]);
    expect(sent.length).toBe(1);
  });

  it('that refuses is remembered too', async () => {
    const page = await chosen('reject');
    expect([sent[0]!.categories, page.running(), page.kept().categories]).toEqual([[], [], []]);
    const next = visit({ stored: page.stored });
    expect([await next.consent.open(), next.running(), next.root()]).toEqual(['chosen', [], undefined]);
  });

  it('that could not be kept releases nothing (CA8)', async () => {
    for (const failure of [() => nothing(500), () => nothing(429), () => Promise.reject(new TypeError('network'))]) {
      answer = failure;
      const page = await chosen('accept');
      expect([page.running(), page.consent.allows('analise'), page.kept()]).toEqual([[], false, null]);
      expect(page.root()!.querySelector('[role="alert"]')!.textContent).toContain('Não foi possível guardar');
      // The person tries again. The library never does.
      expect(sent.length).toBe(1);
      answer = () => nothing();
      await page.press('accept');
      expect(page.running().length).toBe(2);
      sent = [];
    }
  });

  it('that refuses does not hold the person when it could not be kept', async () => {
    answer = () => nothing(500);
    const page = await chosen('reject');
    expect([page.root(), page.running(), page.kept()]).toEqual([undefined, [], null]);
  });

  it('is made again when the notice changed meanwhile', async () => {
    const page = visit();
    await page.consent.open();
    served = () => json(notice('1.2'));
    answer = ({ version }) => nothing(version === '1.2' ? 204 : 409);
    await page.press('accept');
    expect([page.running(), page.text().includes('O aviso mudou')]).toEqual([[], true]);
    await page.press('accept');
    expect([page.running().length, page.kept().version]).toEqual([2, '1.2']);
  });

  it('is asked in every page when the browser keeps nothing', async () => {
    const page = await chosen('accept', { forbidden: true });
    expect(page.running().length).toBe(2);
    expect(await visit({ forbidden: true }).consent.open()).toBe('asking');
  });

  it.each(['{', 'null', '{"code":"x"}', '{"code":"' + 'a'.repeat(32) + '","until":9e15,"version":"1.1","categories":"analise"}'])('ignores what is not a choice: %s', async (value) => {
    const page = visit({ stored: new Map([[KEPT, value]]) });
    expect([await page.consent.open(), page.running()]).toEqual(['asking', []]);
  });
});

describe('without the notice', () => {
  it.each([
    ['nothing answers', () => Promise.reject(new TypeError('network'))],
    ['there is none', () => json({}, 404)],
    ['it is not one', () => json({ ...notice(), categories: 'x' })],
    ['a text is missing', () => json({ ...notice(), texts: { ...notice().texts, reject: undefined } })],
    ['the policy is a script', () => json({ ...notice(), policyUrl: 'javascript:alert(1)' })],
  ])('nothing optional runs when %s, even for who accepted before (CA4)', async (_, failure) => {
    const { stored } = await chosen('accept');
    served = failure;
    const page = visit({ stored });
    expect([await page.consent.open(), page.running(), page.consent.allows('analise'), page.root()]).toEqual(['unavailable', [], false, undefined]);
    expect(await page.consent.choose()).toBe(false);
    served = () => json(notice());
    expect(await page.consent.choose()).toBe(true);
  });
});

describe('withdrawing (CA5)', () => {
  const back = async (stored: Map<string, string>) => {
    const page = visit({ stored });
    expect(await page.consent.open()).toBe('chosen');
    expect(await page.consent.choose()).toBe(true);
    return page;
  };

  it('is as simple as accepting, tells the application before and after the page reloads, and keeps the code', async () => {
    const { stored } = await chosen('accept');
    const page = await back(stored);
    expect([page.tick('analise').checked, page.text().includes(sent[0]!.code)]).toEqual([true, true]);
    await page.press('reject');
    expect([page.told, page.state.reloads, page.consent.allows('analise')]).toEqual([[['analise', 'anuncios']], 1, false]);
    expect(sent[1]).toEqual({ version: '1.1', categories: [], code: sent[0]!.code });
    const next = visit({ stored });
    expect([await next.consent.open(), next.running(), next.told]).toEqual(['chosen', [], [['analise', 'anuncios']]]);
    const last = visit({ stored });
    await last.consent.open();
    expect(last.told).toEqual([]);
  });

  it('of one category leaves the other', async () => {
    const { stored } = await chosen('accept');
    const page = await back(stored);
    page.tick('anuncios').checked = false;
    await page.press('save');
    const next = visit({ stored });
    expect([await next.consent.open(), next.running(), next.told]).toEqual(['chosen', ['https://a.example.com/a.js'], [['anuncios']]]);
  });

  it('is in force even when it could not be kept, and the notice comes back', async () => {
    const { stored } = await chosen('accept');
    answer = () => Promise.reject(new TypeError('network'));
    const page = await back(stored);
    await page.press('reject');
    expect([page.told.length, page.state.reloads]).toEqual([1, 1]);
    const next = visit({ stored });
    expect([await next.consent.open(), next.running()]).toEqual(['asking', []]);
    answer = () => nothing();
    await next.press('reject');
    // The same code, so that the two records can be found together.
    expect(sent.at(-1)!.code).toBe(sent[0]!.code);
  });

  it('does not wait for the answer to be in force', async () => {
    const { stored } = await chosen('accept');
    const page = await back(stored);
    let finish = () => {};
    answer = () => new Promise((resolve) => (finish = () => resolve(nothing())));
    page.button('reject').click();
    await vi.waitFor(() => expect(sent.length).toBe(2));
    expect([page.consent.allows('analise'), page.kept().categories, page.told.length]).toEqual([false, [], 1]);
    finish();
    await vi.waitFor(() => expect(page.state.reloads).toBe(1));
  });

  it('reaches the other tabs', async () => {
    const page = await chosen('accept');
    const kept = page.kept();
    page.state.otherTab('another');
    page.state.otherTab(KEPT);
    expect(page.state.reloads).toBe(0);
    page.stored.set(KEPT, JSON.stringify({ ...kept, categories: ['anuncios'] }));
    page.state.otherTab(KEPT);
    expect(page.consent.allows('anuncios')).toBe(false);
    await vi.waitFor(() => expect(page.state.reloads).toBe(1));
    expect(page.told).toEqual([['analise']]);
  });
});

describe('with the login in the same page (CA4)', () => {
  const login = () => createLogin({ issuer: 'https://login.example.com/a', clientId: 'page', returnTo: 'https://app.example.com/retorno', home: 'https://app.example.com/' }, {} as never);

  it('nothing optional runs, but the person can still change the choices', async () => {
    const { stored } = await chosen('accept');
    delete (globalThis as Record<symbol, unknown>)[Symbol.for('credencial.optional')];
    login();
    const page = visit({ stored });
    expect([await page.consent.open(), page.running(), page.consent.allows('analise')]).toEqual(['login', [], false]);
    expect(await page.consent.choose()).toBe(true);
    await page.press('save');
    expect(page.running()).toEqual([]);
  });

  it('the login does not start where something optional already ran', async () => {
    await chosen('reject');
    expect(login).not.toThrow();
    delete (globalThis as Record<symbol, unknown>)[Symbol.for('credencial.login')];
    await chosen('accept');
    expect(login).toThrow(/createLogin before/);
  });
});

it.each([{ api: 'http://api.example.com', tenant: 'empresa' }, { api: '/api', tenant: 'empresa' }, { api: API, tenant: '../x' }])('refuses %j', (options) => {
  expect(() => createConsent(options, {} as never)).toThrow(TypeError);
});

it('has no import, and runs with a policy that forbids code and styles in text', () => {
  const source = readFileSync(new URL('../src/consent.js', import.meta.url), 'utf8');
  expect(source).not.toMatch(/\beval\b|new Function|innerHTML|\bimport\b(?!\()|style=|\.style\b/);
});

it('moves only when it arrives in the page, and never for who asked for less motion', async () => {
  const page = visit();
  const arriving = () => page.root()!.querySelector('dialog')!.classList.contains('arriving');
  await page.consent.open();
  expect(arriving()).toBe(true);
  await page.press('choose');
  expect(arriving()).toBe(false);
  await page.press('back');
  expect(arriving()).toBe(false);
  await page.press('reject');
  await page.consent.choose();
  expect(arriving()).toBe(true);
  const source = readFileSync(new URL('../src/consent.js', import.meta.url), 'utf8');
  const [before, after] = source.split('@media (prefers-reduced-motion: no-preference) {') as [string, string];
  expect(before).not.toMatch(/animation|transition/);
  expect(after.slice(after.search(/\r?\n}/))).not.toMatch(/animation:|transition:/);
});

it('has a colour for browsers without light-dark, which is used only where it exists', () => {
  const source = readFileSync(new URL('../src/consent.js', import.meta.url), 'utf8');
  const [before, after] = source.split('@supports (color: light-dark(#000, #fff)) {') as [string, string];
  expect(before).not.toContain('light-dark(');
  const names = (text: string) => [...text.matchAll(/(--[a-z-]+): /g)].map(([, name]) => name);
  const themed = after.slice(0, after.indexOf('\n}'));
  expect(names(themed).length).toBeGreaterThan(0);
  expect(names(before)).toEqual(names(themed));
  // The theme is of the person's system, whatever the page uses.
  expect(themed).toContain('color-scheme: light dark;');
  expect(source).not.toContain('color-scheme: inherit');
  expect(after.slice(themed.length)).not.toContain('light-dark(');
});
