# Security

## Reporting a vulnerability

Use **Security → Report a vulnerability** on the repository when available. Otherwise, contact a maintainer privately through their profile. If neither channel is available, open a public issue requesting a private contact channel without including details of the vulnerability.

Include the affected commit, expected and actual behavior, and steps that work against a disposable local installation. Remove customer data, mailbox contents, logs containing tokens, and real credentials. Security fixes target the latest version on `main`.

## Operating an installation

- Allow only trusted administrators in `ALLOWED_EMAILS`. Anyone with an admin API key can manage every project. Use one product key per integration. Treat setup links as privileged access to the named project.
- Keep production credentials in [Worker secrets](https://developers.cloudflare.com/workers/configuration/secrets/). Keep a protected backup of `APP_SECRET` and `CLOUDFLARE_CONNECTION_KEY`. Replacing them can make previously encrypted project secrets and OAuth tokens unreadable. Changing `APP_SECRET` also affects existing unsubscribe links and the SES webhook address.
- Keep both R2 buckets private. The Worker exposes uploaded sender logos at public URLs. Raw messages, attachments, database exports and application logs can contain personal data.
- Keep development credentials separate. Local login links grant access. Never share them, expose the dev server to the internet or enable development logging on a public installation.
- If a credential is exposed, revoke or rotate the affected credential with its issuer. Review access logs and dependent integrations. Plan data recovery before replacing encryption keys. Deleting a file from Git leaves earlier versions in history.
