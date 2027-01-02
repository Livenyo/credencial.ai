import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createCredencial, type Credencial } from '../src/index.js';
import { AUDIENCE, CLIENT, PERSON, SECRET, Service, shown, STORE } from './service.ts';

const QUESTION = { subject: PERSON, organizationId: STORE, action: 'see-orders' };
const ASK = '/v1/decisions';
const TOKEN = '/realms/a/token';
let service: Service;
let credencial: Credencial;
let now = Date.now();
const create = (more = {}) => createCredencial({ issuer: service.issuer, clientId: CLIENT, clientSecret: SECRET, api: service.url, audience: AUDIENCE, now: () => now, ...more });
/** From now on the time ends when the other side goes silent, without waiting for it. */
function timeEndsInSilence() {
  const end = new AbortController();
  service.onSilence = () => end.abort(new DOMException('Too long', 'TimeoutError'));
  return vi.spyOn(AbortSignal, 'timeout').mockReturnValue(end.signal);
}

beforeEach(async () => {
  now = Date.now();
  service = await new Service().open();
  credencial = create();
});
afterEach(async () => {
  vi.restoreAllMocks();
  await service.close();
});

describe('decide', () => {
  it('asks with the credential of the application and says who may act', async () => {
    const operation = { id: STORE, description: 'Cancelar o pedido 1042' };
    expect(await credencial.decide({ ...QUESTION, operation })).toEqual({ decision: 'allowed', actor: 'person', roles: ['auditor', 'member'] });
    const { authorization, body } = service.asked.at(-1)!;
    expect(body).toEqual({ ...QUESTION, operation });
    expect(authorization).toMatch(/^Bearer ey/);
  });

  it.each([[{}], [{ roles: 'auditor' }], [{ roles: ['auditor', 7] }], [{ roles: [''] }]])('leaves out roles that it does not understand, and the decision stands (%o)', async (more) => {
    service.replies.set(ASK, () => ({ status: 200, body: { decision: 'allowed', actor: 'person', ...more } }));
    expect(await credencial.decide(QUESTION)).toEqual({ decision: 'allowed', actor: 'person' });
  });

  it('tells a wait and a refusal', async () => {
    service.replies.set(ASK, () => ({ status: 200, body: { decision: 'pending', actor: 'agent', expiresAt: '2030-01-01T00:00:00.000Z' } }));
    expect(await credencial.decide(QUESTION)).toEqual({ decision: 'pending', expiresAt: '2030-01-01T00:00:00.000Z' });
    service.replies.set(ASK, () => ({ status: 200, body: { decision: 'refused', reason: 'a-reason-from-the-future' } }));
    expect(await credencial.decide(QUESTION)).toEqual({ decision: 'refused', reason: 'a-reason-from-the-future' });
  });

  it.each([
    ['another status with the right body', { status: 201, body: { decision: 'allowed' } }],
    ['an error with the right body', { status: 500, body: { decision: 'allowed' } }],
    ['a decision that does not exist', { status: 200, body: { decision: 'ALLOWED' } }],
    ['a decision that is not a text', { status: 200, body: { decision: ['allowed'] } }],
    ['no decision', { status: 200, body: {} }],
    ['null', { status: 200, body: 'null' }],
    ['a page', { status: 200, body: '<html>allowed</html>' }],
    ['a redirect', { status: 307, headers: { location: '/elsewhere' } }],
    ['silence', { status: 200, hang: true }],
  ])('does not allow with %s, and does not ask again', async (_, reply) => {
    await credencial.organizationsOf(PERSON);
    if ('hang' in reply) timeEndsInSilence();
    service.replies.set(ASK, () => reply);
    service.replies.set('/elsewhere', () => ({ status: 200, body: { decision: 'allowed' } }));
    expect((await credencial.decide(QUESTION)).decision).toBe('unavailable');
    expect(service.times(ASK)).toBe(1);
    expect(service.times('/elsewhere')).toBe(0);
  });

  it('says how long to wait and the code for the support', async () => {
    service.replies.set(ASK, () => ({ status: 429, headers: { 'retry-after': '7' }, body: { correlationId: 'abc' } }));
    expect(await credencial.decide(QUESTION)).toMatchObject({ decision: 'unavailable', status: 429, retryAfter: 7, correlationId: 'abc' });
  });

  it.each([undefined, null, '', 7])('does not even ask when the action is %s, which would only ask about the organization', async (action) => {
    service.replies.set(ASK, () => ({ status: 200, body: { decision: 'allowed' } }));
    expect(await credencial.decide({ ...QUESTION, action } as never)).toMatchObject({ decision: 'unavailable', message: expect.stringContaining('action') });
    expect(service.asked).toEqual([]);
  });

  it('never throws, even without a question', async () => {
    expect((await credencial.decide(undefined as never)).decision).toBe('unavailable');
  });

  it('says how long to wait when the error is a page', async () => {
    service.replies.set(ASK, () => ({ status: 429, headers: { 'retry-after': '7' }, body: '<html>' }));
    expect(await credencial.decide(QUESTION)).toMatchObject({ decision: 'unavailable', status: 429, retryAfter: 7 });
  });

  it('never shows the secret or the token in what may go to a log', async () => {
    await credencial.decide(QUESTION);
    const token = service.asked.at(-1)!.authorization!.slice(7);
    service.replies.set(ASK, () => ({ status: 500, body: { detail: token } }));
    const broken = await credencial.decide(QUESTION);
    await service.close();
    for (const answer of [broken, await credencial.decide(QUESTION), await create().decide(QUESTION)]) {
      expect(answer.decision).toBe('unavailable');
      for (const secret of [SECRET, token, PERSON]) expect(shown(answer)).not.toContain(secret);
    }
  });

  it('does not wait longer than asked when the login is the one that is silent', async () => {
    service.replies.set(TOKEN, () => ({ status: 200, hang: true }));
    const timeout = timeEndsInSilence();
    expect((await create({ timeoutMs: 300 }).decide(QUESTION)).decision).toBe('unavailable');
    expect(new Set(timeout.mock.calls.flat())).toEqual(new Set([300]));
    expect(service.times(ASK)).toBe(0);
  });

  it('does not allow when nothing answers', async () => {
    await service.close();
    expect((await credencial.decide(QUESTION)).decision).toBe('unavailable');
    service = await new Service().open();
  });
});

