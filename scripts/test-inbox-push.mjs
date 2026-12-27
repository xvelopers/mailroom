import assert from 'node:assert/strict';
import { createDecipheriv, createECDH, createHash, hkdfSync, randomBytes } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { getPlatformProxy } from 'wrangler';

// Generate a fresh test application and browser. The provider below never leaves this process.
const vapid = createECDH('prime256v1');
const publicKey = vapid.generateKeys().toString('base64url');
const privateKey = Buffer.from(vapid.getPrivateKey('hex').padStart(64, '0'), 'hex').toString('base64url');
const browser = createECDH('prime256v1');
const auth = randomBytes(16);
const endpoint = 'https://web.push.apple.com/test-device';
const subscription = {
  endpoint, expirationTime: null,
  keys: { auth: auth.toString('base64url'), p256dh: browser.generateKeys().toString('base64url') },
};

// Receive one RFC 8291 record with the test browser's private key. Check the actual
// payload so even encrypted sender, subject or body data would fail the privacy test.
function browserPayload(body) {
  const salt = body.subarray(0, 16);
  const offset = 21 + body[20];
  const serverKey = body.subarray(21, offset);
  const info = Buffer.concat([Buffer.from('WebPush: info\0'), browser.getPublicKey(), serverKey]);
  const secret = hkdfSync('sha256', browser.computeSecret(serverKey), auth, info, 32);
  const derive = (name, size) => hkdfSync('sha256', secret, salt, 'Content-Encoding: ' + name + '\0', size);
  const receiver = createDecipheriv('aes-128-gcm', derive('aes128gcm', 16), derive('nonce', 12));
  receiver.setAuthTag(body.subarray(-16));
  const data = Buffer.concat([receiver.update(body.subarray(offset, -16)), receiver.final()]);
  const delimiter = data.lastIndexOf(2);
  assert.ok(delimiter > 0 && data.subarray(delimiter + 1).every((byte) => byte === 0));
  return JSON.parse(data.subarray(0, delimiter).toString());
}

