import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createCredencial, CredencialError, type Attempt, type Credencial } from '../src/index.js';
import { AUDIENCE, CLIENT, PERSON, SECRET, Service, shown, STORE } from './service.ts';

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
  vi.restoreAllMocks();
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
    expect((await begin(create({ organizationClaim: 'tenant_id' }), { organization: STORE })).url.searchParams.get('organization')).toBe(STORE);
    // Without the field in the token, the login would ignore it and nothing would say so.
    await expect(credencial.login.start({ organization: STORE })).rejects.toThrow(TypeError);
  });

  it('needs the addresses of the application', async () => {
    await expect(create({ returnTo: undefined }).login.start()).rejects.toThrow(TypeError);
    await expect(create({ home: undefined }).login.endUrl()).rejects.toThrow(TypeError);
  });
});

describe('finish', () => {
  it('says who entered and gives the tokens, after an attempt that was stored as text', async () => {
    const now = Date.now();
    const exact = create({ now: () => now });
    const { attempt } = await begin(exact);
    const entered = await exact.login.finish(back(attempt), JSON.parse(JSON.stringify(attempt)));
    expect(entered).toEqual({ subject: PERSON, name: 'Marina Alves', tokens: { accessToken: expect.any(String), refreshToken: 'refresh-1', idToken: expect.any(String), renewAt: now + 270_000 } });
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
      [back(attempt), { ...attempt, nonce: '' }],
      [back(attempt), { ...attempt, verifier: '' }],
      [`/retorno?state=${attempt.state}&code=code-1`, attempt],
    ] as const) {
      await expect(credencial.login.finish(address, kept)).rejects.toMatchObject({ code: 'refused' });
    }
    expect(service.times(TOKEN)).toBe(0);
  });

  it('refuses an identity signed by another key', async () => {
    const { attempt } = await begin();
    const other = await new Service().open();
    await other.rotate();
    const forged = await other.token({ iss: service.issuer, aud: CLIENT, typ: 'ID', nonce: attempt.nonce });
    await other.close();
    service.replies.set(TOKEN, () => ({ status: 200, body: { access_token: 'a', refresh_token: 'r', id_token: forged, expires_in: 300 } }));
    await expect(credencial.login.finish(back(attempt), attempt)).rejects.toMatchObject({ code: 'refused' });
  });

  it('does not spend the code when the identity could not be checked', async () => {
    const { attempt } = await begin();
    service.replies.set('/realms/a/certs', () => ({ status: 500 }));
    await expect(credencial.login.finish(back(attempt), attempt)).rejects.toMatchObject({ code: 'unavailable' });
    expect(service.times(TOKEN)).toBe(0);
  });

  it('refuses a code that the login does not accept', async () => {
    const { attempt } = await begin();
    service.replies.set(TOKEN, () => ({ status: 400, body: { error: 'invalid_grant' } }));
    await expect(credencial.login.finish(back(attempt), attempt)).rejects.toMatchObject({ code: 'refused' });
  });

  it('refuses an identity of another login or application', async () => {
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

  it('asks for another login when the page of the login had expired', async () => {
    const { attempt } = await begin();
    const address = `/retorno?${new URLSearchParams({ state: attempt.state, iss: service.issuer, error: 'temporarily_unavailable', error_description: 'authentication_expired' })}`;
    await expect(credencial.login.finish(address, attempt)).rejects.toMatchObject({ code: 'refused' });
  });

  it('never shows in the error what came or what was kept', async () => {
    const { attempt } = await begin();
    service.extra = { nonce: 'another' };
    const addresses = [back(attempt), back(attempt, { state: 'strange-state' }), `/retorno?${new URLSearchParams({ state: attempt.state, iss: service.issuer, error: 'strange-error' })}`];
    for (const address of addresses) {
      const error = await credencial.login.finish(address, attempt).catch((found: unknown) => found);
      expect(error).toBeInstanceOf(CredencialError);
      for (const secret of ['eyJ', 'refresh-', 'code-1', 'strange-', SECRET, PERSON, ...Object.values(attempt)]) expect(shown(error)).not.toContain(secret);
    }
  });

  it('says for which organization the person entered', async () => {
    const withOrganization = create({ organizationClaim: 'tenant_id', audience: AUDIENCE });
    const { attempt } = await begin(withOrganization, { organization: STORE });
    service.extra = { tenant_id: STORE, aud: [CLIENT, AUDIENCE] };
    expect(await withOrganization.login.finish(back(attempt), attempt)).toMatchObject({ organizationId: STORE });
    for (const wrong of [{}, { tenant_id: PERSON }, { tenant_id: STORE, aud: [CLIENT, 'another-api'] }]) {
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
    now += 9_999;
    expect((await login.renew(tokens)).renewAt).toBe(now - 9_999 + 270_000);
    expect(service.times(TOKEN)).toBe(1);
    now += 1;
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
    ['the session ended', { status: 400, body: { error: 'invalid_grant', error_description: 'old-refresh' } }, 'sign-in-required'],
    ['the credential is wrong', { status: 401, body: { error: 'invalid_client' } }, 'credential-refused'],
    ['the credential is wrong, in another way', { status: 400, body: { error: 'unauthorized_client' } }, 'credential-refused'],
    ['something in the way refused it', { status: 403, body: '<html>' }, 'unavailable'],
    ['the request is wrong', { status: 400, body: { error: 'invalid_request' } }, 'unavailable'],
    ['the login is busy', { status: 503, body: { error: 'temporarily_unavailable' } }, 'unavailable'],
    ['there were too many', { status: 429 }, 'unavailable'],
    ['the answer was lost', { status: 200, hang: true }, 'interrupted'],
    ['the login broke in the middle', { status: 500 }, 'interrupted'],
    ['the answer is incomplete', { status: 200, body: { access_token: 'a' } }, 'interrupted'],
  ])('tells when %s', async (_, reply, code) => {
    await credencial.login.start();
    if ('hang' in reply) {
      const end = new AbortController();
      service.onSilence = () => end.abort(new DOMException('Too long', 'TimeoutError'));
      vi.spyOn(AbortSignal, 'timeout').mockReturnValue(end.signal);
    }
    service.replies.set(TOKEN, () => reply);
    const error = await credencial.login.renew(tokens).catch((found: unknown) => found);
    expect(error).toMatchObject({ name: 'CredencialError', code });
    for (const secret of ['old-refresh', SECRET]) expect(shown(error)).not.toContain(secret);
  });

  it('can be tried again after it was busy', async () => {
    service.replies.set(TOKEN, () => ({ status: 503 }));
    await expect(credencial.login.renew(tokens)).rejects.toMatchObject({ code: 'unavailable' });
    service.replies.delete(TOKEN);
    expect(await credencial.login.renew(tokens)).toMatchObject({ refreshToken: 'refresh-1' });
  });

});

it('ends the session in the login and comes back home', async () => {
  const url = new URL(await credencial.login.endUrl({ idToken: 'identity' }));
  expect(url.origin + url.pathname).toBe(`${service.issuer}/logout`);
  expect(Object.fromEntries(url.searchParams)).toEqual({ client_id: CLIENT, post_logout_redirect_uri: 'https://app.example.com/', id_token_hint: 'identity' });
  expect(new URL(await credencial.login.endUrl()).searchParams.has('id_token_hint')).toBe(false);
});
