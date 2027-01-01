/**
 * What each package must have when a customer installs it. Any other file, dependency or script is a mistake.
 * @type {Record<string, { files: string[], dependencies: string[], test: string[], use: string }>}
 */
export const PACKAGES = {
  browser: {
    files: ['LICENSE', 'README.md', 'package.json', 'src/consent.js', 'src/login.js', 'types/consent.d.ts', 'types/login.d.ts'],
    dependencies: [],
    test: ['node_modules/@playwright/test/cli.js', 'test'],
    use: `import { createLogin, LoginError } from '@credencial-ai/browser';
import { createConsent } from '@credencial-ai/browser/consent';
const login = createLogin({ issuer: 'https://login.example.com/a', clientId: 'page', returnTo: 'https://app.example.com/retorno', home: 'https://app.example.com/' });
export const state: 'in' | 'out' | 'leaving' = await login.open();
export const token: string = await login.token();
export const code = (error: unknown) => (error instanceof LoginError ? error.code : undefined);
const cookies = createConsent({ api: 'https://api.example.com', tenant: 'aurora', onAccept: (accepted: string[]) => void accepted });
export const allowed: boolean = cookies.allows('analise');
// @ts-expect-error The issuer is missing.
createLogin({ clientId: 'page' });
`,
  },
};