describe('the own token', () => {
  it('is asked for once, even with questions at the same time, and again before it ends', async () => {
    await Promise.all([credencial.decide(QUESTION), credencial.decide(QUESTION), credencial.decide(QUESTION)]);
    expect(service.times(TOKEN)).toBe(1);
    now += 269_999;
    await credencial.decide(QUESTION);
    expect(service.times(TOKEN)).toBe(1);
    now += 1;
    await credencial.decide(QUESTION);
    expect(service.times(TOKEN)).toBe(2);
  });

  it('is forgotten when the API refuses it', async () => {
    service.replies.set(ASK, () => ({ status: 401 }));
    await credencial.decide(QUESTION);
    service.replies.delete(ASK);
    expect((await credencial.decide(QUESTION)).decision).toBe('allowed');
    expect(service.times(TOKEN)).toBe(2);
  });

  it('stays when a late refusal is of the previous one', async () => {
    let refuse = () => {};
    const late = new Promise<void>((done) => (refuse = done));
    service.replies.set(ASK, async () => (await late, { status: 401 }));
    const old = credencial.decide(QUESTION);
    await vi.waitUntil(() => service.times(ASK) === 1);
    service.replies.delete(ASK);
    now += 270_000;
    await credencial.decide(QUESTION);
    refuse();
    await old;
    await credencial.decide(QUESTION);
    expect(service.times(TOKEN)).toBe(2);
  });

  it('is asked for again after a failure', async () => {
    service.replies.set(TOKEN, () => ({ status: 503 }));
    expect((await credencial.decide(QUESTION)).decision).toBe('unavailable');
    service.replies.delete(TOKEN);
    expect((await credencial.decide(QUESTION)).decision).toBe('allowed');
  });

  it('says that the credential is wrong', async () => {
    const answer = await create({ clientSecret: 'another-secret' }).decide(QUESTION);
    expect(answer).toMatchObject({ decision: 'unavailable', message: expect.stringContaining('credential') });
  });
});

