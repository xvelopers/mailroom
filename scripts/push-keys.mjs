import { createECDH } from 'node:crypto';

// Keep the VAPID pair together so the browser and the Worker always use the same key.
export function newPushKeys() {
  const pair = createECDH('prime256v1');
  const publicKey = pair.generateKeys('base64url');
  const d = pair.getPrivateKey();
  const privateKey = Buffer.alloc(32);
  d.copy(privateKey, 32 - d.length);
  return publicKey + '.' + privateKey.toString('base64url');
}
