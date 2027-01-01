import { test as base } from '@playwright/test';
import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type RequestListener, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';

/** What was installed by `scripts/test-package.mjs`, and never the code of this folder. */
const INSTALLED = fileURLToPath(new URL('../../../test-results/projects/browser/node_modules/@credencial-ai/browser/', import.meta.url));
/** A careful policy, as in the guide: no code and no style in the text of the page, except what the page itself marks. */
const POLICY = (elsewhere: string) => `default-src 'none'; script-src 'self' 'nonce-page'; style-src 'nonce-page'; connect-src ${elsewhere}; base-uri 'none'`;

export const NOTICE = {
  version: '1', draft: true, validDays: 180, company: 'Estúdio Aurora', policyUrl: 'https://example.com/privacidade',
  contact: { name: 'Marina Alves', email: 'privacidade@estudioaurora.example.com' },
  necessary: { name: 'Necessários', purpose: 'Manter o portal funcionando e lembrar esta escolha.', term: '180 dias', recipients: 'Só a empresa' },
  categories: [
    { id: 'analise', name: 'Análise', purpose: 'Contar visitas para melhorar o portal.', term: '30 dias', recipients: 'Só a empresa, neste exemplo' },
    { id: 'anuncios', name: 'Publicidade', purpose: 'Mostrar anúncios.', term: '90 dias', recipients: 'Rede de anúncios' },
  ],
  texts: {
    title: 'Cookies nesta página', intro: 'Estúdio Aurora usa cookies necessários para a página funcionar. Os opcionais só são usados se você aceitar.', optional: 'Opcionais',
    policy: 'Política de privacidade', accept: 'Aceitar todos', reject: 'Rejeitar não necessários', choose: 'Escolher', choices: 'Suas escolhas de cookies', always: 'Sempre ligados',
    term: 'Prazo', recipients: 'Quem recebe os dados', save: 'Salvar escolhas', back: 'Voltar', controller: 'Responsável', contact: 'Contato', rightsTitle: 'Seus direitos',
    rights: ['Você pode mudar sua escolha quando quiser, nesta página. Depois de 180 dias, perguntamos de novo.', 'Você também pode consultar, corrigir ou pedir a eliminação dos seus dados pelo contato acima.'],
    code: 'Código da sua escolha',
  },
};

export interface Service {
  /** The address of the page of the customer. */
  page: string;
  /** The choices that arrived. */
  choices: { version: string; categories: string[]; code: string }[];
  /** The next choices are not kept. */
  failing: boolean;
  /** Somebody is inside, as in the session of the login. */
  inside: boolean;
}

const listen = (answer: RequestListener) =>
  new Promise<{ server: Server; port: number }>((resolve) => {
    const server = createServer(answer).listen(0, '127.0.0.1', () => resolve({ server, port: (server.address() as AddressInfo).port }));
  });
const bodyOf = async (request: IncomingMessage) => {
  let body = '';
  for await (const part of request) body += String(part);
  return body;
};
const token = (claims: object) => `h.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.s`;

