import { secure } from './address.js';
import { CredencialError } from './error.js';
import { Login } from './login.js';
import { Provider } from './provider.js';

export { CredencialError };

const KINDS = ['person', 'agent', 'application'];

/**
 * @typedef {import('./error.js').CredencialErrorCode} CredencialErrorCode
 * @typedef {import('./login.js').Attempt} Attempt
 * @typedef {import('./login.js').Tokens} Tokens
 * @typedef {import('./login.js').Entered} Entered
 *
 * @typedef {object} CredencialOptions What the page "Aplicação" of the panel shows.
 * @property {string} issuer "Emissor".
 * @property {string} clientId "Cliente", or "Cliente dos serviços".
 * @property {string} clientSecret The credential. Read it from a vault, and never send it to the page.
 * @property {string} api The address of the API of Credencial.
 * @property {string} [audience] "Identificador da API". `verify` needs it.
 * @property {string} [loginClientId] "Cliente do login", only when the login happens in the browser.
 * @property {string} [organizationClaim] "Campo da organização no token", when the application uses it.
 * @property {string} [returnTo] The whole address where the login brings the person back. `login` needs it.
 * @property {string} [home] The whole address where the person goes after leaving. `login.endUrl` needs it.
 * @property {number} [timeoutMs] How long to wait for each answer. 5 seconds if you do not say.
 * @property {() => number} [now] Only for tests.
 *
 * @typedef {object} Question
 * @property {string} subject Who acts: the `subject` of `verify` or of `login.finish`, and never one sent by who asks.
 * @property {string} organizationId
 * @property {string} [action] Without it, the answer says only if there is access to the organization.
 * @property {{ id: string, description: string }} [operation] What a person approves when an agent asks for a sensitive
 *   action. Repeat the same `id` until the answer is no longer `pending`.
 *
 * @typedef {{ decision: 'allowed', actor?: 'person' | 'agent', role?: string }} Allowed
 * @typedef {{ decision: 'pending', expiresAt?: string }} Pending A person still has to decide. Ask again later.
 * @typedef {{ decision: 'refused', reason: string }} Refused New reasons may appear.
 * @typedef {{ decision: 'unavailable', message: string, status?: number, retryAfter?: number, correlationId?: string }} Unavailable
 *   There was no answer. `message` may go to a log, `retryAfter` is in seconds, and the support asks for `correlationId`.
 * @typedef {Allowed | Pending | Refused | Unavailable} Answer
 *
 * @typedef {'person' | 'agent' | 'application'} Kind
 * @typedef {{ kind: Kind, subject: string, organizationId?: string }} Sender
 */

/** @param {unknown} value */
const text = (value) => (typeof value === 'string' && value ? value : undefined);

/** Who is acting, and if they may. Create it with `createCredencial`. */
export class Credencial {
  #options;
  #provider;
  #api;
  #timeoutMs;
  /** The login in the server. It does not serve an application that logs in in the browser. @readonly */
  login;

