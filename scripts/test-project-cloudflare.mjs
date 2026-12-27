import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const temp = await mkdtemp(path.join(tmpdir(), 'mailroom-cloudflare-test-'));
const db = new DatabaseSync(':memory:');
const originalFetch = globalThis.fetch;
const hash = (value) => createHash('sha256').update(value).digest('hex');
const stamp = Date.now();
const appUrl = 'https://mailroom.example';
const alpha = { id: 'alpha', slug: 'alpha-app', domain: 'alpha.example' };
const beta = { id: 'beta', slug: 'beta-app', domain: 'beta.example' };
const alphaAccount = { id: 'a'.repeat(32), name: 'Alpha Cloudflare' };
const betaAccount = { id: 'b'.repeat(32), name: 'Beta Cloudflare' };
const alphaZone = { id: 'c'.repeat(32), name: alpha.domain, account: alphaAccount };
const betaZone = { id: 'd'.repeat(32), name: beta.domain, account: betaAccount };
const ruleId = 'e'.repeat(32);
const mxId = 'f'.repeat(32);
const relaySecret = Buffer.alloc(32, 7).toString('base64url');
const writes = [];
const calls = [];
const receivedFiles = new Map();
let hasAlphaAccess = true;
let enabled = true;
let rule = {
  id: ruleId, name: 'Support mail', enabled: true,
  matchers: [{ type: 'literal', field: 'to', value: 'hello@alpha.example' }],
  actions: [{ type: 'forward', value: ['recipient@example.test'] }],
};
let catchAll = { enabled: false, actions: [{ type: 'drop' }] };
let mx = [{ id: mxId, name: alpha.domain, content: 'mail.example.test', ttl: 300, priority: 10 }];
const ok = (result) => Response.json({ success: true, result });

