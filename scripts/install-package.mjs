// Installs the package in an empty project, as a customer does, for the tests in `packages/browser/e2e`.
// Without an argument it packs the code of this folder. With one, it installs that version from npm.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const NAME = '@credencial-ai/browser';
const version = process.argv[2];
if (version && !/^\d+\.\d+\.\d+(-[a-z0-9.]+)?$/.test(version)) throw new Error('Give a whole version, such as 1.2.3');

// The npm that is running this script, or the one beside Node: no shell, on any system.
const npmPath = process.env.npm_execpath ?? join(process.execPath, '..', 'node_modules', 'npm', 'bin', 'npm-cli.js');
const npm = (args, cwd) => execFileSync(process.execPath, [npmPath, ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] });

const packed = mkdtempSync(join(tmpdir(), 'credencial-pack-'));
const project = join(root, 'test-results', 'project');
try {
  let wanted = `${NAME}@${version}`;
  if (!version) {
    npm(['pack', '-w', NAME, '--pack-destination', packed], root);
    wanted = join(packed, readdirSync(packed).find((file) => file.endsWith('.tgz')));
  }
  rmSync(project, { recursive: true, force: true });
  mkdirSync(project, { recursive: true });
  writeFileSync(join(project, 'package.json'), JSON.stringify({ name: 'empty-project', private: true, type: 'module' }));
  npm(['install', '--ignore-scripts', '--no-audit', '--no-fund', wanted], project);

  const installed = join(project, 'node_modules', NAME);
  const files = readdirSync(installed, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name).slice(installed.length + 1).replaceAll('\\', '/')).sort();
  const expected = ['LICENSE', 'README.md', 'package.json', 'src/consent.js', 'src/login.js', 'types/consent.d.ts', 'types/login.d.ts'];
  if (files.join() !== expected.join()) throw new Error(`Unexpected files in the package: ${files.join(', ')}`);
  const { version: found, dependencies, license, scripts } = JSON.parse(readFileSync(join(installed, 'package.json'), 'utf8'));
  if (version && found !== version) throw new Error(`Installed ${found}`);
  if (dependencies || license !== 'Apache-2.0' || scripts?.install || scripts?.postinstall) throw new Error('The package has dependencies, another license or a script of installation');

  // The types serve who installs it, with nothing else configured.
  const use = `import { createLogin, LoginError } from '${NAME}';
import { createConsent } from '${NAME}/consent';
const login = createLogin({ issuer: 'https://login.example.com/a', clientId: 'page', returnTo: 'https://app.example.com/retorno', home: 'https://app.example.com/' });
export const state: 'in' | 'out' | 'leaving' = await login.open();
export const token: string = await login.token();
export const code = (error: unknown) => (error instanceof LoginError ? error.code : undefined);
const cookies = createConsent({ api: 'https://api.example.com', tenant: 'aurora', onAccept: (accepted: string[]) => void accepted });
export const allowed: boolean = cookies.allows('analise');
// @ts-expect-error The issuer is missing.
createLogin({ clientId: 'page' });
`;
  writeFileSync(join(project, 'use.ts'), use);
  execFileSync(process.execPath, [join(root, 'node_modules', 'typescript', 'bin', 'tsc'), '--noEmit', '--strict', '--target', 'ES2022', '--module', 'NodeNext', join(project, 'use.ts')], { stdio: 'inherit' });
  console.log(`${NAME} ${found} installed, with ${files.length} files`);
} finally {
  rmSync(packed, { recursive: true, force: true });
}
