// Uses what `scripts/test-package.mjs` installed, and never the code of this folder.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { after, before, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type * as Package from '../src/index.js';
import { AUDIENCE, CLIENT, PERSON, SECRET, Service, STORE } from '../test/service.ts';

const project = fileURLToPath(new URL('../../../test-results/projects/node/', import.meta.url));
const require = createRequire(`${project}index.js`);
const { createCredencial, CredencialError } = (await import(pathToFileURL(require.resolve('@credencial-ai/node')).href)) as typeof Package;

const service = new Service();
let credencial: Package.Credencial;
before(async () => {
  await service.open();
  credencial = createCredencial({ issuer: service.issuer, clientId: CLIENT, clientSecret: SECRET, api: service.url, audience: AUDIENCE, returnTo: 'https://app.example.com/retorno', home: 'https://app.example.com/' });
});
after(() => service.close());

test('a person enters, acts, renews and leaves', async () => {
  const { attempt } = await credencial.login.start();
  service.nonce = attempt.nonce;
  const { subject, tokens } = await credencial.login.finish(`/retorno?${new URLSearchParams({ state: attempt.state, iss: service.issuer, code: 'code-1' })}`, attempt);
  assert.equal(subject, PERSON);
  assert.equal((await credencial.decide({ subject, organizationId: STORE, action: 'see-orders' })).decision, 'allowed');
  assert.deepEqual(await credencial.actionsOf({ subject, organizationId: STORE }), ['cancel-order', 'see-orders']);
  assert.notEqual((await credencial.login.renew(tokens)).refreshToken, tokens.refreshToken);
  assert.match(await credencial.login.endUrl(tokens), /\/logout\?/);
});

test('an agent is known by its token, and nobody else enters', async () => {
  assert.deepEqual(await credencial.verify(await service.agentToken(), { accept: ['agent'] }), { kind: 'agent', subject: PERSON });
  await assert.rejects(credencial.verify(await service.token(), { accept: ['agent'] }), (error) => error instanceof CredencialError && error.code === 'refused');
});

test('CommonJS can use it, and a bundle for the browser cannot', () => {
  const print = "console.log(typeof require('@credencial-ai/node').createCredencial)";
  assert.equal(execFileSync(process.execPath, ['-e', print], { cwd: project, encoding: 'utf8' }).trim(), 'function');
  const browser = spawnSync(process.execPath, ['--conditions=browser', '-e', print], { cwd: project, encoding: 'utf8' });
  assert.match(browser.stderr, /ERR_PACKAGE_PATH_NOT_EXPORTED/);
});