describe('actionsOf', () => {
  const ACTIONS = '/v1/decisions/actions';

  it('lists what the person may do in the organization, asking only about the two', async () => {
    expect(await credencial.actionsOf(QUESTION)).toEqual(['cancel-order', 'see-orders']);
    const { authorization, body } = service.asked.at(-1)!;
    expect(body).toEqual({ subject: PERSON, organizationId: STORE });
    expect(authorization).toMatch(/^Bearer ey/);
    service.replies.set(ACTIONS, () => ({ status: 200, body: { actions: [] } }));
    expect(await credencial.actionsOf(QUESTION)).toEqual([]);
  });

  it.each([{ status: 404 }, { status: 500, body: { actions: ['see-orders'] } }, { status: 200, body: {} }, { status: 200, body: { actions: 'see-orders' } }, { status: 200, body: { actions: ['see-orders', 1] } }, { status: 200, hang: true }])(
    'fails instead of showing a wrong list (%o)',
    async (reply) => {
      await credencial.decide(QUESTION);
      if ('hang' in reply) timeEndsInSilence();
      service.replies.set(ACTIONS, () => reply);
      await expect(credencial.actionsOf(QUESTION)).rejects.toMatchObject({ name: 'CredencialError', code: 'unavailable' });
      expect(service.times(ACTIONS)).toBe(1);
    },
  );
});

describe('organizationsOf', () => {
  it('lists where the person may act', async () => {
    expect(await credencial.organizationsOf(PERSON)).toEqual([{ id: STORE, name: 'Loja Centro' }]);
    expect(service.asked.at(-1)!.body).toEqual({ subject: PERSON });
  });

  it.each([{ status: 500 }, { status: 200, body: {} }, { status: 200, body: { organizations: [{ id: 1 }] } }, { status: 200, hang: true }])('fails instead of showing an empty list (%o)', async (reply) => {
    await credencial.decide(QUESTION);
    if ('hang' in reply) timeEndsInSilence();
    service.replies.set('/v1/decisions/organizations', () => reply);
    await expect(credencial.organizationsOf(PERSON)).rejects.toMatchObject({ name: 'CredencialError', code: 'unavailable' });
  });
});

it('keeps what happened in the error, so that the right thing is fixed', async () => {
  await expect(create({ clientSecret: 'another-secret' }).organizationsOf(PERSON)).rejects.toMatchObject({ code: 'credential-refused' });
  service.replies.set('/v1/decisions/organizations', () => ({ status: 429, headers: { 'retry-after': '7' }, body: { correlationId: 'abc' } }));
  await expect(credencial.organizationsOf(PERSON)).rejects.toMatchObject({ code: 'unavailable', status: 429, retryAfter: 7, correlationId: 'abc' });
  service.replies.set(TOKEN, () => ({ status: 503 }));
  await expect(create().organizationsOf(PERSON)).rejects.toMatchObject({ code: 'unavailable', status: 503 });
});

describe('the secret', () => {
  it.each(['/.well-known/openid-configuration', '/token', '/certs'])('never follows a redirect of %s', async (path) => {
    const other = await new Service().open();
    try {
      service.replies.set(`/realms/a${path}`, () => ({ status: 307, headers: { location: `${other.issuer}${path}` } }));
      await credencial.decide(QUESTION);
      await credencial.verify(await service.token(), { accept: ['person'] }).catch(() => {});
      expect(service.times(`/realms/a${path}`)).toBeGreaterThan(0);
      expect(other.asked).toEqual([]);
    } finally {
      await other.close();
    }
  });
});

describe('settings', () => {
  it.each([{ issuer: 'http://login.example.com' }, { api: 'http://api.example.com' }, { api: 'nothing' }, { clientId: '' }, { clientSecret: undefined }, { returnTo: 'http://app.example.com/' }, { home: 'http://app.example.com/' }, { timeoutMs: 0 }, { timeoutMs: '3000' }, { timeoutMs: 1.5 }, { timeoutMs: Infinity }, { timeoutMs: 1e10 }])('refuses %o', (wrong) => {
    expect(() => create(wrong)).toThrow(TypeError);
  });

  it('never shows the secret', async () => {
    await credencial.decide(QUESTION);
    const all = shown(credencial) + JSON.stringify(credencial);
    expect(all).not.toContain(SECRET);
    expect(all).not.toContain('eyJ');
    expect(() => create({ issuer: SECRET })).toThrow(/^(?!.*made-up-secret)/);
  });
});
