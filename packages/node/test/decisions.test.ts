import { inspect } from 'node:util';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createCredencial, type Credencial } from '../src/index.js';
import { CLIENT, PERSON, SECRET, Service, STORE } from './service.ts';

const QUESTION = { subject: PERSON, organizationId: STORE, action: 'see-orders' };
const ASK = '/v1/decisions';
const TOKEN = '/realms/a/token';
let service: Service;
let credencial: Credencial;
let now = Date.now();
const create = (more = {}) => createCredencial({ issuer: service.issuer, clientId: CLIENT, clientSecret: SECRET, api: service.url, now: () => now, ...more });
/** Gives up soon, and already has its token: only the next answer is late. */
async function impatient() {
  const asks = create({ timeoutMs: 1_000 });
  await asks.organizationsOf(PERSON);
  return asks;
}

beforeEach(async () => {
  now = Date.now();
  service = await new Service().open();
  credencial = create();
});
afterEach(() => service.close());

describe('decide', () => {
  it('asks with the credential of the application and says who may act', async () => {
    const operation = { id: STORE, description: 'Cancelar o pedido 1042' };
    expect(await credencial.decide({ ...QUESTION, operation })).toEqual({ decision: 'allowed', actor: 'person', role: 'auditor' });
    const { authorization, body } = service.asked.at(-1)!;
    expect(body).toEqual({ ...QUESTION, operation });
    expect(authorization).toMatch(/^Bearer ey/);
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
    const asks = 'hang' in reply ? await impatient() : credencial;
    service.replies.set(ASK, () => reply);
    service.replies.set('/elsewhere', () => ({ status: 200, body: { decision: 'allowed' } }));
    expect((await asks.decide(QUESTION)).decision).toBe('unavailable');
    expect(service.times(ASK)).toBe(1);
    expect(service.times('/elsewhere')).toBe(0);
  });

  it('says how long to wait and the code for the support', async () => {
    service.replies.set(ASK, () => ({ status: 429, headers: { 'retry-after': '7' }, body: { correlationId: 'abc' } }));
    expect(await credencial.decide(QUESTION)).toMatchObject({ decision: 'unavailable', status: 429, retryAfter: 7, correlationId: 'abc' });
  });

  it('does not wait longer than asked when the login is the one that is silent', async () => {
    service.replies.set(TOKEN, () => ({ status: 200, hang: true }));
    expect(await create({ timeoutMs: 300 }).decide(QUESTION)).toMatchObject({ decision: 'unavailable', message: expect.stringContaining('too long') });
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
    now += 271_000;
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

describe('organizationsOf', () => {
  it('lists where the person may act', async () => {
    expect(await credencial.organizationsOf(PERSON)).toEqual([{ id: STORE, name: 'Loja Centro' }]);
    expect(service.asked.at(-1)!.body).toEqual({ subject: PERSON });
  });

  it.each([{ status: 500 }, { status: 200, body: {} }, { status: 200, body: { organizations: [{ id: 1 }] } }, { status: 200, hang: true }])('fails instead of showing an empty list (%o)', async (reply) => {
    const asks = 'hang' in reply ? await impatient() : credencial;
    service.replies.set('/v1/decisions/organizations', () => reply);
    await expect(asks.organizationsOf(PERSON)).rejects.toMatchObject({ name: 'CredencialError', code: 'unavailable' });
  });
});

describe('settings', () => {
  it.each([{ issuer: 'http://login.example.com' }, { api: 'http://api.example.com' }, { api: 'nothing' }, { clientId: '' }, { clientSecret: undefined }, { returnTo: 'http://app.example.com/' }, { timeoutMs: 0 }])('refuses %o', (wrong) => {
    expect(() => create(wrong)).toThrow(TypeError);
  });

  it('never shows the secret', async () => {
    await credencial.decide(QUESTION);
    const shown = inspect(credencial, { depth: 9, showHidden: true }) + JSON.stringify(credencial);
    expect(shown).not.toContain(SECRET);
    expect(shown).not.toContain('eyJ');
    expect(() => create({ issuer: SECRET })).toThrow(/^(?!.*made-up-secret)/);
  });
});
