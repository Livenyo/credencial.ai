# @credencial-ai/browser

Login e aviso de cookies do Credencial.ai para aplicações que rodam no navegador. Sem dependências.

```bash
npm install --save-exact @credencial-ai/browser
```

## Login

```js
import { createLogin } from '@credencial-ai/browser';

const login = createLogin({
  issuer: '<emissor da página "Aplicação">',
  clientId: '<cliente do login>',
  returnTo: 'https://app.exemplo.com.br/retorno',
  home: 'https://app.exemplo.com.br/',
});

const state = await login.open();
if (state === 'out') mostrarBotaoEntrar(() => login.start());
if (state === 'in') await fetch('/api', { headers: { authorization: `Bearer ${await login.token()}` } });
```

Chame `open` uma vez, antes do roteador da página. Se ele responder `leaving`, a página está saindo: não mostre nada. Se der o erro `unavailable`, o login não respondeu: chame `open` de novo mais tarde.

## Aviso de cookies

```js
import { createConsent } from '@credencial-ai/browser/consent';

const cookies = createConsent({ api: '<endereço da API>', tenant: '<empresa>', onWithdraw: apagarCookiesDe });
await cookies.open();
```

Scripts com `type="text/plain" data-credencial="<categoria>"` só rodam depois do aceite. `cookies.choose()` reabre as escolhas.

## Navegadores

Chrome e Edge 120, Firefox 115 e Safari 17, ou mais novos. Vale para o login e para o aviso de cookies. O tema escuro do aviso exige Chrome e Edge 123, Firefox 120 ou Safari 17.5. Nos anteriores, ele aparece no tema claro.

## Versões e segurança

- **O que muda:** cada versão está no [histórico](https://github.com/Livenyo/credencial.ai/blob/main/packages/browser/CHANGELOG.md). Até a 1.0, uma mudança que exige alterar o seu código aumenta o segundo número (de 0.4 para 0.5), e uma correção aumenta o terceiro.
- **Avisos de segurança:** saem em [Security Advisories](https://github.com/Livenyo/credencial.ai/security/advisories) e aparecem no `npm audit`.
- **Origem:** `npm audit signatures` confere que o pacote saiu deste repositório.
- **Encontrou uma falha?** Não abra uma issue. Siga a [política de segurança](https://github.com/Livenyo/credencial.ai/blob/main/SECURITY.md).

O uso completo, os erros e os cuidados estão no [guia de integração](https://credencial.ai/guia/). Licença [Apache-2.0](https://www.apache.org/licenses/LICENSE-2.0).
