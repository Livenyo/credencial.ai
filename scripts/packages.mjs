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
  node: {
    files: ['LICENSE', 'README.md', 'package.json', 'src/address.js', 'src/error.js', 'src/index.js', 'src/login.js', 'src/provider.js', 'types/address.d.ts', 'types/error.d.ts', 'types/index.d.ts', 'types/login.d.ts', 'types/provider.d.ts'],
    dependencies: ['jose'],
    // The flag is for the oldest version that it serves. In the others it changes nothing.
    test: ['--experimental-strip-types', '--test', 'packages/node/e2e/installed.ts'],
    use: `import { createCredencial, CredencialError, type Answer, type Attempt, type Credencial, type Tokens } from '@credencial-ai/node';
const credencial: Credencial = createCredencial({ issuer: 'https://login.example.com/a', clientId: 'application', clientSecret: 'made-up', api: 'https://api.example.com', audience: 'orders' });
const answer: Answer = await credencial.decide({ subject: 'a', organizationId: 'b', action: 'see-orders', operation: { id: 'c', description: 'd' } });
export const why: string | undefined = answer.decision === 'refused' ? answer.reason : answer.decision === 'unavailable' ? answer.message : undefined;
export const { kind, subject }: { kind: 'person' | 'agent' | 'application'; subject: string } = await credencial.verify(undefined, { accept: ['agent'] });
export const { url, attempt }: { url: string; attempt: Attempt } = await credencial.login.start();
export const tokens: Tokens = (await credencial.login.finish(url, attempt)).tokens;
export const code = (error: unknown) => (error instanceof CredencialError ? error.code : undefined);
// A double for the tests of the customer, without the class.
export const double: Pick<Credencial, 'decide'> = { decide: async () => ({ decision: 'refused', reason: 'no-access' }) };
// @ts-expect-error The action is missing.
await credencial.decide({ subject: 'a', organizationId: 'b' });
// @ts-expect-error Who the API expects is missing.
await credencial.verify('token');
// @ts-expect-error The secret is missing.
createCredencial({ issuer: 'https://login.example.com/a', clientId: 'application', api: 'https://api.example.com' });
`,
  },
};
