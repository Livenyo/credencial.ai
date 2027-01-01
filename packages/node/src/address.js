/**
 * The secret and the tokens go through these addresses. Without HTTPS, only in the same computer.
 * @param {string} name
 * @param {unknown} value
 */
export function secure(name, value) {
  const url = typeof value === 'string' && URL.canParse(value) ? new URL(value) : undefined;
  if (!url || !(url.protocol === 'https:' || (url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)))) throw new TypeError(`${name} must be a whole address with https`);
  return url;
}
