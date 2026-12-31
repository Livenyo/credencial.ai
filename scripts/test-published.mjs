// The same tests of `npm run test:package`, with a version that is already on npm.
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const version = process.argv[2];
if (!version) throw new Error('Give the version: npm run test:package:published -- 1.2.3');
const run = (...args) => execFileSync(process.execPath, args, { cwd: root, stdio: 'inherit' });
run(join(root, 'scripts', 'install-package.mjs'), version);
run(join(root, 'node_modules', '@playwright', 'test', 'cli.js'), 'test');
