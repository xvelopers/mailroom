import { writeFileSync } from 'node:fs';
import { newPushKeys } from './push-keys.mjs';

// Generate once per installation. Do not rotate on subsequent deployments.
const file = new URL('../secrets.push.json', import.meta.url);
try {
  writeFileSync(file, JSON.stringify({ INBOX_PUSH_KEYS: newPushKeys() }) + '\n', { flag: 'wx', mode: 0o600 });
  console.log('Created secrets.push.json. Back it up privately and deploy this secret once.');
} catch (error) {
  if (error.code !== 'EEXIST') throw error;
  console.log('Kept the existing secrets.push.json. Use the same keys for future deployments.');
}
