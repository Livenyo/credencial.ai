/** Renews a little before the end, so that a token does not expire on the way. */
const MARGIN_MS = 30_000;
const WAIT_MS = 20_000;
/** What waits in the tab while the person is in the login page. It is worth nothing without the code. */
const ATTEMPT = 'credencial.attempt';
/** Only says that someone entered in this tab, and in which organization, so that a reload asks for the session again. */
const ENTERED = 'credencial.entered';

/**
 * @typedef {'sign-in-required' | 'no-access' | 'refused' | 'interrupted' | 'unavailable'} LoginErrorCode
 *
 * @typedef {object} LoginOptions
 * @property {string} issuer The issuer of the page "Aplicação".
 * @property {string} clientId The "Cliente do login" of the same page. It is not a secret.
 * @property {string} returnTo The whole address where the login brings the person back.
 * @property {string} home The whole address where the person goes after leaving.
 * @property {string} [organizationClaim] The "Campo da organização no token", when the application uses it.
 *
 * @typedef {object} Page What the library needs from the page. Only the tests give another one.
 * @property {() => string} address
 * @property {(address: string) => void} rewrite Changes the address without leaving.
 * @property {(address: string, options: { replace: boolean }) => void} leave
 * @property {Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>} storage
 * @property {() => number} now
 *
 * @typedef {{ accessToken: string, refreshToken: string, idToken: string, renewAt: number }} Tokens
 * @typedef {{ state: string, nonce: string, verifier: string, silent: boolean, organization?: string, from: string }} Attempt
 * @typedef {{ authorization_endpoint: string, token_endpoint: string, end_session_endpoint: string }} Endpoints
 */

/** The message is for who develops. It never has a token, a code or personal data. */
export class LoginError extends Error {
  /**
   * @param {LoginErrorCode} code
   * @param {string} message
   */
  constructor(code, message) {
    super(message);
    this.name = 'LoginError';
    this.code = code;
  }
}

/** @param {Uint8Array} bytes */
const base64url = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const random = () => base64url(crypto.getRandomValues(new Uint8Array(32)));
/**
 * @param {string} token
 * @returns {Record<string, unknown>}
 */
function claimsOf(token) {
  try {
    const body = /** @type {string} */ (token.split('.')[1]).replace(/-/g, '+').replace(/_/g, '/');
    return JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(body), (char) => char.charCodeAt(0))));
  } catch {
    throw new LoginError('refused', 'The login sent a token that cannot be read');
  }
}
/**
 * @param {string} name
 * @param {string} value
 */
function secure(name, value) {
  const url = URL.canParse(value) ? new URL(value) : undefined;
  if (!url || !(url.protocol === 'https:' || (url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)))) throw new TypeError(`${name} must be a whole address with https`);
  return url;
}

/** @returns {Page} */
const thisPage = () => ({
  address: () => location.href,
  rewrite: (address) => history.replaceState(history.state, '', address),
  leave: (address, { replace }) => (replace ? location.replace(address) : location.assign(address)),
  storage: sessionStorage,
  now: Date.now,
});

/**
 * OpenID Connect in the page, without a secret. The tokens live only in this object: closing or reloading the page
 * forgets them. Never put them in `localStorage` or `sessionStorage`, where any script of the page finds them later.
 */
class Login {
  #options;
  #page;
  /** @type {Tokens | undefined} */
  #tokens;
  /** @type {Promise<void> | undefined} */
  #renewing;
  /** @type {Promise<Endpoints> | undefined} */
  #found;
  /** @type {Promise<'in' | 'out' | 'leaving'> | undefined} */
  #opening;

  /**
   * @param {LoginOptions} options
   * @param {Page} page
   */
  constructor(options, page) {
    for (const name of /** @type {const} */ (['issuer', 'returnTo', 'home'])) secure(name, options[name]);
    if (!options.clientId) throw new TypeError('clientId is missing');
    this.#options = { ...options };
    this.#page = page;
  }