  /** @param {CredencialOptions} options */
  constructor(options) {
    const { issuer, clientId, clientSecret, api, audience, organizationClaim, returnTo, home, timeoutMs = 5_000, now = Date.now } = options;
    secure('issuer', issuer);
    if (returnTo !== undefined) secure('returnTo', returnTo);
    if (home !== undefined) secure('home', home);
    if (!text(clientId)) throw new TypeError('clientId is missing');
    if (!text(clientSecret)) throw new TypeError('clientSecret is missing');
    if (!(timeoutMs > 0)) throw new TypeError('timeoutMs must be more than zero');
    this.#api = secure('api', api).href.replace(/\/+$/, '');
    this.#timeoutMs = timeoutMs;
    this.#options = { ...options };
    this.#provider = new Provider({ issuer, clientId, clientSecret, timeoutMs, now });
    this.login = new Login(this.#provider, { issuer, clientId, audience, organizationClaim, returnTo, home, now });
  }

  /**
   * Ask before each operation, and keep nothing: an access that was taken away ends in the next question. It never
   * throws. **Only `decision === 'allowed'` lets the operation go on.** It is not sent again by itself, because the
   * first one may have used an approval.
   * @param {Question} question
   * @returns {Promise<Answer>}
   */
  async decide(question) {
    const { status, body, retryAfter, message } = await this.#ask('', question);
    if (status === 200) {
      const [actor, role, reason, expiresAt] = [body['actor'], text(body['role']), text(body['reason']), text(body['expiresAt'])];
      if (body['decision'] === 'allowed') return { decision: 'allowed', ...((actor === 'person' || actor === 'agent') && { actor }), ...(role && { role }) };
      if (body['decision'] === 'pending') return { decision: 'pending', ...(expiresAt && { expiresAt }) };
      if (body['decision'] === 'refused') return { decision: 'refused', reason: reason ?? 'unknown' };
    }
    const correlationId = text(body['correlationId']);
    return { decision: 'unavailable', message: message ?? 'Credencial gave an unknown answer', ...(status && { status }), ...(retryAfter && { retryAfter }), ...(correlationId && { correlationId }) };
  }

  /**
   * Where the person may act, only to show the options. Each operation is still asked about. An empty list does not say why.
   * @param {string} subject
   * @returns {Promise<{ id: string, name: string }[]>}
   */
  async organizationsOf(subject) {
    const { status, body, message } = await this.#ask('/organizations', { subject });
    const list = status === 200 ? body['organizations'] : undefined;
    if (!Array.isArray(list) || !list.every((one) => text(one?.id) && typeof one.name === 'string')) throw new CredencialError('unavailable', message ?? 'Credencial gave an unknown answer');
    return list.map(({ id, name }) => ({ id, name }));
  }

  /**
   * Who sent this access token to your API. It says who it is, and never what they may do: ask `decide` next.
   * @param {string | undefined} token What comes after `Bearer` in the header.
   * @param {{ accept: Kind[] }} options Who this API expects. The others are refused.
   * @returns {Promise<Sender>}
   */
  async verify(token, { accept }) {
    const { clientId, loginClientId = clientId, audience, organizationClaim } = this.#options;
    if (!audience) throw new TypeError('audience is missing');
    if (!Array.isArray(accept) || accept.length === 0 || !accept.every((kind) => KINDS.includes(kind))) throw new TypeError(`accept must have at least one of: ${KINDS.join(', ')}`);
    const claims = await this.#provider.check(token, audience);
    const { typ, sid, azp, client_id: client } = claims;
    /** @type {Kind | undefined} */
    let kind;
    if (sid !== undefined) kind = text(sid) && azp === loginClientId ? 'person' : undefined;
    else if (azp === clientId) kind = 'application';
    else if (text(azp) && azp === client && azp !== loginClientId) kind = 'agent';
    if (typ !== 'Bearer' || !kind || !accept.includes(kind)) throw new CredencialError('refused', 'Not a token of who this API expects');
    // The application serves every organization, so its own token has none.
    if (!organizationClaim || kind === 'application') return { kind, subject: claims.sub };
    const organizationId = text(claims[organizationClaim]);
    if (!organizationId) throw new CredencialError('refused', 'The token has no organization');
    return { kind, subject: claims.sub, organizationId };
  }

  /**
   * One wait for everything, including the own token.
   * @param {string} path
   * @param {unknown} question
   * @returns {Promise<{ status?: number, body: Record<string, unknown>, retryAfter?: number, message?: string }>}
   */
  async #ask(path, question) {
    const signal = AbortSignal.timeout(this.#timeoutMs);
    try {
      const token = await within(this.#provider.ownToken(), signal);
      const response = await fetch(`${this.#api}/v1/decisions${path}`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify(question),
        redirect: 'error',
        signal,
      });
      const { status, headers } = response;
      if (status === 401) void this.#provider.forgetOwnToken(token);
      const body = /** @type {Record<string, unknown> | undefined} */ (await response.json().catch(() => undefined));
      const retryAfter = Number(headers.get('retry-after'));
      return { status, body: body && typeof body === 'object' ? body : {}, ...(retryAfter > 0 && { retryAfter }), ...(status !== 200 && { message: `Credencial answered ${status}` }) };
    } catch (error) {
      return { body: {}, message: error instanceof CredencialError ? error.message : signal.aborted ? 'Credencial took too long to answer' : 'Credencial could not be reached' };
    }
  }
}

/**
 * @template T
 * @param {Promise<T>} promise
 * @param {AbortSignal} signal
 * @returns {Promise<T>}
 */
const within = (promise, signal) =>
  new Promise((resolve, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    promise.then(resolve, reject);
  });

/**
 * One for the whole server.
 * @param {CredencialOptions} options
 */
export const createCredencial = (options) => new Credencial(options);