const platform = await getPlatformProxy({ persist: false, remoteBindings: false });
const temp = await mkdtemp(path.join(tmpdir(), 'mailroom-push-test-'));
const originalFetch = globalThis.fetch;
try {
  const { DB, INBOX } = platform.env;
  const origin = 'https://mailroom.example';
  const env = {
    DB, INBOX, APP_URL: origin, APP_SECRET: 'test-secret', ALLOWED_EMAILS: 'admin@example.test',
    INBOX_PUSH_KEYS: publicKey + '.' + privateKey,
  };
  const hash = (value) => createHash('sha256').update(value).digest('hex');
  const sql = (query, ...values) => DB.prepare(query).bind(...values);
  for (const migration of (await readdir('migrations')).sort()) {
    const source = await readFile(path.join('migrations', migration), 'utf8');
    const statements = source.replace(/--.*$/gm, '').split(';').map((s) => s.trim()).filter(Boolean);
    await DB.batch(statements.map((s) => DB.prepare(s)));
  }
  for (const id of ['one', 'two']) {
    await DB.batch([
      sql('INSERT INTO products(id,slug,domain,name,from_name,created_at,updated_at) VALUES (?,?,?,?,?,1,1)', id, id, id + '.example', id, id),
      sql('INSERT INTO inbox_domains(product_id,enabled_at) VALUES (?,1)', id),
      sql("INSERT INTO mailboxes(product_id,local_part,created_at) VALUES (?,'help',1)", id),
    ]);
  }
  for (const session of ['admin', 'one', 'two']) {
    await sql('INSERT INTO sessions(id_hash,email,expires_at,created_at,product_id) VALUES (?,?,?,?,?)',
      hash(session), session + '@example.test', Date.now() + 600_000, Date.now(), session === 'admin' ? null : session).run();
  }
  const outfile = path.join(temp, 'mailroom.mjs');
  await build({
    entryPoints: ['src/index.ts'], outfile, bundle: true, platform: 'node', format: 'esm',
    banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
  });
  const { default: worker } = await import(pathToFileURL(outfile));
  const pushes = [];
  let providerStatus = 201;
  globalThis.fetch = async (target, options) => {
    pushes.push(new Request(target, options));
    return new Response(null, { status: providerStatus });
  };
  const enable = { action: 'enable', subscription };
  const disable = { action: 'disable', endpoint };
  const status = { action: 'status', endpoint };
  const request = (body, { project = 'one', session = 'one', site = origin, type = 'application/json', bindings = env } = {}) =>
    worker.fetch(new Request(origin + '/p/' + project + '/inbox/push', {
      method: 'POST', body: JSON.stringify(body),
      headers: { 'content-type': type, ...(site && { origin: site }), ...(session && { cookie: 'mr_session=' + session }) },
    }), bindings);
  async function check(body, expected, options) {
    const response = await request(body, options);
    assert.equal(response.status, 200, 'Unexpected status for ' + body.action);
    assert.deepEqual(await response.json(), { enabled: expected });
  }
  async function receive(project, id, extra = []) {
    const from = 'private-sender@example.test';
    const to = 'help@' + project + '.example';
    const messageId = '<' + id + '@example.test>';
    const raw = ['From: ' + from, 'To: ' + to, 'Subject: Private subject', 'Message-ID: ' + messageId,
      ...extra, '', 'Private message body'].join('\r\n');
    const tasks = [];
    await worker.email({ from, to, raw: new Response(raw).body, setReject: assert.fail }, env,
      { waitUntil: (promise) => tasks.push(promise) });
    await Promise.all(tasks);
    return sql('SELECT id,status,r2_key FROM inbound_messages WHERE product_id=? AND message_id=?', project, messageId).first();
  }

  assert.equal((await request(enable, { session: null })).status, 302);
  assert.equal((await request(enable, { session: 'two' })).status, 403);
  assert.equal((await request(enable, { site: null })).status, 403);
  assert.equal((await request(enable, { site: 'https://other.example' })).status, 403);
  assert.equal((await request(enable, { type: 'text/plain' })).status, 415);
  assert.equal((await request(enable, { bindings: { ...env, INBOX_PUSH_KEYS: undefined } })).status, 503);
  for (const unsafe of ['http://web.push.apple.com/test', 'https://web.push.apple.com.example/test', 'https://other.example/test']) {
    assert.equal((await request({ action: 'enable', subscription: { ...subscription, endpoint: unsafe } })).status, 400);
  }
  assert.equal((await request({ action: 'enable', subscription: { endpoint, keys: {} } })).status, 400);
  await check(status, false);
  await check(enable, true);
  await check(enable, true);
  await check(status, false, { session: 'admin' });
  await check(disable, false, { session: 'admin' });
  await check(status, true);
  const stored = await DB.prepare('SELECT * FROM inbox_push').all();
  assert.equal(stored.results.length, 1);
  assert.equal(stored.results[0].endpoint_hash, hash(endpoint));
  for (const value of [endpoint, subscription.keys.auth, subscription.keys.p256dh, privateKey]) {
    assert.ok(!JSON.stringify(stored.results).includes(value));
  }
  await receive('two', 'unrelated');
  assert.equal(pushes.length, 0);

  const first = await receive('one', 'first');
  assert.ok(await INBOX.head(first.r2_key));
  assert.equal(pushes.length, 1);
  const push = pushes[0];
  assert.equal(push.url, endpoint);
  assert.equal(push.method, 'POST');
  assert.equal(push.redirect, 'error');
  assert.equal(push.headers.get('content-encoding'), 'aes128gcm');
  assert.equal(push.headers.get('ttl'), '300');
  assert.ok(push.headers.get('authorization')?.endsWith('k=' + publicKey));
  const body = Buffer.from(await push.arrayBuffer());
  assert.ok(!body.includes(first.id));
  assert.deepEqual(browserPayload(body), { path: '/p/one/inbox/' + first.id });
  assert.equal((await receive('one', 'first')).id, first.id);
  assert.equal((await receive('one', 'spam', ['Authentication-Results: mx.cloudflare.net; dmarc=fail'])).status, 'spam');
  await receive('one', 'forwarded', ['X-Mailroom-Forwarded: yes']);
  assert.equal(pushes.length, 1);

  const other = { project: 'two', session: 'two' };
  await check(enable, true, other);
  await check(disable, false);
  await check(status, false);
  await receive('one', 'detached');
  assert.equal(pushes.length, 1);
  await check(status, true, other);
  await check(enable, true);
  providerStatus = 410;
  const stale = await receive('one', 'gone');
  assert.ok(await INBOX.head(stale.r2_key));
  assert.equal(pushes.length, 2);
  await check(status, false);
  await check(status, true, other);

  providerStatus = 201;
  await check(enable, true, { session: 'admin' });
  env.ALLOWED_EMAILS = '';
  await receive('one', 'admin-removed');
  await sql('DELETE FROM sessions WHERE id_hash=?', hash('two')).run();
  await receive('two', 'signed-out');
  assert.equal(pushes.length, 2);
  assert.equal(await DB.prepare("SELECT COUNT(*) AS n FROM inbox_push WHERE product_id='two'").first('n'), 0);

  await check(enable, true);
  await sql("UPDATE inbox_push SET expires_at = 1 WHERE product_id='one'").run();
  await check(status, false);
  await receive('one', 'expired');
  assert.equal(pushes.length, 2);
  await check(enable, true);
  await sql("DELETE FROM inbox_domains WHERE product_id='one'").run();
  await check(status, false);
  assert.equal((await request(enable)).status, 409);
  assert.equal(await DB.prepare('SELECT COUNT(*) AS n FROM inbox_push').first('n'), 0);
  console.log('Passed local Web Push delivery, privacy, session and project isolation, filtering, and stale device cleanup.');
} finally {
  globalThis.fetch = originalFetch;
  await platform.dispose();
  await rm(temp, { recursive: true, force: true });
}
