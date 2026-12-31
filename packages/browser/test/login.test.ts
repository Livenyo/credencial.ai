import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createLogin, LoginError } from '../src/login.js';

const ISSUER = 'https://login.example.com/realms/a';
const HOME = 'https://app.example.com/';
const RETURN = 'https://app.example.com/retorno';
const CLAIM = 'https://app.example.com/organizacao';

let sent: URLSearchParams[];
let claims: Record<string, unknown>;
let wrong: Record<string, unknown>;
let organization: string | undefined;
let answer: () => Promise<Response> | Response;
let endpoints: Record<string, string>;
let discovery: () => Promise<Response> | Response;

const jwt = (payload: object) => `h.${Buffer.from(JSON.stringify(payload)).toString('base64url')}.s`;
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const tokens = () =>
  json({ access_token: jwt({ n: sent.length, [CLAIM]: organization }), refresh_token: `refresh-${sent.length}`, expires_in: 300, id_token: jwt({ iss: ISSUER, sub: 'person', name: 'Joana Conceição', aud: 'page', exp: Date.now() / 1000 + 300, ...claims }) });
const numberOf = (token: string) => (JSON.parse(Buffer.from(token.split('.')[1]!, 'base64url').toString()) as { n: number }).n;
const code = async (promise: Promise<unknown>) => {
  const error = await promise.then(() => undefined, (reason: unknown) => reason);
  expect(error).toBeInstanceOf(LoginError);
  // Nothing that a log could leak.
  expect(String((error as Error).stack) + JSON.stringify(error)).not.toMatch(/refresh-|good|Joana|h\.eyJ/);
  return (error as LoginError).code;
};

beforeEach(() => {
  [sent, claims, wrong, organization, answer] = [[], {}, {}, undefined, tokens];
  endpoints = { issuer: ISSUER, authorization_endpoint: `${ISSUER}/auth`, token_endpoint: `${ISSUER}/token`, end_session_endpoint: `${ISSUER}/logout` };
  discovery = () => json(endpoints);
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    expect(init).toMatchObject({ credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer' });
    if (String(input).endsWith('/openid-configuration')) return discovery();
    sent.push(new URLSearchParams(init!.body as URLSearchParams));
    return answer();
  });
});
afterEach(() => void vi.restoreAllMocks());

function tab({ at = HOME, stored = new Map<string, string>(), organizationClaim }: { at?: string; stored?: Map<string, string>; organizationClaim?: string } = {}) {
  const left: { url: URL; replace: boolean }[] = [];
  const page = { at, now: Date.now() };
  const storage = { getItem: (name: string) => stored.get(name) ?? null, setItem: (name: string, value: string) => void stored.set(name, value), removeItem: (name: string) => void stored.delete(name) };
  const login = createLogin(
    { issuer: ISSUER, clientId: 'page', returnTo: RETURN, home: HOME, ...(organizationClaim && { organizationClaim }) },
    { address: () => page.at, rewrite: (url) => void (page.at = url), leave: (url, { replace }) => void left.push({ url: new URL(url), replace }), storage, now: () => page.now },
  );
  return { login, left, stored, page };
}
/** The login answered, and the page opened again in the same tab. */
function back({ left, stored }: ReturnType<typeof tab>, query: string, more: { organizationClaim?: string } = {}) {
  const params = left.at(-1)!.url.searchParams;
  claims = { nonce: params.get('nonce'), ...wrong };
  return tab({ at: `${RETURN}?${query}&state=${params.get('state')}&iss=${encodeURIComponent(ISSUER)}`, stored, ...more });
}
async function enter(from = HOME, more: { organizationClaim?: string } = {}) {
  const before = tab({ at: from, ...more });
  await before.login.start();
  const page = back(before, 'code=good', more);
  expect(await page.login.open()).toBe('in');
  return { ...page, sentTo: before.left[0]!.url.searchParams };
}