try {
  for (const migration of (await readdir('migrations')).sort()) db.exec(await readFile(path.join('migrations', migration), 'utf8'));
  for (const p of [alpha, beta]) {
    db.prepare('INSERT INTO products (id, slug, name, domain, from_name, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(p.id, p.slug, p.slug, p.domain, p.slug, stamp, stamp);
    db.prepare('INSERT INTO sessions (id_hash, email, expires_at, created_at, product_id) VALUES (?, ?, ?, ?, ?)')
      .run(hash(p.id + '-session'), p.slug + '@example.test', stamp + 600_000, stamp, p.id);
  }
  db.prepare('INSERT INTO project_inbox_relays VALUES (?, ?, ?, ?, ?, ?)')
    .run(alpha.id, alphaAccount.id, alphaZone.id, 'mailroom-inbox-alpha-app', hash(relaySecret), stamp);
  const env = {
    APP_URL: appUrl,
    APP_SECRET: 'test-mailroom-app-secret',
    CLOUDFLARE_API_TOKEN: 'unused-legacy-token',
    CLOUDFLARE_CLIENT_ID: 'test-client-id',
    CLOUDFLARE_CONNECTION_KEY: Buffer.alloc(32, 5).toString('base64'),
    INBOX_ACCOUNT_ID: betaAccount.id,
    INBOX_WORKER: 'mailroom',
    INBOX: { put: async (key, data) => receivedFiles.set(key, data) },
    DB: {
      prepare(sql) {
        const q = db.prepare(sql);
        const bind = (...args) => ({
          first: async (column) => {
            const row = q.get(...args);
            return (column ? row?.[column] : row) ?? null;
          },
          all: async () => ({ results: q.all(...args) }),
          run: async () => ({ meta: q.run(...args) }),
        });
        return { bind, ...bind() };
      },
      batch: (queries) => Promise.all(queries.map((q) => q.run())),
    },
  };
  const target = path.join(temp, 'mailroom.mjs');
  await build({
    entryPoints: ['src/index.ts'],
    outfile: target, bundle: true, platform: 'node', format: 'esm',
    banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
  });
  const { default: worker } = await import(pathToFileURL(target));
  const request = (project, url, fields) => worker.fetch(new Request(appUrl + url, {
    headers: { cookie: 'mr_session=' + project.id + '-session', origin: appUrl },
    ...(fields && { method: 'POST', body: new URLSearchParams(fields) }),
  }), env);
  const location = (response) => new URL(response.headers.get('location'), appUrl);
  const alphaInbox = '/p/alpha-app/inbox';

  globalThis.fetch = async (target, init) => {
    const url = new URL(target);
    const token = new Headers(init.headers).get('authorization');
    const method = init.method || 'GET';
    calls.push({ token, path: url.pathname, method });
    if (url.pathname === '/oauth2/token') {
      const code = init.body.get('code');
      assert.equal(init.body.get('code_verifier').length, 64);
      return Response.json({ access_token: code + '-access', refresh_token: code + '-refresh', expires_in: 3600 });
    }
    if (url.pathname === '/client/v4/zones') {
      if (token === 'Bearer unused-legacy-token') return ok([alphaZone]);
      return ok(token === 'Bearer alpha-access' && hasAlphaAccess ? [alphaZone] : [betaZone]);
    }
    if (url.pathname === '/client/v4/zones/' + betaZone.id && token === 'Bearer beta-access') return ok(betaZone);
    if (!url.pathname.startsWith('/client/v4/zones/' + alphaZone.id) || token !== 'Bearer alpha-access' || !hasAlphaAccess) {
      return Response.json({ success: false, errors: [{ message: 'alpha-access' }] }, { status: 403 });
    }
    const endpoint = url.pathname.slice(49);
    if (!endpoint) return ok(alphaZone);
    const body = init.body ? JSON.parse(init.body) : null;
    if (method !== 'GET') writes.push({ endpoint, body });
    if (endpoint === '/dns_records' && method === 'GET') return ok(mx);
    if (endpoint === '/dns_records/batch') {
      assert.deepEqual(body.deletes, [{ id: mxId }]);
      mx = [];
      return ok({});
    }
    if (endpoint === '/email/routing') return ok({ enabled, status: enabled ? 'ready' : 'unconfigured' });
    if (endpoint === '/email/routing/enable') {
      assert.equal(method, 'POST');
      enabled = true;
      return ok({});
    }
    if (endpoint === '/email/routing/rules') return ok([rule]);
    if (endpoint === '/email/routing/rules/catch_all') {
      if (body) catchAll = body;
      return ok(catchAll);
    }
    if (endpoint === '/email/routing/rules/' + ruleId) {
      rule = { ...rule, ...body };
      return ok(rule);
    }
    throw new Error('Unexpected mocked endpoint ' + endpoint);
  };

  const open = await request(alpha, alphaInbox + '/enable', { local_part: 'hello' });
  assert.match(location(open).searchParams.get('err'), /Connect Cloudflare/i);
  assert.deepEqual(calls, [{ token: 'Bearer unused-legacy-token', path: '/client/v4/zones', method: 'GET' }],
    'Discovery cannot use a different account to verify or mutate a zone');
  assert.equal(db.prepare('SELECT count(*) AS total FROM project_cloudflare_connections').get().total, 0);
  calls.length = 0;
  for (const [url, fields] of [
    ['/p/beta-app?view=settings'], ['/p/beta-app/cloudflare/connect', {}],
    ['/p/beta-app/cloudflare/disconnect', {}], ['/p/beta-app/cloudflare/zone', { zone_id: betaZone.id }],
    ['/p/beta-app/inbox/enable', { local_part: 'hello' }],
  ]) assert.equal((await request(alpha, url, fields)).status, 403);
  assert.equal(calls.length, 0);

  async function connect(project, code, checkState = false) {
    const start = await request(project, '/p/' + project.slug + '/cloudflare/connect', {});
    assert.equal(start.status, 303);
    const provider = location(start);
    assert.equal(provider.host, 'dash.cloudflare.com');
    assert.equal(provider.searchParams.get('code_challenge_method'), 'S256');
    const callback = '/cloudflare/callback?' + new URLSearchParams({ state: provider.searchParams.get('state'), code });
    if (checkState) assert.equal((await request(beta, callback)).status, 400);
    const done = await request(project, callback);
    assert.equal((await request(project, callback)).status, 400, 'Callback states are single-use');
    return location(done);
  }
  assert.match((await connect(alpha, 'beta')).searchParams.get('err'), /authorize the account that owns this zone/);
  assert.ok((await connect(alpha, 'alpha', true)).searchParams.has('ok'));
  assert.ok((await connect(beta, 'beta')).searchParams.has('ok'));

  const wrongZone = await request(alpha, '/p/alpha-app/cloudflare/zone', { zone_id: betaZone.id });
  assert.match(location(wrongZone).searchParams.get('err'), /can’t access alpha.example/);
  for (const [p, zone] of [[alpha, alphaZone], [beta, betaZone]]) {
    const saved = await request(p, '/p/' + p.slug + '/cloudflare/zone', { zone_id: zone.id });
    assert.ok(location(saved).searchParams.has('ok'));
    const stored = db.prepare('SELECT * FROM project_cloudflare_connections WHERE product_id = ?').get(p.id);
    assert.equal(stored.zone_id, zone.id);
    assert.equal(stored.account_id, zone.account.id);
    assert.ok(stored.verified_at);
    assert.doesNotMatch(stored.encrypted_tokens, /access|refresh/);
  }
  const betaBefore = db.prepare("SELECT * FROM project_cloudflare_connections WHERE product_id = 'beta'").get();

  const pending = await request(alpha, alphaInbox + '/enable', { local_part: 'hello' });
  assert.match(location(pending).searchParams.get('err'), /Review and confirm/);
  assert.equal(writes.length, 0);
  const html = await (await request(alpha, location(pending).pathname + location(pending).search)).text();
  assert.match(html, /mail.example.test/);
  assert.ok(html.replaceAll('<!-- -->', '').includes('existing Cloudflare rule for hello@alpha.example'));
  assert.doesNotMatch(html, /alpha-access|alpha-refresh|recipient@example.test/);
  const approval = html.match(/name="mx_confirmation" value="([^"]+)"/)[1];
  mx[0].priority = 20;
  assert.match(location(await request(alpha, alphaInbox + '/enable', { local_part: 'hello', mx_confirmation: approval }))
    .searchParams.get('err'), /Review and confirm/);
  assert.equal(writes.length, 0, 'Stale MX approval cannot authorize changed DNS');
  mx[0].priority = 10;

  const activated = await request(alpha, alphaInbox + '/enable', { local_part: 'hello', mx_confirmation: approval });
  assert.match(location(activated).searchParams.get('ok'), /Receiving mail at hello@alpha.example/);
  assert.equal(mx.length, 0);
  assert.deepEqual(rule.actions, [{ type: 'worker', value: ['mailroom-inbox-alpha-app'] }]);
  assert.deepEqual(catchAll.actions, rule.actions);
  assert.equal(db.prepare("SELECT routing_status FROM inbox_domains WHERE product_id = 'alpha'").get().routing_status, 'ready');
  assert.deepEqual(db.prepare("SELECT * FROM project_cloudflare_connections WHERE product_id = 'beta'").get(), betaBefore);
  assert.ok(calls.filter(({ method, path }) => method !== 'GET' && path.includes('/zones/'))
    .every(({ token, path }) => token === 'Bearer alpha-access' && path.includes(alphaZone.id)));

  const incoming = (to, secret) => worker.fetch(new Request(appUrl + '/inbox-relay/alpha', {
    method: 'POST',
    headers: { authorization: 'Bearer ' + secret, 'x-mailroom-to': to, 'x-mailroom-from': 'sender@example.test' },
    body: 'From: sender@example.test\r\nSubject: Relay test\r\nMessage-ID: <test@example.test>\r\n\r\nHello',
  }), env);
  assert.equal((await incoming('hello@alpha.example', 'invalid')).status, 401);
  assert.equal((await incoming('hello@beta.example', relaySecret)).status, 422);
  assert.equal((await incoming('hello@alpha.example', relaySecret)).status, 204);
  assert.equal(receivedFiles.size, 1);
  assert.equal(db.prepare('SELECT product_id FROM inbound_messages').get().product_id, alpha.id);

  hasAlphaAccess = false;
  const denied = location(await request(alpha, alphaInbox + '/refresh', {})).searchParams.get('err');
  assert.match(denied, /Reconnect in Project settings/);
  assert.doesNotMatch(denied, /alpha-access/);
  assert.equal(db.prepare("SELECT status FROM project_cloudflare_connections WHERE product_id = 'alpha'").get().status, 'reconnect');
  assert.ok(location(await request(alpha, '/p/alpha-app/cloudflare/disconnect', {})).searchParams.has('ok'));
  assert.equal(db.prepare("SELECT encrypted_tokens FROM project_cloudflare_connections WHERE product_id = 'alpha'").get().encrypted_tokens, null);
  assert.deepEqual(db.prepare("SELECT * FROM project_cloudflare_connections WHERE product_id = 'beta'").get(), betaBefore);
  console.log('Passed project OAuth, access isolation, DNS approval, route replacement, authenticated email relay, and disconnect checks.');
} finally {
  globalThis.fetch = originalFetch;
  db.close();
  await rm(temp, { recursive: true, force: true });
}
