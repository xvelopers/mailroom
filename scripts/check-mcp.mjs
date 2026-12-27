import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';
import { mcpManifest } from '../src/lib/mcpManifest.ts';

// Never send the project key to an arbitrary redirect target or a registry.
const origin = new URL(process.env.MAILROOM_URL || parseEnv(readFileSync('.env.deploy', 'utf8')).APP_URL);
if (origin.protocol !== 'https:' && !['localhost', '127.0.0.1'].includes(origin.hostname)) throw new Error('Use HTTPS.');
const endpoint = origin.origin + '/mcp';
const metadata = await fetch(endpoint + '/server.json', { redirect: 'error' });
assert.equal(metadata.status, 200);
assert.deepEqual(await metadata.json(), mcpManifest(origin.origin));
const call = (method, params, key) => fetch(endpoint, {
  redirect: 'error', method: 'POST',
  headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...(key && { Authorization: 'Bearer ' + key }) },
  body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
});
assert.equal((await call('initialize', {})).status, 401);
const key = process.env.MAILROOM_API_KEY;
if (!key) {
  console.log('Public metadata and authentication challenge verified. Set MAILROOM_API_KEY to check available tools.');
} else {
  const init = await call('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'mailroom-check', version: '1' } }, key);
  assert.equal(init.status, 200, 'Use a key created by the target Mailroom installation.');
  const info = (await init.json()).result.serverInfo;
  assert.equal(info.version, mcpManifest(origin.origin).version);
  const tools = (await (await call('tools/list', {}, key)).json()).result.tools;
  for (const name of ['get_status', 'get_contact_timeline', 'send_event', 'send_auth_email']) assert.ok(tools.some((t) => t.name === name));
  console.log('Verified', endpoint, info.version, tools.length, 'tools. No messages sent.');
}
