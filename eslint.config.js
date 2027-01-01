import js from '@eslint/js';
import tseslint from 'typescript-eslint';

const named = (...names) => Object.fromEntries(names.map((name) => [name, 'readonly']));

export default tseslint.config(
  { ignores: ['**/types/**', '**/test-results/**', '**/playwright-report/**'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['packages/browser/src/**'],
    languageOptions: { globals: named('AbortSignal', 'addEventListener', 'atob', 'btoa', 'console', 'crypto', 'document', 'fetch', 'history', 'localStorage', 'location', 'sessionStorage', 'setTimeout', 'TextDecoder', 'TextEncoder', 'URL', 'URLSearchParams') },
  },
  { files: ['packages/node/src/**'], languageOptions: { globals: named('AbortSignal', 'fetch', 'setTimeout', 'URL', 'URLSearchParams') } },
  { files: ['scripts/**'], languageOptions: { globals: named('console', 'process', 'URL') } },
);
