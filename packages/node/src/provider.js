import { createRemoteJWKSet, errors, jwtVerify } from 'jose';
import { CredencialError } from './error.js';

/** Renews a little before the end, so that a token does not expire on the way. */
const MARGIN_MS = 30_000;
/** A key that was taken away after a leak stops being accepted after this. */
const KEYS_MS = 300_000;
/** A strange token does not make us read the keys again and again. */
const KEYS_PAUSE_MS = 30_000;
/** What is wrong with the token itself. Anything else is a failure to check it. */
const OF_THE_TOKEN = [errors.JWTExpired, errors.JWTClaimValidationFailed, errors.JWTInvalid, errors.JWSInvalid, errors.JWSSignatureVerificationFailed, errors.JWKSNoMatchingKey, errors.JWKSMultipleMatchingKeys, errors.JOSEAlgNotAllowed, errors.JOSENotSupported];

/** @param {Response} response */
export function secondsOf({ headers }) {
  const seconds = Number(headers.get('retry-after'));
  return seconds > 0 ? seconds : undefined;
}

/**
 * @typedef {{ authorization_endpoint: string, token_endpoint: string, end_session_endpoint: string, jwks_uri: string }} Endpoints
 * @typedef {{ issuer: string, clientId: string, clientSecret: string, timeoutMs: number, now: () => number }} ProviderOptions
 */

/** The login of the tenant: its addresses, its keys and the tokens that it gives. Used only inside this package. */
export class Provider {
  #options;
  /** @type {Promise<{ endpoints: Endpoints, keys: ReturnType<typeof createRemoteJWKSet> }> | undefined} */
  #found;
  /** @type {{ token: Promise<string>, renewAt: number } | undefined} */
  #own;

  /** @param {ProviderOptions} options */
  constructor(options) {
    this.#options = options;
  }

  /** The token with which the application itself asks. Questions at the same time share one request. */
  ownToken() {
    if (this.#own && this.#options.now() < this.#own.renewAt) return this.#own.token;
    /** @type {{ token: Promise<string>, renewAt: number }} */
    const own = {
      renewAt: Infinity,
      token: this.ask({ grant_type: 'client_credentials' }).then((answer) => {
        if (typeof answer['access_token'] !== 'string') throw new CredencialError('unavailable', 'The login gave no token to the application');
        own.renewAt = this.renewAt(answer['expires_in']);
        return answer['access_token'];
      }),
    };
    this.#own = own;
    own.token.catch(() => this.#forget(own));
    return own.token;
  }

  /** The API did not accept it. Another one that came meanwhile stays. @param {string} token */
  async forgetOwnToken(token) {
    const own = this.#own;
    if (own && (await own.token.catch(() => undefined)) === token) this.#forget(own);
  }

  /** @param {unknown} own */
  #forget(own) {
    if (this.#own === own) this.#own = undefined;
  }

  /** @param {unknown} seconds */
  renewAt(seconds) {
    return this.#options.now() + (Number(seconds) || 0) * 1000 - MARGIN_MS;
  }

  /**
   * Signature, issuer and time, only with RS256: never with the algorithm that the token asks for.
   * @param {unknown} token
   * @param {string} [audience]
   */
  async check(token, audience) {
    if (typeof token !== 'string') throw new CredencialError('refused', 'There is no token');
    const { keys } = await this.discover();
    try {
      const { payload } = await jwtVerify(token, keys, {
        issuer: this.#options.issuer,
        algorithms: ['RS256'],
        requiredClaims: ['sub', 'exp'],
        currentDate: new Date(this.#options.now()),
        ...(audience !== undefined && { audience }),
      });
      return /** @type {import('jose').JWTPayload & { sub: string }} */ (payload);
    } catch (error) {
      // Only the kind of failure: the original error brings what is inside the token.
      if (OF_THE_TOKEN.some((kind) => error instanceof kind)) throw new CredencialError('refused', `The token is not valid (${/** @type {{ code: string }} */ (error).code})`);
      throw new CredencialError('unavailable', 'The keys of the login could not be read');
    }
  }

  /** Before something that is worth one use, and that would be lost if its answer could not be checked. */
  async readKeys() {
    const { keys } = await this.discover();
    if (keys.fresh) return;
    await keys.reload().catch(() => {
      throw new CredencialError('unavailable', 'The keys of the login could not be read');
    });
  }

  /**
   * `refused` is only of the code or the refresh token that was sent. `unavailable` did not use what was sent. `interrupted` may have used it.
   * @param {Record<string, string>} body
   * @returns {Promise<Record<string, unknown>>}
   */
  async ask(body) {
    const { endpoints } = await this.discover();
    const { clientId, clientSecret, timeoutMs } = this.#options;
    /** @type {Response | undefined} */
    let response;
    /** @type {Record<string, unknown> | null | undefined} */
    let answer;
    try {
      response = await fetch(endpoints.token_endpoint, {
        method: 'POST',
        body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret, ...body }),
        redirect: 'error',
        signal: AbortSignal.timeout(timeoutMs),
      });
      answer = /** @type {Record<string, unknown> | null | undefined} */ (await response.json().catch((error) => {
        if (response?.ok) throw error;
      }));
    } catch {
      throw new CredencialError('interrupted', 'The answer of the login was lost');
    }
    const { status } = response;
    const error = answer?.['error'];
    const message = `The login answered ${status}`;
    if (status === 401 || error === 'invalid_client' || error === 'unauthorized_client') throw new CredencialError('credential-refused', 'The login refused the credential of the application', { status });
    if (status === 400 && error === 'invalid_grant') throw new CredencialError('refused', message, { status });
    // A proxy in the way says 403 or 404 too, and that ends no session.
    if (status === 503 || (status >= 400 && status < 500)) throw new CredencialError('unavailable', message, { status, retryAfter: secondsOf(response) });
    if (!response.ok || !answer) throw new CredencialError('interrupted', message, { status });
    return answer;
  }

  /** The addresses come from the login itself. A failure is not kept. */
  discover() {
    this.#found ??= this.#discover().catch((error) => {
      this.#found = undefined;
      throw error instanceof CredencialError ? error : new CredencialError('unavailable', 'The login did not answer');
    });
    return this.#found;
  }

  async #discover() {
    const { issuer, timeoutMs } = this.#options;
    const response = await fetch(`${issuer}/.well-known/openid-configuration`, { redirect: 'error', signal: AbortSignal.timeout(timeoutMs) });
    if (!response.ok) throw new CredencialError('unavailable', `The login answered ${response.status}`, { status: response.status, retryAfter: secondsOf(response) });
    const endpoints = /** @type {Endpoints & { issuer: string }} */ (await response.json());
    // The secret and the tokens go only to the login.
    const elsewhere = /** @type {const} */ (['authorization_endpoint', 'token_endpoint', 'end_session_endpoint', 'jwks_uri']).some((name) => !URL.canParse(endpoints[name]) || new URL(endpoints[name]).origin !== new URL(issuer).origin);
    if (endpoints.issuer !== issuer || elsewhere) throw new CredencialError('unavailable', 'Another login answered. Copy the issuer exactly as it is in the panel');
    return { endpoints, keys: createRemoteJWKSet(new URL(endpoints.jwks_uri), { timeoutDuration: timeoutMs, cacheMaxAge: KEYS_MS, cooldownDuration: KEYS_PAUSE_MS }) };
  }
}
