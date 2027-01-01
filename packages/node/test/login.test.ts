import { createHash } from 'node:crypto';
import { inspect } from 'node:util';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createCredencial, type Attempt, type Credencial } from '../src/index.js';
import { CLIENT, PERSON, SECRET, Service, STORE } from './service.ts';

const TOKEN = '/realms/a/token';
let service: Service;
let credencial: Credencial;
const create = (more = {}) =>
  createCredencial({ issuer: service.issuer, clientId: CLIENT, clientSecret: SECRET, api: service.url, returnTo: 'https://app.example.com/retorno', home: 'https://app.example.com/', ...more });
/** The address where the login brings the person back. */
const back = ({ state }: Attempt, more: Record<string, string> = {}) => `/retorno?${new URLSearchParams({ state, iss: service.issuer, code: 'code-1', ...more })}`;

async function begin(from = credencial, options = {}) {
  const { url, attempt } = await from.login.start(options);
  service.nonce = attempt.nonce;
  return { url: new URL(url), attempt };
}

beforeEach(async () => {
  service = await new Service().open();
  credencial = create();
});
afterEach(async () => {
  vi.useRealTimers();
  await service.close();
});

describe('start', () => {
  it('sends the person with a challenge, and never the same twice', async () => {
    const { url, attempt } = await begin();
    expect(url.origin + url.pathname).toBe(`${service.issuer}/auth`);
    expect(Object.fromEntries(url.searchParams)).toEqual({
      client_id: CLIENT,
      response_type: 'code',
      scope: 'openid',
      redirect_uri: 'https://app.example.com/retorno',
      state: attempt.state,
      nonce: attempt.nonce,
      code_challenge: createHash('sha256').update(attempt.verifier).digest('base64url'),
      code_challenge_method: 'S256',
    });
    const other = (await begin()).attempt;
    for (const part of ['state', 'nonce', 'verifier'] as const) expect(other[part]).not.toBe(attempt[part]);
  });

  it('may ask for an organization', async () => {
    expect((await begin(credencial, { organization: STORE })).url.searchParams.get('organization')).toBe(STORE);
  });

  it('needs the addresses of the application', async () => {
    await expect(create({ returnTo: undefined }).login.start()).rejects.toThrow(TypeError);
    await expect(create({ home: undefined }).login.endUrl()).rejects.toThrow(TypeError);
  });
});

describe('finish', () => {
  it('says who entered and gives the tokens, after an attempt that was stored as text', async () => {
    const { attempt } = await begin();
    const entered = await credencial.login.finish(back(attempt), JSON.parse(JSON.stringify(attempt)));
    expect(entered).toEqual({ subject: PERSON, name: 'Marina Alves', tokens: { accessToken: expect.any(String), refreshToken: 'refresh-1', idToken: expect.any(String), renewAt: expect.any(Number) } });
    expect(service.asked.find(({ path }) => path === TOKEN)!.body).toEqual({ client_id: CLIENT, client_secret: SECRET, grant_type: 'authorization_code', code: 'code-1', redirect_uri: 'https://app.example.com/retorno', code_verifier: attempt.verifier });
  });

  it('accepts the whole address too', async () => {
    const { attempt } = await begin();
    expect(await credencial.login.finish(new URL(back(attempt), 'https://app.example.com'), attempt)).toMatchObject({ subject: PERSON });
  });

  it('refuses, without using the code, an answer that is not of this attempt', async () => {
    const { attempt } = await begin();
    for (const [address, kept] of [
      [back(attempt), undefined],
      [back(attempt, { state: 'another' }), attempt],
      [back(attempt, { iss: 'https://login.example.com' }), attempt],
      ['/retorno?code=code-1', attempt],
      ['/retorno?code=code-1', {} as Attempt],
      [`/retorno?state=${attempt.state}&code=code-1`, attempt],
    ] as const) {
      await expect(credencial.login.finish(address, kept)).rejects.toMatchObject({ code: 'refused' });
    }
    expect(service.times(TOKEN)).toBe(0);
  });

  it('refuses an identity of another login, application or key', async () => {
    const { attempt } = await begin();
    for (const wrong of [{ nonce: 'another' }, { nonce: undefined }, { aud: 'another' }, { iss: 'https://login.example.com' }, { aud: [CLIENT, 'another'], azp: 'another' }, { exp: 1_000_000 }]) {
      service.extra = wrong;
      await expect(credencial.login.finish(back(attempt), attempt)).rejects.toMatchObject({ code: 'refused' });
    }
  });

  it.each([
    ['access_denied', 'no-access'],
    ['temporarily_unavailable', 'unavailable'],
    ['server_error', 'unavailable'],
    ['invalid_request', 'refused'],
  ])('explains %s', async (error, code) => {
    const { attempt } = await begin();
    const address = `/retorno?${new URLSearchParams({ state: attempt.state, iss: service.issuer, error })}`;
    await expect(credencial.login.finish(address, attempt)).rejects.toMatchObject({ code });
  });

  it('says for which organization the person entered', async () => {
    const withOrganization = create({ organizationClaim: 'tenant_id' });
    const { attempt } = await begin(withOrganization, { organization: STORE });
    service.extra = { tenant_id: STORE };
    expect(await withOrganization.login.finish(back(attempt), attempt)).toMatchObject({ organizationId: STORE });
    for (const wrong of [{}, { tenant_id: PERSON }]) {
      service.extra = wrong;
      await expect(withOrganization.login.finish(back(attempt), attempt)).rejects.toMatchObject({ code: 'refused' });
    }
  });
});

