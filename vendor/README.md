# Vendored Agent Vault

`ken-jo-agent-vault-*.tgz` is the npm package `@ken-jo/agent-vault`, built and tested in the Agent Vault repository. `npm run build` bundles it into `dist`, so users of Agent Connector install nothing extra. Change Vault in its own repository, not here.

To update, download the `vault-package` artifact of a passing CI run on that repository's main branch, replace the archive and the `file:` path in `package.json`, then run `npm install`. The lockfile records the archive's integrity hash.

Once the package is on npm, replace the `file:` path with its version and delete this folder.
