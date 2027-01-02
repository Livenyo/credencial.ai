# Changelog of @credencial-ai/node

Until 1.0, a change that asks you to edit your code raises the second number. A fix raises the third.
Security fixes are also announced in the [advisories](https://github.com/Livenyo/credencial.ai/security/advisories).

## 0.2.0

- `actionsOf` lists everything that a person may do in an organization, to choose which menus and buttons to show. Each operation is still asked about with `decide`.
- **Edit your code:** `decide` gives `roles`, a list, in place of `role`, because a person may have several roles in the same organization.

Both need the version of Credencial.ai that answers in `/v1/decisions/actions`. Before it, `actionsOf` fails with `status` 404, and `decide` decides as always, without `roles`.

## 0.1.0

First version.

- `decide` and `organizationsOf` ask Credencial.ai what a person or an agent may do. Only `allowed` lets an operation go on.
- `verify` checks the access tokens that your API receives and says if they are of a person, an agent or the application.
- `login` does the login in the server, with OpenID Connect and PKCE.
