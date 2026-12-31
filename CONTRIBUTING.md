# Contributing

Code, issues and pull requests are in English. The guides for customers are also in Portuguese. By contributing, you agree that your work is under the [Apache-2.0](LICENSE) license.

## Run it

Node 24.

```bash
npm ci
npm run verify
npx playwright install chromium firefox webkit
npm run test:package
```

`test:package` packs the library, installs it in an empty project and uses it in the three browsers. `npm run test:package:published -- 0.4.0` does the same with a version from npm.

## Rules

- Write the failing test first.
- Code that runs in the page of the customer has no dependencies and no build: the file that was reviewed is the file that runs.
- Tokens and personal data stay in memory, and never reach a log or an error message.
- When in doubt, nothing optional runs and nobody enters.
- Use only made-up data.
- A change in what the library offers changes the version and the `CHANGELOG.md` of the package.

## Publish a version

Only maintainers.

1. Merge a pull request with the new version in `package.json` and in `CHANGELOG.md`.
2. Tag that commit in `main` as `browser-v<version>` and push the tag.
3. Approve the run of the `Publish` workflow. It tests the package and leaves it waiting on npm. It cannot release it.
4. On npm, open **Staged Packages**, check the version and approve it with your second factor.
5. Run the `Published` workflow with the version. It installs what is on npm and tests it.

### Once, before the first version

npm only accepts the workflow after the package exists.

1. In the npm organization, require the second factor and have at least two owners.
2. In `packages/browser`, with the version changed only in your copy to `0.0.1-setup`, run `npm stage publish --tag setup`. npm creates an empty `0.0.0-stage`, and the content is not public.
3. In the settings of the package, add the trusted publisher: this repository, `publish.yml`, environment `npm`, and only `npm stage publish` allowed. Choose **Require two-factor authentication and disallow tokens**.
4. Reject the `0.0.1-setup` that is waiting, and undo the change in your copy.
5. In the settings of this repository, create the environment `npm` with required reviewers, limited to the tags `browser-v*`. Protect `main` and those tags, and turn on private vulnerability reporting.
