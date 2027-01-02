import { randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { inspect } from 'node:util';
import { exportJWK, generateKeyPair, SignJWT, type CryptoKey } from 'jose';

export const CLIENT = 'application';
export const SECRET = 'made-up-secret';
export const AUDIENCE = 'orders-api';
export const PERSON = '11111111-1111-4111-8111-111111111111';
export const STORE = '22222222-2222-4222-8222-222222222222';

export interface Asked {
  path: string;
  authorization: string | undefined;
  body: Record<string, unknown>;
}
/** What may go to a log: everything that an error or an answer holds. */
export const shown = (value: unknown) => inspect(value, { depth: 9, showHidden: true });

type Reply = { status: number; body?: unknown; headers?: Record<string, string>; hang?: boolean };

/** Making a key is slow, so every service uses the same ones, in the same order. */
const made = new Map<string, ReturnType<typeof generateKeyPair>>();
function keyPair(alg: string, order: number) {
  const name = `${alg} ${order}`;
  const pair = made.get(name) ?? generateKeyPair(alg, { extractable: true });
  made.set(name, pair);
  return pair;
}

/** Plays the login and the API of Credencial, with made-up people. Each test says what it answers. */
export class Service {
  url = '';
  issuer = '';
  /** What arrived in each address, in order. */
  asked: Asked[] = [];
  /** Replaces the answer of an address. */
  replies = new Map<string, () => Reply | Promise<Reply>>();
  nonce = '';
  /** Runs when an answer is never going to come. */
  onSilence = () => {};
  /** More fields for the tokens of a login. */
  extra: Record<string, unknown> = {};
  private server!: Server;
  private signer!: { kid: string; key: CryptoKey };
  private published: unknown[] = [];
  private refresh = 0;
  private keys = 0;

  async open(): Promise<this> {
    await this.rotate();
    this.server = createServer(async (request, response) => {
      let text = '';
      for await (const part of request) text += part;
      const path = request.url!.split('?')[0]!;
      const json = request.headers['content-type'] === 'application/json';
      this.asked.push({ path, authorization: request.headers.authorization, body: json ? JSON.parse(text) : Object.fromEntries(new URLSearchParams(text)) });
      const reply = await (this.replies.get(path)?.() ?? this.answer(path));
      if (reply.hang) return this.onSilence();
      response.writeHead(reply.status, { 'content-type': 'application/json', ...reply.headers }).end(typeof reply.body === 'string' ? reply.body : JSON.stringify(reply.body ?? {}));
    });
    await new Promise<void>((done) => this.server.listen(0, '127.0.0.1', done));
    this.url = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
    this.issuer = `${this.url}/realms/a`;
    return this;
  }

  async close(): Promise<void> {
    this.server.closeAllConnections();
    await new Promise((done) => this.server.close(done));
  }

  times = (path: string) => this.asked.filter((one) => one.path === path).length;

  /** Another key signs from now on. The previous one goes away, as after a leak. */
  async rotate(): Promise<void> {
    this.published = [];
    this.signer = await this.publish('RS256');
  }

  /** One more key, which signs only what is asked for with it. */
  async publish(alg: string): Promise<{ kid: string; key: CryptoKey; alg: string }> {
    const { publicKey, privateKey } = await keyPair(alg, this.keys++);
    const kid = randomUUID();
    this.published.push({ ...(await exportJWK(publicKey)), kid, alg, use: 'sig' });
    return { kid, key: privateKey, alg };
  }

  /** A token of a person, unless the fields say something else. */
  token(claims: Record<string, unknown> = {}, { key = this.signer.key as CryptoKey | Uint8Array, alg = 'RS256', kid = this.signer.kid } = {}): Promise<string> {
    const now = Math.floor(Date.now() / 1000);
    const all = { jti: randomUUID(), iss: this.issuer, aud: AUDIENCE, sub: PERSON, typ: 'Bearer', azp: CLIENT, sid: 'session', iat: now, exp: now + 300, ...claims };
    return new SignJWT(JSON.parse(JSON.stringify(all))).setProtectedHeader({ alg, kid }).sign(key);
  }

  agentToken = (claims: Record<string, unknown> = {}) => this.token({ sid: undefined, azp: 'agent-1', client_id: 'agent-1', ...claims });
  applicationToken = () => this.token({ sid: undefined, client_id: CLIENT });

  private async answer(path: string): Promise<Reply> {
    const { issuer } = this;
    if (path === '/realms/a/.well-known/openid-configuration') {
      return { status: 200, body: { issuer, authorization_endpoint: `${issuer}/auth`, token_endpoint: `${issuer}/token`, end_session_endpoint: `${issuer}/logout`, jwks_uri: `${issuer}/certs` } };
    }
    if (path === '/realms/a/certs') return { status: 200, body: { keys: this.published } };
    if (path === '/realms/a/token') {
      const { client_secret: secret, grant_type: grant } = this.asked.at(-1)!.body;
      if (secret !== SECRET) return { status: 401, body: { error: 'unauthorized_client' } };
      if (grant === 'client_credentials') return { status: 200, body: { access_token: await this.applicationToken(), expires_in: 300 } };
      return {
        status: 200,
        body: {
          access_token: await this.token(this.extra),
          refresh_token: `refresh-${++this.refresh}`,
          id_token: await this.token({ aud: CLIENT, typ: 'ID', nonce: this.nonce, name: 'Marina Alves', ...this.extra }),
          expires_in: 300,
        },
      };
    }
    if (path === '/v1/decisions') return { status: 200, body: { decision: 'allowed', actor: 'person', roles: ['auditor', 'member'] } };
    if (path === '/v1/decisions/organizations') return { status: 200, body: { organizations: [{ id: STORE, name: 'Loja Centro' }] } };
    if (path === '/v1/decisions/actions') return { status: 200, body: { actions: ['cancel-order', 'see-orders'] } };
    return { status: 404 };
  }
}
