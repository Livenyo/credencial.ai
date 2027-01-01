// Installs a package in an empty project, as a customer does, and runs the tests of `packages/<package>/e2e` with it.
//   npm run test:package                     every package, from the code of this folder
//   npm run test:package -- browser          only this one
//   npm run test:package -- browser 1.2.3    a version that is already on npm
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PACKAGES } from './packages.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const [chosen, version] = process.argv.slice(2);
if (chosen && !Object.hasOwn(PACKAGES, chosen)) throw new Error(`Choose one of: ${Object.keys(PACKAGES).join(', ')}`);
if (version && !/^\d+\.\d+\.\d+(-[a-z0-9.]+)?$/.test(version)) throw new Error('Give a whole version, such as 1.2.3');

// The npm that is running this script, or the one beside Node: no shell, on any system.
const npmPath = process.env.npm_execpath ?? join(process.execPath, '..', 'node_modules', 'npm', 'bin', 'npm-cli.js');
const npm = (args, cwd) => execFileSync(process.execPath, [npmPath, ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] });

/** @param {string} key */
function install(key) {
  const name = `@credencial-ai/${key}`;
  const { files, dependencies: allowed, use } = PACKAGES[key];
  const project = join(root, 'test-results', 'projects', key);
  const packed = mkdtempSync(join(tmpdir(), 'credencial-pack-'));
  try {
    let wanted = `${name}@${version}`;
    if (!version) {
      npm(['pack', '-w', name, '--pack-destination', packed], root);
      wanted = join(packed, readdirSync(packed).find((file) => file.endsWith('.tgz')));
    }
    rmSync(project, { recursive: true, force: true });
    mkdirSync(project, { recursive: true });
    writeFileSync(join(project, 'package.json'), JSON.stringify({ name: 'empty-project', private: true, type: 'module' }));
    npm(['install', '--ignore-scripts', '--no-audit', '--no-fund', wanted], project);

    const installed = join(project, 'node_modules', name);
    const found = readdirSync(installed, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name).slice(installed.length + 1).replaceAll('\\', '/')).sort();
    if (found.join() !== files.join()) throw new Error(`Unexpected files in the package: ${found.join(', ')}`);
    const { version: installedVersion, dependencies = {}, license, scripts } = JSON.parse(readFileSync(join(installed, 'package.json'), 'utf8'));
    if (version && installedVersion !== version) throw new Error(`Installed ${installedVersion}`);
    if (Object.keys(dependencies).join() !== allowed.join() || license !== 'Apache-2.0' || scripts?.install || scripts?.postinstall) throw new Error('The package has other dependencies, another license or a script of installation');

    // The types serve who installs it, with nothing else configured.
    writeFileSync(join(project, 'use.ts'), use);
    execFileSync(process.execPath, [join(root, 'node_modules', 'typescript', 'bin', 'tsc'), '--noEmit', '--strict', '--target', 'ES2022', '--module', 'NodeNext', join(project, 'use.ts')], { stdio: 'inherit' });
    console.log(`${name} ${installedVersion} installed, with ${files.length} files`);
  } finally {
    rmSync(packed, { recursive: true, force: true });
  }
}

for (const key of chosen ? [chosen] : Object.keys(PACKAGES)) {
  install(key);
  execFileSync(process.execPath, PACKAGES[key].test, { cwd: root, stdio: 'inherit' });
}
