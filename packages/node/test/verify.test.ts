import { inspect } from 'node:util';
import { generateKeyPair } from 'jose';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createCredencial, type Credencial, type Kind } from '../src/index.js';
import { AUDIENCE, CLIENT, PERSON, SECRET, Service, STORE } from './service.ts';

const ALL: Kind[] = ['person', 'agent', 'application'];
let service: Service;
let credencial: Credencial;
const create = (more = {}) => createCredencial({ issuer: service.issuer, clientId: CLIENT, clientSecret: SECRET, api: service.url, audience: AUDIENCE, ...more });

beforeEach(async () => {
  service = await new Service().open();
  credencial = create();
});
afterEach(async () => {
  vi.useRealTimers();
  await service.close();
});

describe('verify', () => {
  it('tells a person, an agent and the application apart', async () => {
    expect(await credencial.verify(await service.token(), { accept: ALL })).toEqual({ kind: 'person', subject: PERSON });
    expect(await credencial.verify(await service.agentToken(), { accept: ALL })).toEqual({ kind: 'agent', subject: PERSON });
    expect(await credencial.verify(await service.applicationToken(), { accept: ALL })).toEqual({ kind: 'application', subject: PERSON });
  });

  it('refuses who the API does not expect', async () => {
    for (const [token, accept] of [[await service.token(), ['agent']], [await service.agentToken(), ['person']], [await service.applicationToken(), ['person', 'agent']]] as const) {
      await expect(credencial.verify(token, { accept: [...accept] })).rejects.toMatchObject({ code: 'refused' });
    }
  });

  it('needs to know who the API expects, and for which API', async () => {
    const token = await service.token();
    await expect(credencial.verify(token, {} as never)).rejects.toThrow(TypeError);
    await expect(credencial.verify(token, { accept: [] })).rejects.toThrow(TypeError);
    await expect(credencial.verify(token, { accept: ['robot' as Kind] })).rejects.toThrow(TypeError);
    await expect(create({ audience: undefined }).verify(token, { accept: ALL })).rejects.toThrow(TypeError);
  });

  it('knows the people of a login in the browser', async () => {
    const mixed = create({ loginClientId: 'page' });
    expect(await mixed.verify(await service.token({ azp: 'page' }), { accept: ['person'] })).toMatchObject({ kind: 'person' });
    await expect(mixed.verify(await service.token(), { accept: ALL })).rejects.toMatchObject({ code: 'refused' });
    await expect(mixed.verify(await service.agentToken({ azp: 'page', client_id: 'page' }), { accept: ALL })).rejects.toMatchObject({ code: 'refused' });
  });

  it.each([
    ['another issuer', { iss: 'https://login.example.com/realms/b' }],
    ['another audience', { aud: 'other-api' }],
    ['no audience', { aud: undefined }],
    ['the past', { exp: 1_000_000 }],
    ['no end', { exp: undefined }],
    ['nobody', { sub: undefined }],
    ['an identity token', { typ: 'ID' }],
    ['a refresh token', { typ: 'Refresh' }],
    ['a person of another application', { azp: 'another' }],
    ['a session that is not a text', { sid: 7 }],
    ['an agent with two names', { sid: undefined, azp: 'agent-1', client_id: 'agent-2' }],
    ['an agent without a name', { sid: undefined, azp: undefined }],
  ])('refuses a token with %s', async (_, claims) => {
    await expect(credencial.verify(await service.token(claims), { accept: ALL })).rejects.toMatchObject({ name: 'CredencialError', code: 'refused' });
  });

  it('accepts a list of audiences that has this one', async () => {
    expect(await credencial.verify(await service.token({ aud: ['account', AUDIENCE] }), { accept: ['person'] })).toMatchObject({ kind: 'person' });
  });

  it('refuses another key, another algorithm and what is not a token', async () => {
    const other = await generateKeyPair('RS256');
    // Even when the login has a key for another algorithm.
    const pss = await service.token({}, await service.publish('PS256'));
    await expect(credencial.verify(pss, { accept: ALL })).rejects.toMatchObject({ code: 'refused' });
    const unsigned = `${Buffer.from('{"alg":"none"}').toString('base64url')}.${(await service.token()).split('.')[1]}.`;
    for (const token of [await service.token({}, { key: other.privateKey }), await service.token({}, { key: new TextEncoder().encode('x'.repeat(32)), alg: 'HS256' }), unsigned, 'nothing', '', undefined]) {
      await expect(credencial.verify(token, { accept: ALL })).rejects.toMatchObject({ code: 'refused' });
    }
  });

  it('follows a change of key, without asking for the keys at every strange token', async () => {
    await credencial.verify(await service.token(), { accept: ALL });
    const before = await service.token();
    await service.rotate();
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 31_000 });
    const after = await service.token();
    expect(await credencial.verify(after, { accept: ALL })).toMatchObject({ kind: 'person' });
    await expect(credencial.verify(before, { accept: ALL })).rejects.toMatchObject({ code: 'refused' });
    await expect(credencial.verify(before, { accept: ALL })).rejects.toMatchObject({ code: 'refused' });
    expect(service.times('/realms/a/certs')).toBe(2);
  });

  it('stops accepting a key that was taken away, within minutes', async () => {
    const token = await service.token({ exp: Math.floor(Date.now() / 1000) + 3_600 });
    await credencial.verify(token, { accept: ALL });
    await service.rotate();
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 301_000 });
    await expect(credencial.verify(token, { accept: ALL })).rejects.toMatchObject({ code: 'refused' });
  });

  it.each(['/realms/a/certs', '/realms/a/.well-known/openid-configuration'])('does not blame the token when %s fails, and tries again', async (path) => {
    const token = await service.token();
    service.replies.set(path, () => ({ status: 500 }));
    await expect(credencial.verify(token, { accept: ALL })).rejects.toMatchObject({ code: 'unavailable' });
    service.replies.delete(path);
    expect(await credencial.verify(token, { accept: ALL })).toMatchObject({ kind: 'person' });
  });

  it('does not follow a login that points elsewhere', async () => {
    const good = { issuer: service.issuer, authorization_endpoint: `${service.issuer}/auth`, token_endpoint: `${service.issuer}/token`, end_session_endpoint: `${service.issuer}/logout`, jwks_uri: `${service.issuer}/certs` };
    for (const wrong of [{ issuer: 'https://login.example.com' }, { jwks_uri: 'https://keys.example.com/' }, { token_endpoint: undefined }]) {
      service.replies.set('/realms/a/.well-known/openid-configuration', () => ({ status: 200, body: { ...good, ...wrong } }));
      await expect(create().verify(await service.token(), { accept: ALL })).rejects.toMatchObject({ code: 'unavailable' });
    }
  });

  it('needs the organization of people and agents when the application uses it', async () => {
    const withOrganization = create({ organizationClaim: 'tenant_id' });
    expect(await withOrganization.verify(await service.token({ tenant_id: STORE }), { accept: ALL })).toEqual({ kind: 'person', subject: PERSON, organizationId: STORE });
    await expect(withOrganization.verify(await service.token(), { accept: ALL })).rejects.toMatchObject({ code: 'refused' });
    await expect(withOrganization.verify(await service.agentToken(), { accept: ALL })).rejects.toMatchObject({ code: 'refused' });
    expect(await withOrganization.verify(await service.applicationToken(), { accept: ALL })).toEqual({ kind: 'application', subject: PERSON });
  });

  it('never shows the token or the person in the error', async () => {
    const token = await service.token({ exp: 1_000_000, name: 'Marina Alves' });
    const error = await credencial.verify(token, { accept: ALL }).catch((found: unknown) => found);
    const shown = inspect(error, { depth: 9, showHidden: true });
    for (const secret of [token, PERSON, 'Marina', SECRET]) expect(shown).not.toContain(secret);
  });
});
