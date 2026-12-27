import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { getPlatformProxy } from 'wrangler';
import { mcpManifest } from '../src/lib/mcpManifest.ts';

const platform = await getPlatformProxy({ persist: false, remoteBindings: false });
const dir = await mkdtemp(path.join(tmpdir(), 'mailroom-mcp-'));
try {
  const { DB } = platform.env;
  for (const migration of (await readdir('migrations')).sort()) {
    const sql = await readFile('migrations/' + migration, 'utf8');
    const statements = sql.replace(/--.*$/gm, '').split(';').map((s) => s.trim()).filter(Boolean);
    await DB.batch(statements.map((s) => DB.prepare(s)));
  }
  const outfile = path.join(dir, 'worker.mjs');
  await build({
    entryPoints: ['src/index.ts'], outfile, bundle: true, platform: 'node', format: 'esm',
    banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
  });
  const { default: worker } = await import(pathToFileURL(outfile));
  const url = 'https://mail.example.test';
  const env = { DB, APP_URL: url, APP_SECRET: 'test-secret', ADMIN_API_KEY: 'test-admin' };
  await DB.prepare("INSERT INTO products(id,slug,name,domain,from_name,created_at,updated_at) VALUES ('p','example','Demo','demo.example','Demo',1,1)").run();
  await DB.prepare("INSERT INTO api_keys(id,product_id,name,prefix,key_hash,created_at) VALUES ('k','p','Demo','test',?,1)")
    .bind(createHash('sha256').update('test-project').digest('hex')).run();
  const get = (path) => worker.fetch(new Request(url + path), env);
  assert.deepEqual(await (await get('/mcp/server.json')).json(), mcpManifest(url));
  const proof = '/.well-known/mcp-registry-auth';
  assert.equal((await get(proof)).status, 404);
  env.MCP_REGISTRY_PUBLIC_KEY = Buffer.alloc(32, 7).toString('base64');
  assert.equal((await (await get(proof)).text()).trim(), 'v=MCPv1; k=ed25519; p=' + env.MCP_REGISTRY_PUBLIC_KEY);
  const post = async (method, params = {}, headers = {}, id = 1) => {
    const tasks = [];
    const response = await worker.fetch(new Request(url + '/mcp', {
      method: 'POST', headers: { authorization: 'Bearer test-project', 'content-type': 'application/json', ...headers },
      body: JSON.stringify({ jsonrpc: '2.0', id: id || undefined, method, params }),
    }), env, { waitUntil: (task) => tasks.push(task) });
    await Promise.all(tasks);
    return { status: response.status, ...(response.status !== 202 && await response.json()) };
  };
  const call = (name, args) => post('tools/call', { name, arguments: args }).then((r) => r.result);
  assert.equal((await post('initialize', {}, { authorization: 'Bearer invalid' })).status, 401);
  assert.equal((await post('tools/list', {}, { origin: 'https://other.example.test' })).status, 403);
  assert.equal((await post('notifications/initialized', {}, {}, null)).status, 202);
  const init = await post('initialize', { protocolVersion: '2025-06-18' });
  assert.equal(init.result.protocolVersion, '2025-06-18');
  assert.equal(init.result.serverInfo.version, mcpManifest(url).version);
  const version = '2026-07-28';
  const _meta = { 'io.modelcontextprotocol/protocolVersion': version, 'io.modelcontextprotocol/clientCapabilities': {} };
  const headers = { 'MCP-Protocol-Version': version, 'Mcp-Method': 'server/discover' };
  const discover = await post('server/discover', { _meta }, headers);
  assert.ok(discover.result.supportedVersions.includes(version));
  assert.equal((await post('tools/list', { _meta }, headers)).error.code, -32020);
  const tools = (await post('tools/list', { _meta }, { ...headers, 'Mcp-Method': 'tools/list' })).result.tools;
  assert.equal(tools.some((t) => t.name === 'list_products'), false);
  assert.ok(tools.find((t) => t.name === 'get_contact_timeline').annotations.readOnlyHint);
  assert.ok((await post('tools/list', {}, { authorization: 'Bearer test-admin' })).result.tools.some((t) => t.name === 'list_products'));
  assert.equal((await call('get_status', { product: 'other' })).isError, true);
  const status = await call('get_status', {});
  assert.equal(JSON.parse(status.content[0].text).product.slug, 'example');
  assert.equal(JSON.parse(status.content[0].text).ready, false);
  assert.equal((await call('list_products', {})).isError, true);
  assert.equal((await call('get_template', { key: '..' })).isError, true);
  const event = { event: 'user.registered', user: { id: 'alice', email: 'alice@example.test' }, idempotency_key: 'signup-1' };
  assert.equal((await call('declare_event', { name: event.event, description: 'First signup' })).isError, false);
  const sent = await call('send_event', event);
  assert.equal(sent.isError, false);
  assert.deepEqual(await call('send_event', event), sent);
  assert.equal((await call('send_event', { ...event, properties: { changed: true } })).isError, true);
  assert.equal((await call('get_contact_timeline', { id: 'alice' })).isError, false);
  await DB.prepare('UPDATE api_keys SET revoked_at=1').run();
  assert.equal((await post('tools/list')).status, 401);
  console.log('Passed MCP access, discovery, tool permissions, idempotency and contact timeline checks.');
} finally {
  await platform.dispose();
  await rm(dir, { recursive: true, force: true });
}