describe('entering', () => {
  it('sends a challenge, exchanges the code without a secret and keeps no token in the tab', async () => {
    const { login, sentTo, stored } = await enter();
    expect(Object.fromEntries(sentTo)).toMatchObject({ client_id: 'page', response_type: 'code', redirect_uri: RETURN, code_challenge_method: 'S256' });
    expect([sentTo.get('prompt'), sentTo.get('organization')]).toEqual([null, null]);
    expect(Object.fromEntries(sent[0]!)).toEqual({ client_id: 'page', grant_type: 'authorization_code', code: 'good', redirect_uri: RETURN, code_verifier: expect.any(String) });
    expect(createHash('sha256').update(sent[0]!.get('code_verifier')!).digest('base64url')).toBe(sentTo.get('code_challenge'));
    expect(login.person).toEqual({ id: 'person', name: 'Joana Conceição' });
    expect(numberOf(await login.token())).toBe(1);
    expect([...stored]).toEqual([['credencial.entered', '{}']]);
  });

  it('comes back to the page where the person was, and the code leaves the address before it is used', async () => {
    const before = tab({ at: 'https://app.example.com/pedidos/5?aba=itens#fim' });
    await before.login.start();
    const page = back(before, 'code=good');
    let seen = '';
    answer = () => ((seen = page.page.at), tokens());
    expect(await page.login.open()).toBe('in');
    expect(seen).toBe('https://app.example.com/pedidos/5?aba=itens#fim');
    expect(sent.length).toBe(1);
  });

  it('asks once when the page opens twice', async () => {
    const before = tab();
    await before.login.start();
    const { login } = back(before, 'code=good');
    expect(await Promise.all([login.open(), login.open()])).toEqual(['in', 'in']);
    expect(sent.length).toBe(1);
  });

  it.each([
    ['another state', 'code=good&state=x&iss=' + ISSUER],
    ['another issuer', 'code=good&state=STATE&iss=https://other'],
    ['no issuer', 'code=good&state=STATE'],
    ['a refusal', 'error=invalid_request&state=STATE&iss=' + ISSUER],
  ])('refuses a return with %s, and only once', async (_, query) => {
    const { login, left, stored } = tab();
    await login.start();
    const at = `${RETURN}?${query.replace('STATE', left[0]!.url.searchParams.get('state')!)}`;
    const page = tab({ at, stored });
    expect(await code(page.login.open())).toBe('refused');
    expect([sent, [...stored], page.page.at.includes('good')]).toEqual([[], [], false]);
    expect(await code(tab({ at, stored }).login.open())).toBe('refused');
  });

  it.each([
    ['another login', { nonce: 'other' }],
    ['another client', { aud: 'other' }],
    ['another issuer', { iss: 'https://other' }],
    ['the past', { exp: 1 }],
  ])('refuses the token of %s', async (_, claimsOfAnother) => {
    const before = tab();
    await before.login.start();
    wrong = claimsOfAnother;
    const { login, stored } = back(before, 'code=good');
    expect(await code(login.open())).toBe('refused');
    expect(await code(login.token())).toBe('sign-in-required');
    expect([login.person, stored.size]).toEqual([undefined, 0]);
  });

  it('tells who has no access from a login that does not answer', async () => {
    const denied = tab();
    await denied.login.start();
    expect(await code(back(denied, 'error=access_denied').login.open())).toBe('no-access');
    const down = tab();
    await down.login.start();
    expect(await code(back(down, 'error=temporarily_unavailable').login.open())).toBe('unavailable');
    const lost = tab();
    await lost.login.start();
    answer = () => Promise.reject(new TypeError('network'));
    expect(await code(back(lost, 'code=good').login.open())).toBe('unavailable');
  });

  it('never sends a code twice, even when the page opens again after a failure', async () => {
    const before = tab();
    await before.login.start();
    answer = () => Promise.reject(new TypeError('network'));
    const { login } = back(before, 'code=good');
    expect(await code(login.open())).toBe('unavailable');
    answer = tokens;
    // Nobody had entered in this tab, so the person starts again.
    expect([await login.open(), sent.length]).toEqual(['out', 1]);
  });

  it('gives the same refusal when the page opens again', async () => {
    const before = tab();
    await before.login.start();
    const { login } = back(before, 'error=access_denied');
    expect([await code(login.open()), await code(login.open())]).toEqual(['no-access', 'no-access']);
  });
});

