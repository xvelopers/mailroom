import { randomBytes } from 'node:crypto';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { parseEnv } from 'node:util';
import { newPushKeys } from './push-keys.mjs';

// Cloudflare reads .dev.vars.example for production secret prompts. Keep
// development settings and optional integrations out of that file.
const contents = `APP_URL=http://localhost:8787
ALLOWED_EMAILS=admin@example.test
DEV_LOG_MAGIC_LINKS=1
APP_SECRET=${randomBytes(32).toString('base64url')}
BETTER_AUTH_SECRET=${randomBytes(32).toString('base64url')}
INBOX_PUSH_KEYS=${newPushKeys()}

# Optional integrations. Local development works without these.
AWS_ACCESS_KEY_ID=
AWS_SECRET_ACCESS_KEY=
CLOUDFLARE_CLIENT_ID=
CLOUDFLARE_CLIENT_SECRET=
CLOUDFLARE_CONNECTION_KEY=
CLOUDFLARE_API_TOKEN=
INBOX_ACCOUNT_ID=
GOOGLE_CLIENT_ID=
GOOGLE_CLIENT_SECRET=
ADMIN_API_KEY=
RESEND_API_KEY=
MAILROOM_INTEGRATIONS=
`;
try {
  writeFileSync(new URL('../.dev.vars', import.meta.url), contents, { flag: 'wx', mode: 0o600 });
  console.log('Created .dev.vars with fresh local secrets. Sign in as admin@example.test.');
} catch (error) {
  if (error.code !== 'EEXIST') throw error;
  const file = new URL('../.dev.vars', import.meta.url);
  const settings = parseEnv(readFileSync(file, 'utf8'));
  if (!Object.hasOwn(settings, 'INBOX_PUSH_KEYS')) {
    appendFileSync(file, '\nINBOX_PUSH_KEYS=' + newPushKeys() + '\n');
    console.log('Added local Web Push keys.');
  }
  console.log('Keeping the existing .dev.vars. Check APP_SECRET and ALLOWED_EMAILS before starting.');
}
