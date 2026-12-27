# Contributing to Mailroom

Start with the [local setup](README.md#run-locally). Node.js 24 and npm are enough for the local dashboard, database and tests. The Worker uses Hono, the client uses React and Vite, and D1 schema changes live in `migrations/`.

## Before opening a pull request

1. Create a branch from the latest `main`. Describe the problem and how someone can reproduce it with synthetic data.
2. Keep changes focused. Add a test for changed behavior. Put new schema changes in a numbered SQL migration. Keep customer-specific provisioning out of migrations.
3. Run `npm run check`. It checks both TypeScript projects, builds the dashboard, validates the deployment config and tests project isolation, storage, OAuth, DNS and inbox routing using disposable data.
4. For database changes, also run `npm run db:migrate:local` against a fresh checkout. For UI changes, include a screenshot using sample projects.
5. Check `git diff --cached` before committing. Use reserved example domains. Remove addresses, received mail, credentials, account IDs and signed links from logs and fixtures.

The CI workflow runs local checks without access to deployment credentials. Use the existing simulated Cloudflare API in `scripts/test-project-cloudflare.mjs` for integration tests. Changes to required settings should update the example files and [deployment guide](docs/deployment.md) together.

For sensitive findings, follow the [security policy](SECURITY.md).
