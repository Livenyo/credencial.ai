# @credencial-ai/node

SDK do Credencial.ai para o servidor. Pergunta se uma pessoa ou um agente de IA pode agir, confere os tokens que a sua API recebe e faz o login no servidor.

```bash
npm install --save-exact @credencial-ai/node
```

Requer Node 22.12 ou mais novo. Use só no servidor: o pacote lida com o segredo da aplicação. Se o login acontece na página, use também [`@credencial-ai/browser`](https://www.npmjs.com/package/@credencial-ai/browser) nela.

```js
import { createCredencial } from '@credencial-ai/node';

// Um só para o servidor inteiro. Os valores estão na página "Aplicação" do painel.
export const credencial = createCredencial({
  issuer: process.env.ISSUER,
  clientId: process.env.CLIENT_ID,
  clientSecret: process.env.CLIENT_SECRET,
  api: process.env.CREDENCIAL_API_URL,
  audience: process.env.API_AUDIENCE, // só para verify
  returnTo: 'https://app.exemplo.com.br/retorno', // só para o login no servidor
  home: 'https://app.exemplo.com.br/',
});
```

## Pergunte antes de cada operação

```js
const answer = await credencial.decide({ subject, organizationId, action: 'cancelar-pedido' });
if (answer.decision !== 'allowed') return recusar(answer);
```

**Só `decision` igual a `allowed` autoriza.** `decide` devolve sempre um objeto e nunca dá erro, então `if (await credencial.decide(...))` deixaria passar tudo.

| `decision` | O que fazer |
| --- | --- |
| `allowed` | Execute |
| `pending` | Só para agentes. Uma pessoa ainda vai decidir. Pergunte de novo depois, com a mesma `operation` |
| `refused` | Não execute. `reason` diz por quê |
| `unavailable` | Não execute. Nada foi decidido. `message` pode ir para o log, e `retryAfter` diz quantos segundos esperar. Com `status` 400 ou 403, esperar não resolve: confira a pergunta ou a página "Aplicação" |

- `action` é obrigatória. Sem ela, nada é perguntado, e a resposta é `unavailable`.
- Não guarde a resposta: pergunte a cada operação, para que uma revogação valha na hora.
- Para um agente executar uma ação sensível, envie `operation: { id, description }`. Guarde o `id` e repita o mesmo enquanto a resposta for `pending`.
- Quando uma pessoa é permitida, `roles` traz todos os papéis dela na organização. Não decida por eles: pergunte a ação.
- `credencial.organizationsOf(subject)` lista as organizações da pessoa, só para mostrar opções.

## Mostre só o que a pessoa pode fazer

```js
const actions = await credencial.actionsOf({ subject, organizationId }); // ['cancelar-pedido', 'ver-pedidos']
```

Uma consulta traz todas as ações da pessoa na organização, para montar menus e botões. Peça a lista ao abrir a tela e envie à página só o que ela precisa mostrar.

- **A lista não autoriza nada.** Um papel pode mudar com a tela aberta, e esconder um botão não impede uma chamada direta ao seu servidor. Pergunte em `decide` antes de cada operação.
- **A lista vazia não diz o motivo.** Os papéis podem não permitir nenhuma ação, a pessoa pode não ter acesso, ou a organização pode estar suspensa. Para agentes, ela vem sempre vazia.
- **Se a consulta falhar,** ela dá erro. Abra a tela sem os botões que dependem dela.

## Confira quem chama a sua API

```js
const token = request.headers.authorization?.match(/^Bearer (\S+)$/i)?.[1];
const { subject } = await credencial.verify(token, { accept: ['agent'] });
```

`accept` diz quem a sua API espera: `person`, `agent` ou `application`. Os outros são recusados. O token só diz quem é: pergunte em `decide` antes de cada operação.

Se o login acontece no navegador, informe `loginClientId`, o "Cliente do login". Se você usa o "Campo da organização no token", informe `organizationClaim`, e a resposta traz `organizationId`.

## Login no servidor

```js
// Ao entrar: guarde `attempt` no servidor, ligado a este navegador por um cookie HttpOnly.
const { url, attempt } = await credencial.login.start();

// No retorno: apague a tentativa antes de usar. Cada uma vale uma vez.
const session = await credencial.login.finish(request.url, attempt); // subject, name e tokens
await guardar(session);

// Antes de usar a sessão. O token anterior não vale mais, então guarde o novo na hora.
if (Date.now() >= session.tokens.renewAt) {
  session.tokens = await credencial.login.renew(session.tokens);
  await guardar(session);
}

// Ao sair: apague a sua sessão e envie a pessoa para este endereço.
const end = await credencial.login.endUrl(session.tokens);
```

- **O pacote não guarda sessões.** Guarde os tokens no servidor, e dê ao navegador só um código aleatório em um cookie `HttpOnly`, `Secure` e `SameSite=Lax`. Crie um código novo a cada login.
- **Se `finish` der erro,** comece outro login. O mesmo endereço de retorno não serve de novo.
- **Para entrar direto em uma organização,** use `start({ organization })`. Exige `organizationClaim`.
- **Cada `refreshToken` vale um uso.** Pedidos simultâneos no mesmo processo viram uma renovação só. Com mais de um servidor, use uma trava por sessão.

## Erros

`verify`, `actionsOf`, `organizationsOf` e o login dão `CredencialError`, com um destes valores em `code`. A mensagem nunca traz token, segredo ou dado pessoal. Quando houve resposta, o erro pode trazer também `status`, `retryAfter` e `correlationId`, que o suporte pede.

| `code` | O que aconteceu | O que fazer |
| --- | --- | --- |
| `refused` | O token ou o retorno não é válido | Responda 401 ou comece outro login |
| `no-access` | A pessoa não tem acesso a nenhuma organização, ou à pedida | Diga com quem falar |
| `sign-in-required` | A sessão terminou | Apague a sua e comece outro login |
| `interrupted` | A resposta do login se perdeu | Comece outro login. Quem ainda está conectado não vê formulário |
| `credential-refused` | O login não aceita o segredo da aplicação | Confira a credencial. Não apague as sessões |
| `unavailable` | O Credencial.ai não respondeu, ou recusou o pedido: veja `status` | Responda 503 e deixe tentar de novo. Não apague as sessões |

Uma configuração errada dá `TypeError`.

## Versões e segurança

- **O que muda:** cada versão está no [histórico](https://github.com/Livenyo/credencial.ai/blob/main/packages/node/CHANGELOG.md). Até a 1.0, uma mudança que exige alterar o seu código aumenta o segundo número, e uma correção aumenta o terceiro.
- **Dependências:** só [`jose`](https://www.npmjs.com/package/jose), que confere as assinaturas e não traz outras.
- **Avisos de segurança:** saem em [Security Advisories](https://github.com/Livenyo/credencial.ai/security/advisories) e aparecem no `npm audit`.
- **Origem:** `npm audit signatures` confere que o pacote saiu deste repositório.
- **Encontrou uma falha?** Não abra uma issue. Siga a [política de segurança](https://github.com/Livenyo/credencial.ai/blob/main/SECURITY.md).

Os cuidados e o caminho completo estão no [guia de integração](https://credencial.ai/guia/). Licença [Apache-2.0](https://www.apache.org/licenses/LICENSE-2.0).
