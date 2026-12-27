import { createPrivateKey, createPublicKey, generateKeyPairSync } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { parseEnv } from 'node:util';
import { deployConfig } from './deploy-config.mjs';
import { mcpManifest } from '../src/lib/mcpManifest.ts';

const settings = parseEnv(readFileSync('.env.deploy', 'utf8'));
const config = deployConfig({ ...settings, ...process.env });
const dir = '.mcp-registry';
const keyPath = dir + '/signing.key';
const manifest = mcpManifest(config.vars.APP_URL);
mkdirSync(dir, { recursive: true, mode: 0o700 });
if (!existsSync(keyPath)) {
  if (config.vars.MCP_REGISTRY_PUBLIC_KEY) throw new Error('Restore the original signing.key before publishing.');
  const { privateKey } = generateKeyPairSync('ed25519');
  const seed = Buffer.from(privateKey.export({ format: 'jwk' }).d, 'base64url');
  writeFileSync(keyPath, seed.toString('hex'), { mode: 0o600, flag: 'wx' });
}
const seed = readFileSync(keyPath, 'utf8').trim();
if (!/^[a-f0-9]{64}$/i.test(seed)) throw new Error('Expected a 32-byte Ed25519 seed in signing.key.');
// The publisher accepts a hex seed. Node imports that same seed as PKCS#8 (RFC 8410).
const signingKey = createPrivateKey({ key: Buffer.from('302e020100300506032b657004220420' + seed, 'hex'), type: 'pkcs8', format: 'der' });
const jwk = createPublicKey(signingKey).export({ format: 'jwk' });
const proof = Buffer.from(jwk.x, 'base64url').toString('base64');
if (config.vars.MCP_REGISTRY_PUBLIC_KEY && config.vars.MCP_REGISTRY_PUBLIC_KEY !== proof) {
  throw new Error('Deployment proof does not match the signing key. Refusing to replace it.');
}
if (!settings.MCP_REGISTRY_PUBLIC_KEY) appendFileSync('.env.deploy', '\nMCP_REGISTRY_PUBLIC_KEY=' + proof + '\n');
writeFileSync(dir + '/server.json', JSON.stringify(manifest, null, 2) + '\n');
console.log('Prepared', manifest.name, manifest.version, 'for', manifest.remotes[0].url);
console.log('Back up .mcp-registry/signing.key privately. Only the public key goes to the Worker.');