  /**
   * Call it when the page opens, before anything that reads the address. `leaving` means that the page is on its
   * way to the login: show nothing. Calling it again gives the same answer, except after `unavailable`: it tries again.
   */
  open() {
    this.#opening ??= this.#open().catch((error) => {
      if (error instanceof LoginError && error.code === 'unavailable') this.#opening = undefined;
      throw error;
    });
    return this.#opening;
  }

  /** @returns {Promise<'in' | 'out' | 'leaving'>} */
  async #open() {
    const address = new URL(this.#page.address());
    const back = new URL(this.#options.returnTo);
    if (address.origin === back.origin && address.pathname === back.pathname && address.searchParams.has('state')) return this.#finish(address.searchParams);
    if (!this.#page.storage.getItem(ENTERED)) return 'out';
    // A redirect, and not a hidden frame: browsers block the cookies of the login inside a frame.
    await this.resume();
    return 'leaving';
  }

  /**
   * Takes the person to the login. With an organization, they enter straight into it. Without one, and with
   * several, they choose.
   * @param {{ organization?: string }} [options]
   */
  start({ organization } = {}) {
    return this.#start({ silent: false, organization });
  }

  /** Asks for the session again, without a form, and comes back to this same page. Use it after `interrupted`. */
  resume() {
    return this.#start({ silent: true, organization: JSON.parse(this.#page.storage.getItem(ENTERED) ?? '{}').organization });
  }

  /** @param {{ silent: boolean, organization: string | undefined }} how */
  async #start({ silent, organization }) {
    const { authorization_endpoint: url } = await this.#discover();
    const { pathname, search, hash } = new URL(this.#page.address());
    /** @type {Attempt} */
    const attempt = { state: random(), nonce: random(), verifier: random(), silent, ...(organization && { organization }), from: pathname + search + hash };
    this.#page.storage.setItem(ATTEMPT, JSON.stringify(attempt));
    const challenge = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(attempt.verifier));
    const params = new URLSearchParams({
      client_id: this.#options.clientId,
      response_type: 'code',
      scope: 'openid',
      redirect_uri: this.#options.returnTo,
      state: attempt.state,
      nonce: attempt.nonce,
      code_challenge: base64url(new Uint8Array(challenge)),
      code_challenge_method: 'S256',
      ...(organization && { organization }),
      ...(silent && { prompt: 'none' }),
    });
    this.#page.leave(`${url}?${params}`, { replace: silent });
  }

  /** To show in the page. Who decides anything is the service, with the access token. */
  get person() {
    if (!this.#tokens) return undefined;
    const { sub, name } = claimsOf(this.#tokens.idToken);
    return { id: String(sub), name: typeof name === 'string' ? name : undefined };
  }

  /** The organization of this login, to show in the page. It authorizes nothing. */
  get organization() {
    return this.#tokens && this.#organizationOf(this.#tokens.accessToken);
  }

  /** @param {string} accessToken */
  #organizationOf(accessToken) {
    const { organizationClaim } = this.#options;
    const value = organizationClaim && claimsOf(accessToken)[organizationClaim];
    return typeof value === 'string' ? value : undefined;
  }

  /** For the header `Authorization` of each call. Calls at the same time share one renewal. */
  async token() {
    if (!this.#tokens) throw this.#page.storage.getItem(ENTERED) ? new LoginError('interrupted', 'The session has to be asked for again') : new LoginError('sign-in-required', 'Nobody entered');
    if (this.#page.now() >= this.#tokens.renewAt) {
      this.#renewing ??= this.#renew(this.#tokens).finally(() => (this.#renewing = undefined));
      await this.#renewing;
    }
    // Someone may have left while it renewed.
    if (!this.#tokens) throw new LoginError('sign-in-required', 'Nobody entered');
    return this.#tokens.accessToken;
  }

  /** @param {Tokens} current */
  async #renew(current) {
    const answer = await this.#ask({ grant_type: 'refresh_token', refresh_token: current.refreshToken });
    if (this.#tokens !== current) return;
    if (answer === 'busy') throw new LoginError('unavailable', 'The login is not available now');
    if (answer === 'refused') {
      this.#forget();
      throw new LoginError('sign-in-required', 'The session ended');
    }
    if (answer === 'lost') {
      // It may have been used. Sending it twice would end the session in every tab.
      this.#tokens = undefined;
      throw new LoginError('interrupted', 'The login did not answer the renewal');
    }
    this.#tokens = answer;
  }

  /**
   * Takes the person out of this page at once, and then out of Credencial. If it throws, only the second part is
   * missing: say that the session is still open in this browser.
   */
  async end() {
    const idToken = this.#tokens?.idToken;
    this.#forget();
    const { end_session_endpoint: url } = await this.#discover();
    this.#page.leave(`${url}?${new URLSearchParams({ client_id: this.#options.clientId, post_logout_redirect_uri: this.#options.home, ...(idToken && { id_token_hint: idToken }) })}`, { replace: false });
  }

  #forget() {
    this.#tokens = undefined;
    this.#page.storage.removeItem(ENTERED);
  }

  /**
   * @param {URLSearchParams} params
   * @returns {Promise<'in' | 'out'>}
   */
  async #finish(params) {
    const { storage } = this.#page;
    const { issuer, clientId, returnTo } = this.#options;
    /** @type {Attempt | null} */
    const attempt = JSON.parse(storage.getItem(ATTEMPT) ?? 'null');
    // Each attempt answers once, and the code leaves the address before anything else happens.
    storage.removeItem(ATTEMPT);
    // Without the attempt of this same tab, someone may be trying to log the person into another account.
    const ours = attempt && params.get('state') === attempt.state && params.get('iss') === issuer;
    this.#page.rewrite(ours ? new URL(returnTo).origin + attempt.from : returnTo);
    if (!ours) throw new LoginError('refused', 'Not the login that this tab started');

    const code = params.get('code');
    if (!code) {
      const error = params.get('error');
      if (error === 'temporarily_unavailable' || error === 'server_error') throw new LoginError('unavailable', 'The login is not available now');
      this.#forget();
      // The session ended while the page was closed, or the person has to choose. It is not a failure.
      if (attempt.silent) return 'out';
      throw error === 'access_denied' ? new LoginError('no-access', 'The person has no access') : new LoginError('refused', 'The login did not give a code');
    }
    const answer = await this.#ask({ grant_type: 'authorization_code', code, redirect_uri: returnTo, code_verifier: attempt.verifier });
    if (answer === 'refused') throw new LoginError('refused', 'The login refused the code');
    if (typeof answer === 'string') throw new LoginError('unavailable', 'The login is not available now');
    // It came straight from the login over HTTPS, so the page does not check the signature. The services always do.
    const { iss, aud, exp, nonce } = claimsOf(answer.idToken);
    if (iss !== issuer || aud !== clientId || nonce !== attempt.nonce || !(Number(exp) * 1000 > this.#page.now())) throw new LoginError('refused', 'Another login answered');
    const organization = this.#organizationOf(answer.accessToken);
    if (this.#options.organizationClaim && attempt.organization && organization !== attempt.organization) throw new LoginError('refused', 'Another organization answered');
    this.#tokens = answer;
    storage.setItem(ENTERED, JSON.stringify({ organization }));
    return 'in';
  }

  /**
   * `busy` did not use what was sent. `lost` may have used it.
   * @param {Record<string, string>} body
   * @returns {Promise<Tokens | 'refused' | 'busy' | 'lost'>}
   */
  async #ask(body) {
    const { token_endpoint: url } = await this.#discover();
    try {
      const response = await fetch(url, { ...ALONE, method: 'POST', body: new URLSearchParams({ client_id: this.#options.clientId, ...body }), signal: AbortSignal.timeout(WAIT_MS) });
      if (response.status === 503 || response.status === 429) return 'busy';
      if (response.status === 400 || response.status === 401) return 'refused';
      if (!response.ok) return 'lost';
      const { access_token: accessToken, refresh_token: refreshToken, id_token: idToken, expires_in: seconds } = await response.json();
      if (![accessToken, refreshToken, idToken].every((token) => typeof token === 'string') || !(seconds > 0)) return 'lost';
      return { accessToken, refreshToken, idToken, renewAt: this.#page.now() + seconds * 1000 - MARGIN_MS };
    } catch {
      return 'lost';
    }
  }

  /** The addresses come from the login itself. A failure is not kept. */
  #discover() {
    this.#found ??= this.#readEndpoints().catch((error) => {
      this.#found = undefined;
      throw error instanceof LoginError ? error : new LoginError('unavailable', 'The login did not answer');
    });
    return this.#found;
  }

  /** @returns {Promise<Endpoints>} */
  async #readEndpoints() {
    const { issuer } = this.#options;
    const response = await fetch(`${issuer}/.well-known/openid-configuration`, { ...ALONE, signal: AbortSignal.timeout(WAIT_MS) });
    if (!response.ok) throw new Error('Unexpected answer');
    const found = await response.json();
    // The code and the tokens go only to the login.
    const elsewhere = ['authorization_endpoint', 'token_endpoint', 'end_session_endpoint'].some((name) => !URL.canParse(found[name]) || new URL(found[name]).origin !== new URL(issuer).origin);
    if (found.issuer !== issuer || elsewhere) throw new LoginError('refused', 'Another login answered');
    return found;
  }
}

/** No cookie, no address of the page, no redirect to somewhere else.
 * @type {RequestInit} */
const ALONE = { credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error', cache: 'no-store' };

/**
 * One for each page.
 * @param {LoginOptions} options
 * @param {Page} [page]
 */
export function createLogin(options, page = thisPage()) {
  const marks = /** @type {Record<symbol, unknown>} */ (/** @type {unknown} */ (globalThis));
  // A script from outside would reach the tokens, and there is no way to take it out of a page that is open.
  if (marks[Symbol.for('credencial.optional')]) throw new TypeError('Optional scripts are running in this page. Call createLogin before the cookie notice opens');
  marks[Symbol.for('credencial.login')] = true;
  return new Login(options, page);
}