describe('renew', () => {
  const tokens = { accessToken: 'a', refreshToken: 'old-refresh', idToken: 'i', renewAt: 0 };

  it('renews once, with requests at the same time and with one that arrives just after', async () => {
    const [one, two] = await Promise.all([credencial.login.renew(tokens), credencial.login.renew({ ...tokens })]);
    expect(two).toEqual(one);
    expect(await credencial.login.renew({ ...tokens })).toEqual(one);
    expect(service.times(TOKEN)).toBe(1);
    expect(await credencial.login.renew(one)).not.toEqual(one);
  });

  it('follows the clock that it was given', async () => {
    let now = Date.now();
    const { login } = create({ now: () => now });
    await login.renew(tokens);
    now += 10_000;
    await login.renew(tokens);
    expect(service.times(TOKEN)).toBe(2);
  });

  it('does not keep the answer in memory', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    await credencial.login.renew(tokens);
    await vi.advanceTimersByTimeAsync(10_000);
    await credencial.login.renew(tokens);
    expect(service.times(TOKEN)).toBe(2);
  });

  it.each([
    ['the session ended', { status: 400, body: { error: 'invalid_grant' } }, 'sign-in-required'],
    ['the credential is wrong', { status: 401, body: { error: 'invalid_client' } }, 'credential-refused'],
    ['the login is busy', { status: 503, body: { error: 'temporarily_unavailable' } }, 'unavailable'],
    ['there were too many', { status: 429 }, 'unavailable'],
    ['the answer was lost', { status: 200, hang: true }, 'interrupted'],
    ['the login broke in the middle', { status: 500 }, 'interrupted'],
    ['the answer is incomplete', { status: 200, body: { access_token: 'a' } }, 'interrupted'],
  ])('tells when %s', async (_, reply, code) => {
    const late = create({ timeoutMs: 1_000 });
    // It already knows the addresses: only the next answer is late.
    await late.login.start();
    service.replies.set(TOKEN, () => reply);
    await expect(('hang' in reply ? late : credencial).login.renew(tokens)).rejects.toMatchObject({ name: 'CredencialError', code });
  });

  it('can be tried again after it was busy', async () => {
    service.replies.set(TOKEN, () => ({ status: 503 }));
    await expect(credencial.login.renew(tokens)).rejects.toMatchObject({ code: 'unavailable' });
    service.replies.delete(TOKEN);
    expect(await credencial.login.renew(tokens)).toMatchObject({ refreshToken: 'refresh-1' });
  });

  it('never shows what was sent in the error', async () => {
    service.replies.set(TOKEN, () => ({ status: 400, body: { error: 'invalid_grant', error_description: 'old-refresh' } }));
    const error = await credencial.login.renew(tokens).catch((found: unknown) => found);
    const shown = inspect(error, { depth: 9, showHidden: true });
    expect(shown).not.toContain('old-refresh');
    expect(shown).not.toContain(SECRET);
  });
});

it('ends the session in the login and comes back home', async () => {
  const url = new URL(await credencial.login.endUrl({ idToken: 'identity' }));
  expect(url.origin + url.pathname).toBe(`${service.issuer}/logout`);
  expect(Object.fromEntries(url.searchParams)).toEqual({ client_id: CLIENT, post_logout_redirect_uri: 'https://app.example.com/', id_token_hint: 'identity' });
  expect(new URL(await credencial.login.endUrl()).searchParams.has('id_token_hint')).toBe(false);
});
