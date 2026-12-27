import { randomBytes } from 'node:crypto';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { parseEnv } from 'node:util';
import { newPushKeys } from './push-keys.mjs';

const template = readFileSync(new URL('../.dev.vars.example', import.meta.url), 'utf8');
const contents = template.replace(/^(APP_SECRET|BETTER_AUTH_SECRET)=$/gm,
  (_, name) => name + '=' + randomBytes(32).toString('base64url'))
  .replace(/^INBOX_PUSH_KEYS=$/gm, () => 'INBOX_PUSH_KEYS=' + newPushKeys());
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