describe('a reload', () => {
  it('asks for the session again without a form, and stops when it ended', async () => {
    expect(await tab().login.open()).toBe('out');
    const { stored } = await enter();
    const reloaded = tab({ at: 'https://app.example.com/pedidos', stored });
    expect(await reloaded.login.open()).toBe('leaving');
    expect([reloaded.left[0]!.url.searchParams.get('prompt'), reloaded.left[0]!.replace]).toEqual(['none', true]);
    const ended = back(reloaded, 'error=login_required');
    expect([await ended.login.open(), ended.page.at]).toEqual(['out', 'https://app.example.com/pedidos']);
    // It does not go around for ever.
    const last = tab({ stored });
    expect([await last.login.open(), last.left]).toEqual(['out', []]);
  });

  it('keeps asking when the login was only out of reach', async () => {
    const { stored } = await enter();
    const reloaded = tab({ stored });
    await reloaded.login.open();
    expect(await code(back(reloaded, 'error=temporarily_unavailable').login.open())).toBe('unavailable');
    expect(await tab({ stored }).login.open()).toBe('leaving');
  });

  it('tries again when the login was out of reach, once for calls at the same time', async () => {
    const { stored } = await enter();
    const { login, left } = tab({ stored });
    const reach = vi.fn(() => Promise.reject(new TypeError('network')));
    discovery = reach;
    expect(await Promise.all([code(login.open()), code(login.open())])).toEqual(['unavailable', 'unavailable']);
    expect([reach.mock.calls.length, left]).toEqual([1, []]);
    discovery = () => json(endpoints);
    expect(await Promise.all([login.open(), login.open()])).toEqual(['leaving', 'leaving']);
    expect(await login.open()).toBe('leaving');
    expect(left.length).toBe(1);
  });

  it('goes back to the same organization, and never to another in silence', async () => {
    organization = 'org-1';
    const more = { organizationClaim: CLAIM };
    const { login, stored } = await enter(HOME, more);
    expect(login.organization).toBe('org-1');
    const reloaded = tab({ stored, ...more });
    await reloaded.login.open();
    expect(reloaded.left[0]!.url.searchParams.get('organization')).toBe('org-1');
    organization = 'org-2';
    expect(await code(back(reloaded, 'code=good', more).login.open())).toBe('refused');
  });

  it('lets the person choose another organization, or enter straight into one', async () => {
    organization = 'org-1';
    const { login, left } = await enter(HOME, { organizationClaim: CLAIM });
    await login.start();
    await login.start({ organization: 'org-2' });
    expect(left.map(({ url }) => [url.searchParams.get('organization'), url.searchParams.get('prompt')])).toEqual([[null, null], ['org-2', null]]);
  });
});

describe('the renewal', () => {
  it('happens once for calls at the same time, and always with the newest token', async () => {
    const { login, page } = await enter();
    page.now += 280_000;
    expect((await Promise.all([login.token(), login.token()])).map(numberOf)).toEqual([2, 2]);
    page.now += 280_000;
    expect(numberOf(await login.token())).toBe(3);
    expect(sent.map((form) => form.get('refresh_token'))).toEqual([null, 'refresh-1', 'refresh-2']);
  });

  it.each([503, 429])('tries the same token again after %i, which did not use it', async (status) => {
    const { login, page } = await enter();
    page.now += 280_000;
    answer = () => json({}, status);
    expect(await code(login.token())).toBe('unavailable');
    answer = tokens;
    expect(numberOf(await login.token())).toBe(3);
    expect(sent[2]!.get('refresh_token')).toBe('refresh-1');
  });

  it.each([
    ['no answer', () => Promise.reject(new TypeError('network'))],
    ['a broken answer', () => new Response('<html>')],
    ['an answer without tokens', () => json({})],
    ['a failure on the way', () => json({}, 502)],
  ])('never sends the token twice after %s', async (_, failure) => {
    const { login, page, left, stored } = await enter();
    page.now += 280_000;
    answer = failure;
    expect(await code(login.token())).toBe('interrupted');
    answer = tokens;
    expect(await code(login.token())).toBe('interrupted');
    expect(sent.length).toBe(2);
    await login.resume();
    expect(left[0]!.url.searchParams.get('prompt')).toBe('none');
    expect(await back({ login, page, left, stored }, 'code=good').login.open()).toBe('in');
  });

  it('forgets the person when the login refuses', async () => {
    const { login, page, stored } = await enter();
    page.now += 280_000;
    answer = () => json({ error: 'invalid_grant' }, 400);
    expect(await code(login.token())).toBe('sign-in-required');
    expect([login.person, stored.size]).toEqual([undefined, 0]);
  });
});

