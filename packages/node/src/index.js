import { secure } from './address.js';
import { CredencialError } from './error.js';
import { Login } from './login.js';
import { Provider, secondsOf } from './provider.js';

export { CredencialError };

const KINDS = ['person', 'agent', 'application'];
/** The longest that a timer of Node waits. */
const LONGEST_MS = 2 ** 31 - 1;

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
 * @property {string} action Its identifier, as it was declared in the panel.
 * @property {{ id: string, description: string }} [operation] What a person approves when an agent asks for a sensitive
 *   action. Repeat the same `id` until the answer is no longer `pending`.
 *
 * @typedef {{ decision: 'allowed', actor?: 'person' | 'agent', roles?: string[] }} Allowed `roles` are all the ones of a person in the organization.
 * @typedef {{ decision: 'pending', expiresAt?: string }} Pending A person still has to decide. Ask again later.
 * @typedef {{ decision: 'refused', reason: string }} Refused New reasons may appear.
 * @typedef {{ decision: 'unavailable', message: string, status?: number, retryAfter?: number, correlationId?: string }} Unavailable
 *   Nothing was decided. `message` may go to a log, `retryAfter` is in seconds, and the support asks for `correlationId`.
 *   With `status` 400 or 403, something is wrong in the question or in the page "Aplicação", and waiting does not help.
 * @typedef {Allowed | Pending | Refused | Unavailable} Answer
 *
 * @typedef {'person' | 'agent' | 'application'} Kind
 * @typedef {{ kind: Kind, subject: string, organizationId?: string }} Sender
 *
 * @typedef {Pick<Client, 'decide' | 'actionsOf' | 'organizationsOf' | 'verify'> & { readonly login: Pick<Login, 'start' | 'finish' | 'renew' | 'endUrl'> }} Credencial
 *   What `createCredencial` gives. In your tests, any object with the same functions serves.
 */

/** @param {unknown} value */
const text = (value) => (typeof value === 'string' && value ? value : undefined);
/** @param {unknown} value @returns {string[] | undefined} */
const texts = (value) => (Array.isArray(value) && value.every(text) ? value : undefined);

/** Who is acting, and if they may. */
class Client {
  #options;
  #provider;
  #api;
  #timeoutMs;
  #login;

  /** @param {CredencialOptions} options */
  constructor(options) {
    const { issuer, clientId, clientSecret, api, audience, organizationClaim, returnTo, home, timeoutMs = 5_000, now = Date.now } = options;
    secure('issuer', issuer);
    if (returnTo !== undefined) secure('returnTo', returnTo);
    if (home !== undefined) secure('home', home);
    if (!text(clientId)) throw new TypeError('clientId is missing');
    if (!text(clientSecret)) throw new TypeError('clientSecret is missing');
    if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > LONGEST_MS) throw new TypeError('timeoutMs must be a whole number of milliseconds');
    this.#api = secure('api', api).href.replace(/\/+$/, '');
    this.#timeoutMs = timeoutMs;
    this.#options = { ...options };
    this.#provider = new Provider({ issuer, clientId, clientSecret, timeoutMs, now });
    this.#login = new Login(this.#provider, { issuer, clientId, audience, organizationClaim, returnTo, home, now });
  }

  /** The login in the server. It does not serve an application that logs in in the browser. */
  get login() {
    return this.#login;
  }

  /**
   * Ask before each operation, and keep nothing: an access that was taken away ends in the next question. It never
   * throws. **Only `decision === 'allowed'` lets the operation go on.** It is not sent again by itself, because the
   * first one may have used an approval.
   * @param {Question} question
   * @returns {Promise<Answer>}
   */
  async decide(question) {
    // Without the action, Credencial would answer about the organization, and a wrong name in the code would allow it.
    if (!text(question?.action)) return { decision: 'unavailable', message: 'Nothing was asked: the action is missing' };
    const { body, error } = await this.#ask('', question);
    if (body) {
      const [actor, roles, reason, expiresAt] = [body['actor'], texts(body['roles']), text(body['reason']), text(body['expiresAt'])];
      if (body['decision'] === 'allowed') return { decision: 'allowed', ...((actor === 'person' || actor === 'agent') && { actor }), ...(roles && { roles }) };
      if (body['decision'] === 'pending') return { decision: 'pending', ...(expiresAt && { expiresAt }) };
      if (body['decision'] === 'refused') return { decision: 'refused', reason: reason ?? 'unknown' };
    }
    const { message, status, retryAfter, correlationId } = error ?? UNKNOWN();
    return { decision: 'unavailable', message, ...(status && { status }), ...(retryAfter && { retryAfter }), ...(correlationId && { correlationId }) };
  }

  /**
   * Everything that the person may do in the organization now, only to choose what to show. Each operation is still asked
   * about with `decide`. An empty list does not say why, and the one of an agent is always empty.
   * @param {Pick<Question, 'subject' | 'organizationId'>} who
   * @returns {Promise<string[]>}
   */
  async actionsOf({ subject, organizationId }) {
    const { body, error } = await this.#ask('/actions', { subject, organizationId });
    if (error) throw error;
    const actions = texts(body['actions']);
    if (!actions) throw UNKNOWN();
    return actions;
  }

  /**
   * Where the person may act, only to show the options. Each operation is still asked about. An empty list does not say why.
   * @param {string} subject
   * @returns {Promise<{ id: string, name: string }[]>}
   */
  async organizationsOf(subject) {
    const { body, error } = await this.#ask('/organizations', { subject });
    if (error) throw error;
    const list = body['organizations'];
    if (!Array.isArray(list) || !list.every((one) => text(one?.id) && typeof one.name === 'string')) throw UNKNOWN();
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
   * @returns {Promise<{ body: Record<string, unknown>, error?: undefined } | { body?: undefined, error: CredencialError }>}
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
      const { status } = response;
      if (status === 401) void this.#provider.forgetOwnToken(token);
      const answer = await response.json().catch(() => undefined);
      const body = /** @type {Record<string, unknown>} */ (answer && typeof answer === 'object' ? answer : {});
      if (status === 200) return { body };
      return { error: new CredencialError('unavailable', `Credencial answered ${status}`, { status, retryAfter: secondsOf(response), correlationId: text(body['correlationId']) }) };
    } catch (error) {
      if (!(error instanceof CredencialError)) return { error: new CredencialError('unavailable', signal.aborted ? 'Credencial took too long to answer' : 'Credencial could not be reached') };
      // The other codes are about a person, and here only the application asks.
      return { error: error.code === 'credential-refused' ? error : new CredencialError('unavailable', error.message, error) };
    }
  }
}

const UNKNOWN = () => new CredencialError('unavailable', 'Credencial gave an unknown answer');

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
 * @returns {Credencial}
 */
export const createCredencial = (options) => new Client(options);
