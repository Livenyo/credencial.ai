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

`test:package` packs each package, installs it in an empty project and uses it as a customer does. `npm run test:package -- browser` tests only one, and `npm run test:package -- browser 0.4.0` does it with a version from npm.

## Rules

- Write the failing test first.
- Code that runs in the page of the customer has no dependencies and no build: the file that was reviewed is the file that runs.
- Code that runs in the server of the customer has no build either. Its only dependency is `jose`, which checks signatures.
- Tokens and personal data stay in memory, and never reach a log or an error message.
- When in doubt, nothing optional runs and nobody enters.
- Use only made-up data.
- A change in what the library offers changes the version and the `CHANGELOG.md` of the package.

## Publish a version

Only maintainers.

1. Merge a pull request with the new version in `package.json` and in `CHANGELOG.md`.
2. Tag that commit in `main` as `<package>-v<version>`, such as `browser-v0.4.0`, and push the tag.
3. Approve the run of the `Publish` workflow. It tests the package and leaves it waiting on npm. It cannot release it.
4. On npm, open **Staged Packages**, check the version and approve it with your second factor.
5. Run the `Published` workflow with the package and the version. It installs what is on npm and tests it.

### The first version of a package

npm only accepts the workflow after the package exists, and a package that only has a version waiting goes away when that version is rejected, with its settings. So do all of this on the day of the first version, in this order.

1. In the npm organization, require the second factor and have at least two owners.
2. In this repository, the environment `npm` asks for the approval of a maintainer and only accepts the tags `browser-v*` and `node-v*`. A new package needs its own there, in the rule that protects the tags and in `publish.yml`. `main` and those tags are protected, and private vulnerability reporting is on.
3. In an empty folder outside this repository, write a `package.json` with the name of the package, the version `0.0.1-setup`, the license and the same `repository`. Run `npm stage publish --tag setup --access public` there. After some minutes, `npm view <package>` shows only an empty `0.0.0-stage`.
4. Authorize the workflow, which can only leave versions waiting: `npm trust github <package> --file publish.yml --repo Livenyo/credencial.ai --env npm --allow-stage-publish`. It expires if nothing is published in 2 days.
5. In the settings of the package on npm, choose **Require two-factor authentication and disallow tokens**.
6. Publish the first version, as in the section above, and approve only that one.
7. Only now, reject the `0.0.1-setup` that is still waiting: `npm stage list <package>` shows its id, for `npm stage reject <id>`. Check that the first version is still there.
8. Run `npm logout`.
