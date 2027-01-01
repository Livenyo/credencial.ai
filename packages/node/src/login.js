import { createHash, randomBytes } from 'node:crypto';
import { CredencialError } from './error.js';

/** For how long a request that read the session just before a renewal still gets the new tokens. */
const SHARED_MS = 10_000;
const random = () => randomBytes(32).toString('base64url');

/**
 * @typedef {object} Attempt What the server keeps while the person is in the login page, tied to that browser.
 * @property {string} state
 * @property {string} nonce
 * @property {string} verifier
 * @property {string} [organization]
 *
 * @typedef {object} Tokens Keep them only in the server.
 * @property {string} accessToken
 * @property {string} refreshToken
 * @property {string} idToken
 * @property {number} renewAt When to call `renew`, to compare with `Date.now()`.
 *
 * @typedef {object} Entered
 * @property {string} subject Identifies the person, and never changes. Use it in `decide`.
 * @property {string} [name] Only to show in the page.
 * @property {string} [organizationId] For which organization the person entered. It authorizes nothing.
 * @property {Tokens} tokens
 */

/** OpenID Connect in the server, with the code flow and PKCE. Create it with `createCredencial`. */
export class Login {
  #provider;
  #options;
  /** @type {Map<string, { renewal: Promise<Tokens>, until: number }>} */
  #renewals = new Map();

  /**
   * @param {import('./provider.js').Provider} provider
   * @param {{ issuer: string, clientId: string, audience: string | undefined, organizationClaim: string | undefined, returnTo: string | undefined, home: string | undefined, now: () => number }} options
   */
  constructor(provider, options) {
    this.#provider = provider;
    this.#options = options;
  }

  #returnTo() {
    if (!this.#options.returnTo) throw new TypeError('returnTo is missing');
    return this.#options.returnTo;
  }

  /**
   * Keep `attempt` in the server, tied to this browser by a cookie, and redirect the person to `url`.
   * @param {{ organization?: string }} [options] With an organization, the person enters straight into it. It needs
   *   `organizationClaim`.
   * @returns {Promise<{ url: string, attempt: Attempt }>}
   */
  async start({ organization } = {}) {
    const returnTo = this.#returnTo();
    if (organization && !this.#options.organizationClaim) throw new TypeError('organizationClaim is missing: without it the login ignores the organization');
    const { endpoints } = await this.#provider.discover();
    const attempt = { state: random(), nonce: random(), verifier: random(), ...(organization && { organization }) };
    const params = new URLSearchParams({
      client_id: this.#options.clientId,
      response_type: 'code',
      scope: 'openid',
      redirect_uri: returnTo,
      state: attempt.state,
      nonce: attempt.nonce,
      code_challenge: createHash('sha256').update(attempt.verifier).digest('base64url'),
      code_challenge_method: 'S256',
      ...(organization && { organization }),
    });
    return { url: `${endpoints.authorization_endpoint}?${params}`, attempt };
  }

  /**
   * Call it when the person comes back. Delete the attempt first: each one answers once. After any error, the way out
   * is another `start`, and never this same address again.
   * @param {string | URL} address The address that the browser asked for. In Node, `request.url`.
   * @param {Attempt | undefined} attempt What was kept for this same browser.
   * @returns {Promise<Entered>}
   */
  async finish(address, attempt) {
    const { issuer, clientId, audience, organizationClaim } = this.#options;
    const returnTo = this.#returnTo();
    const params = URL.canParse(String(address), returnTo) ? new URL(address, returnTo).searchParams : new URLSearchParams();
    // Without the attempt of this same browser, someone may be trying to log the person into another account.
    if (!attempt?.state || !attempt.nonce || !attempt.verifier || params.get('state') !== attempt.state || params.get('iss') !== issuer) throw new CredencialError('refused', 'Not the login that this browser started');
    const code = params.get('code');
    if (!code) {
      const error = params.get('error');
      if (error === 'access_denied') throw new CredencialError('no-access', 'The person has no access');
      // The person took too long, or entered in another tab. The login is fine, and another start solves it.
      if (params.get('error_description') === 'authentication_expired') throw new CredencialError('refused', 'The page of the login had expired');
      if (error === 'temporarily_unavailable' || error === 'server_error') throw new CredencialError('unavailable', 'The login is not available now');
      throw new CredencialError('refused', 'The login did not give a code');
    }
    await this.#provider.readKeys();
    const tokens = await this.#ask({ grant_type: 'authorization_code', code, redirect_uri: returnTo, code_verifier: attempt.verifier });
    const identity = await this.#provider.check(tokens.idToken, clientId);
    if (identity['nonce'] !== attempt.nonce || (identity['azp'] ?? clientId) !== clientId) throw new CredencialError('refused', 'Another login answered');
    /** @type {Entered} */
    const entered = { subject: identity.sub, ...(typeof identity['name'] === 'string' && { name: identity['name'] }), tokens };
    if (organizationClaim) {
      const organizationId = (await this.#provider.check(tokens.accessToken, audience))[organizationClaim];
      if (typeof organizationId !== 'string' || !organizationId) throw new CredencialError('refused', 'The token has no organization');
      if (attempt.organization && organizationId !== attempt.organization) throw new CredencialError('refused', 'Another organization answered');
      entered.organizationId = organizationId;
    }
    return entered;
  }

  /**
   * Call it when `Date.now() >= tokens.renewAt`, and keep what it gives: each refresh token is worth one use, and using
   * it twice ends the session. Calls at the same time share one renewal, only inside this process: with more than one
   * server, hold a lock for the session.
   * @param {Pick<Tokens, 'refreshToken'>} tokens
   * @returns {Promise<Tokens>}
   */
  renew({ refreshToken }) {
    const shared = this.#renewals.get(refreshToken);
    if (shared && this.#options.now() < shared.until) return shared.renewal;
    const renewal = this.#ask({ grant_type: 'refresh_token', refresh_token: refreshToken }).catch((error) => {
      throw error instanceof CredencialError && error.code === 'refused' ? new CredencialError('sign-in-required', 'The session ended', { status: error.status }) : error;
    });
    const one = { renewal, until: Infinity };
    this.#renewals.set(refreshToken, one);
    const forget = () => this.#renewals.get(refreshToken) === one && this.#renewals.delete(refreshToken);
    renewal.then(() => {
      one.until = this.#options.now() + SHARED_MS;
      setTimeout(forget, SHARED_MS).unref();
    }, forget);
    return renewal;
  }

  /**
   * Where to send the person after deleting your session. Without this, they are still inside Credencial.
   * @param {Partial<Pick<Tokens, 'idToken'>>} [tokens]
   * @returns {Promise<string>}
   */
  async endUrl({ idToken } = {}) {
    const { clientId, home } = this.#options;
    if (!home) throw new TypeError('home is missing');
    const { endpoints } = await this.#provider.discover();
    return `${endpoints.end_session_endpoint}?${new URLSearchParams({ client_id: clientId, post_logout_redirect_uri: home, ...(idToken && { id_token_hint: idToken }) })}`;
  }

  /**
   * @param {Record<string, string>} body
   * @returns {Promise<Tokens>}
   */
  async #ask(body) {
    const { access_token: accessToken, refresh_token: refreshToken, id_token: idToken, expires_in: seconds } = await this.#provider.ask(body);
    if (typeof accessToken !== 'string' || typeof refreshToken !== 'string' || typeof idToken !== 'string') throw new CredencialError('interrupted', 'The login gave an incomplete answer');
    return { accessToken, refreshToken, idToken, renewAt: this.#provider.renewAt(seconds) };
  }
}