/** The page of a customer in one origin, and in another a login and an API that answer like Credencial.ai. */
export const test = base.extend<{ service: Service }>({
  // eslint-disable-next-line no-empty-pattern -- Playwright reads the names of the fixtures here.
  service: async ({}, use) => {
    const service: Service = { page: '', choices: [], failing: false, inside: false };
    const codes = new Map<string, { challenge: string; nonce: string }>();
    let issuer = '';

    const credencial = await listen(async (request, response) => {
      const url = new URL(request.url!, issuer);
      const cors = { 'access-control-allow-origin': new URL(service.page).origin, 'access-control-allow-headers': 'content-type', 'content-type': 'application/json' };
      const json = (body: unknown, status = 200) => void response.writeHead(status, cors).end(JSON.stringify(body));
      if (request.method === 'OPTIONS') return json({});
      if (url.pathname === '/realm/.well-known/openid-configuration') return json({ issuer, authorization_endpoint: `${issuer}/auth`, token_endpoint: `${issuer}/token`, end_session_endpoint: `${issuer}/logout` });
      if (url.pathname === '/realm/auth') {
        const asked = url.searchParams;
        const back = new URL(asked.get('redirect_uri')!);
        if (asked.get('prompt') === 'none' && !service.inside) back.searchParams.set('error', 'login_required');
        else {
          service.inside = true;
          const code = randomUUID();
          codes.set(code, { challenge: asked.get('code_challenge')!, nonce: asked.get('nonce')! });
          back.searchParams.set('code', code);
        }
        back.searchParams.set('state', asked.get('state')!);
        back.searchParams.set('iss', issuer);
        return void response.writeHead(303, { location: back.href }).end();
      }
      if (url.pathname === '/realm/token') {
        const sent = new URLSearchParams(await bodyOf(request));
        const wanted = codes.get(sent.get('code') ?? '');
        codes.delete(sent.get('code') ?? '');
        if (!wanted || createHash('sha256').update(sent.get('code_verifier') ?? '').digest('base64url') !== wanted.challenge) return json({ error: 'invalid_grant' }, 400);
        return json({ access_token: token({ sub: 'person' }), refresh_token: 'refresh', expires_in: 300, id_token: token({ iss: issuer, aud: 'page', sub: 'person', name: 'Joana Conceição', nonce: wanted.nonce, exp: Date.now() / 1000 + 300 }) });
      }
      if (url.pathname === '/realm/logout') {
        service.inside = false;
        return void response.writeHead(303, { location: url.searchParams.get('post_logout_redirect_uri')! }).end();
      }
      if (url.pathname === '/v1/cookie-notices/aurora') return json(NOTICE);
      if (url.pathname === '/v1/cookie-notices/aurora/choices') {
        const choice = JSON.parse(await bodyOf(request)) as Service['choices'][number];
        if (service.failing) return json({}, 500);
        service.choices.push(choice);
        return json({}, 201);
      }
      return json({}, 404);
    });
    issuer = `http://127.0.0.1:${credencial.port}/realm`;

    const customer = await listen(async (request, response) => {
      const { pathname } = new URL(request.url!, service.page);
      const code = /^\/library\/((?:src|types)\/[a-z.]+)$/.exec(pathname)?.[1];
      if (code) return void response.writeHead(200, { 'content-type': 'text/javascript' }).end(await readFile(INSTALLED + code));
      const policy = { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': POLICY(new URL(issuer).origin) };
      const page = (body: string) =>
        void response.writeHead(200, policy).end(`<!doctype html><html lang="pt-BR"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Portal</title><link rel="icon" href="data:,">
          <style nonce="page">body { margin: 0; min-height: 3000px; background: linear-gradient(90deg, #527, #a63); }</style>
          <script type="importmap" nonce="page">{ "imports": { "@credencial-ai/browser": "/library/src/login.js", "@credencial-ai/browser/consent": "/library/src/consent.js" } }</script><h1>Portal</h1>${body}</html>`);
      const login = `import { createLogin } from '@credencial-ai/browser';
        window.login = createLogin({ issuer: '${issuer}', clientId: 'page', returnTo: location.origin + '/retorno', home: location.origin + '/entrar' });`;
      const consent = `import { createConsent } from '@credencial-ai/browser/consent';
        window.withdrawn = [];
        window.cookies = createConsent({ api: '${new URL(issuer).origin}', tenant: 'aurora', onWithdraw: (names) => void window.withdrawn.push(...names) });
        document.querySelector('#choices').onclick = () => window.cookies.choose();`;
      const optional = `<button id="choices">Escolhas de cookies</button><script type="text/plain" data-credencial="analise" nonce="page">window.counted = true;</script>`;
      if (pathname === '/entrar' || pathname === '/retorno') return page(`<p id="state"></p><script type="module" nonce="page">${login} document.querySelector('#state').textContent = await window.login.open().catch((error) => error.code);</script>`);
      if (pathname === '/sobre') return page(`${optional}<p id="state"></p><script type="module" nonce="page">${consent} document.querySelector('#choices').focus(); document.querySelector('#state').textContent = await window.cookies.open();</script>`);
      if (pathname === '/juntos') return page(`${optional}<p id="state"></p><script type="module" nonce="page">${login} ${consent} await window.login.open(); document.querySelector('#state').textContent = await window.cookies.open();</script>`);
      return void response.writeHead(404).end();
    });
    // The two are different origins, and both are allowed without https.
    service.page = `http://localhost:${customer.port}`;

    await use(service);
    for (const { server } of [credencial, customer]) {
      server.closeAllConnections();
      server.close();
    }
  },
});
export { expect } from '@playwright/test';