describe('leaving', () => {
  it('goes through the login and comes back to the start', async () => {
    const { login, left, stored } = await enter();
    await login.end();
    const { searchParams, pathname } = left[0]!.url;
    expect([pathname, searchParams.get('post_logout_redirect_uri'), searchParams.get('client_id')]).toEqual(['/realms/a/logout', HOME, 'page']);
    expect(searchParams.get('id_token_hint')).toMatch(/^h\./);
    expect([login.person, stored.size]).toEqual([undefined, 0]);
  });

  it('forgets the tokens at once, and a renewal on the way does not bring them back', async () => {
    const { login, page, stored } = await enter();
    page.now += 280_000;
    let arrive!: (response: Response) => void;
    answer = () => new Promise<Response>((resolve) => (arrive = resolve));
    const renewal = login.token();
    await vi.waitFor(() => expect(sent.length).toBe(2));
    const leaving = login.end();
    expect([login.person, stored.size]).toEqual([undefined, 0]);
    arrive(tokens());
    expect(await code(renewal)).toBe('sign-in-required');
    await leaving;
    expect(login.person).toBeUndefined();
  });

  it('says when the session in Credencial.ai is still open', async () => {
    const { login, stored } = tab({ stored: new Map([['credencial.entered', '{}']]) });
    discovery = () => json({}, 503);
    expect(await code(login.end())).toBe('unavailable');
    expect(stored.size).toBe(0);
  });
});

describe('the addresses', () => {
  const options = { issuer: ISSUER, clientId: 'page', returnTo: RETURN, home: HOME };
  const page = { address: () => HOME, rewrite: () => {}, leave: () => {}, storage: { getItem: () => null, setItem: () => {}, removeItem: () => {} }, now: Date.now };

  it('need HTTPS, except in the own computer', () => {
    for (const wrong of ['http://login.example.com/realms/a', 'http://localhost.example.com', '/retorno', 'javascript:alert(1)', '']) for (const name of ['issuer', 'returnTo', 'home']) expect(() => createLogin({ ...options, [name]: wrong }, page)).toThrow(TypeError);
    for (const local of ['http://localhost:8080/realms/a', 'http://127.0.0.1:8080/realms/a']) expect(() => createLogin({ ...options, issuer: local }, page)).not.toThrow();
  });

  it.each(['authorization_endpoint', 'token_endpoint', 'end_session_endpoint', 'issuer'])('never sends anything to another place that the login names in %s', async (name) => {
    endpoints[name] = 'https://other.example.com/x';
    const { login, left } = tab();
    expect(await code(login.start())).toBe('refused');
    expect(left).toEqual([]);
  });

  it('are asked for again after a failure', async () => {
    const { login, left } = tab();
    discovery = () => Promise.reject(new TypeError('network'));
    expect(await code(login.start())).toBe('unavailable');
    discovery = () => json(endpoints);
    await login.start();
    expect(left.length).toBe(1);
  });
});

it('has no dependency, and runs with a policy that forbids code in text', () => {
  const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as Record<string, unknown>;
  expect([manifest['dependencies'], manifest['peerDependencies']]).toEqual([undefined, undefined]);
  const source = readFileSync(new URL('../src/login.js', import.meta.url), 'utf8');
  expect(source).not.toMatch(/\beval\b|new Function|innerHTML|\bimport\b(?!\()|localStorage\./);
});
