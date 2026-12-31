# Changelog of @credencial-ai/browser

Until 1.0, a change that asks you to edit your code raises the second number. A fix raises the third.
Security fixes are also announced in the [advisories](https://github.com/Livenyo/credencial.ai/security/advisories).

## 0.4.0

First version on npm.

- Login with OpenID Connect and PKCE for applications that run in the browser. Tokens stay only in memory.
- Cookie notice that waits for an answer, keeps the proof of the choice and runs only the scripts that were accepted.

If you used the package downloaded from the integration guide, version 0.3.0 or older:

- The name changed from `@credencial/browser` to `@credencial-ai/browser`.
- `open()` of the login tries again after `unavailable`.
- The cookie notice covers the page until the person answers. Do not call `cookies.open()` in the page of your privacy policy.
