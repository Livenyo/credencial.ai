/**
 * - `refused`: what arrived is not valid. Answer 401, or start another login.
 * - `no-access`: the person has no access to any organization, or to the one that was asked for.
 * - `sign-in-required`: the session ended. Delete yours and start another login.
 * - `interrupted`: the answer to a renewal was lost. Start another login: who is still inside sees no form.
 * - `credential-refused`: the login does not accept the secret of the application. Nobody is at fault in the page.
 * - `unavailable`: Credencial did not answer, or something is wrong in the request: `status` tells them apart.
 * @typedef {'refused' | 'no-access' | 'sign-in-required' | 'interrupted' | 'credential-refused' | 'unavailable'} CredencialErrorCode
 */

/**
 * @typedef {object} Details What came with the answer, when there was one.
 * @property {number} [status] The HTTP status.
 * @property {number} [retryAfter] How many seconds to wait.
 * @property {string} [correlationId] The support asks for it.
 */

/** The message is for who develops. It never has a token, a code, a secret or personal data, so it may go to a log. */
export class CredencialError extends Error {
  /**
   * @param {CredencialErrorCode} code
   * @param {string} message
   * @param {Details} [details]
   */
  constructor(code, message, { status, retryAfter, correlationId } = {}) {
    super(message);
    this.name = 'CredencialError';
    this.code = code;
    this.status = status;
    this.retryAfter = retryAfter;
    this.correlationId = correlationId;
  }
}
