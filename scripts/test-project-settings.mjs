import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { migrate } from './test-migrations.mjs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { getPlatformProxy } from 'wrangler';

// Exercise the real dashboard routes with disposable local D1 and R2 bindings only.
const platform = await getPlatformProxy({ persist: false, remoteBindings: false });
const temp = await mkdtemp(path.join(tmpdir(), 'mailroom-project-settings-'));
try {
  const { DB, INBOX, BRAND_ASSETS } = platform.env;
  const origin = 'https://mailroom.example';
  const env = { DB, INBOX, BRAND_ASSETS, APP_URL: origin, APP_SECRET: 'test-secret', ALLOWED_EMAILS: 'admin@example.test' };
  const sql = (query, ...values) => DB.prepare(query).bind(...values);
  await migrate(DB);
  const outfile = path.join(temp, 'mailroom.mjs');
  await build({
    entryPoints: ['src/index.ts'], outfile, bundle: true, platform: 'node', format: 'esm',
    banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
  });
  const { default: worker } = await import(pathToFileURL(outfile));
  const health = () => new Request(origin + '/health');
  assert.deepEqual(await (await worker.fetch(health(), env)).json(), { ok: true });
  for (const APP_SECRET of [undefined, '', '  ', 'change-me-to-a-long-random-string']) {
    const invalid = { ...env, APP_SECRET, BETTER_AUTH_SECRET: 'separate-dashboard-secret' };
    assert.equal((await worker.fetch(health(), invalid)).status, 503);
    assert.equal((await worker.fetch(new Request(origin + '/v1/products'), invalid)).status, 503);
    await assert.rejects(worker.scheduled({}, invalid, { waitUntil: () => assert.fail('Unexpected job') }), /APP_SECRET/);
  }
  const session = (name, id) => sql('INSERT INTO sessions VALUES (?,?,?,?,?)',
    createHash('sha256').update(name).digest('hex'), name + '@example.test', Date.now() + 600_000, Date.now(), id).run();
  const request = (url, fields, user = 'admin') => worker.fetch(new Request(origin + url, {
    headers: { origin, cookie: 'mr_session=' + user, accept: 'application/vnd.mailroom.dashboard+json' },
    ...(fields && { method: 'POST', body: new URLSearchParams(fields) }),
  }), env);
  async function submit(url, fields, expected = 'ok') {
    const response = await request(url, fields);
    assert.equal(response.status, 302, await response.text());
    const location = new URL(response.headers.get('location'), origin);
    assert.ok(location.searchParams.has(expected), location.href);
    return location;
  }

  await session('admin', null);
  for (const ALLOWED_EMAILS of [undefined, '', '  ', 'someone-else@example.test']) {
    const dashboard = new Request(origin + '/', { headers: { cookie: 'mr_session=admin' } });
    const response = await worker.fetch(dashboard, { ...env, ALLOWED_EMAILS });
    assert.equal(response.status, 302);
    assert.equal(response.headers.get('location'), '/login');
  }
  const original = { name: 'Example', slug: 'example', domain: 'old.example' };
  await submit('/products', original);
  await submit('/products', { name: 'Other', slug: 'example-two', domain: 'other.example' });
  await submit('/products', { ...original, slug: 'duplicate' }, 'err');
  assert.equal(await sql("SELECT count(*) n FROM products").first('n'), 2);
  const project = () => sql("SELECT * FROM products WHERE slug = 'example'").first();
  const { id } = await project();
  const form = { project_id: id, current_domain: original.domain };
  const base = '/p/example';
  const change = base + '/domain';
  const remove = base + '/delete';
  const settings = base + '?view=settings';
  await session('guest', id);
  assert.equal((await request('/p/example-two', null, 'guest')).status, 403);
  const adminPage = await (await request(settings)).json();
  assert.match(adminPage.html, /Update domain/);
  assert.match(adminPage.html, /Delete project/);
  assert.doesNotMatch((await (await request(settings, null, 'guest')).json()).html, /Update domain|Delete project/);
  for (const action of [change, remove]) {
    assert.equal((await request(action, { ...form, domain: 'new.example', confirm_slug: original.slug }, 'guest')).status, 403);
  }

  await sql("UPDATE identities SET verified=1, dns_records='[{}]', dkim_status='SUCCESS', dns_pushed_at=10 WHERE product_id=?", id).run();
  await sql("INSERT INTO project_cloudflare_connections (product_id,credential_type,status,connection_id,zone_name,created_at,updated_at) VALUES (?,'legacy','connected','abc','old.example',1,1)", id).run();
  await sql("INSERT INTO project_cloudflare_oauth VALUES (?,'state','session','verifier',1)", id).run();
  await sql("INSERT INTO project_inbox_relays VALUES (?,'account','zone','worker','hash',1)", id).run();
  await sql("INSERT INTO inbox_domains (product_id,enabled_at) VALUES (?,1)", id).run();
  await sql("INSERT INTO mailboxes VALUES (?,'support',NULL,1)", id).run();
  await sql("INSERT INTO inbound_messages (id,product_id,thread_id,to_address,mailbox,from_email,size,r2_key,received_at) VALUES ('m',?,'m','support@old.example','support','user@example.test',5,?,1)", id, id + '/m.eml').run();
  await sql("INSERT INTO api_keys (id,product_id,name,prefix,key_hash,created_at) VALUES ('k',?,'key','pref','hash',1)", id).run();
  await sql("INSERT INTO suppressions VALUES (?,'user@example.test','manual',NULL,1),('*','bounce@example.test','bounce',NULL,1)", id).run();
  const count = (table) => sql(`SELECT count(*) n FROM ${table} WHERE product_id=?`, id).first('n');
  const identities = async () => (await sql('SELECT * FROM identities WHERE product_id=? ORDER BY stream', id).all()).results;
  const before = await identities();
  for (const domain of ['', 'bad domain', 'other.example']) await submit(change, { ...form, domain }, 'err');
  await submit(change, { ...form, domain: 'https://www.OLD.example/path' });
  assert.deepEqual(await identities(), before);
  assert.equal(await count('inbox_domains'), 1);

  const changed = await submit(change, { ...form, domain: 'https://www.NEW.example/path' });
  assert.equal(changed.searchParams.get('view'), 'domains');
  assert.equal((await project()).domain, 'new.example');
  const after = await identities();
  assert.deepEqual(after.map((row) => row.domain), ['auth.new.example', 'updates.new.example']);
  for (const row of after) {
    assert.equal(row.mail_from_domain, 'bounce.' + row.domain);
    assert.equal(row.verified, 0);
    assert.equal(row.dns_records, '[]');
    assert.equal(row.dkim_status, null);
    assert.equal(row.dns_pushed_at, null);
  }
  for (const table of ['project_cloudflare_connections', 'project_cloudflare_oauth', 'project_inbox_relays', 'inbox_domains']) {
    assert.equal(await count(table), 0);
  }
  await submit(remove, { ...form, confirm_slug: original.slug }, 'err');
  form.current_domain = 'new.example';
  await submit(remove, { ...form, confirm_slug: 'wrong' }, 'err');
  const retained = ['api_keys', 'inbound_messages', 'mailboxes', 'suppressions', 'sessions'];
  for (const table of retained) assert.equal(await count(table), 1);

  await INBOX.put(id + '/m.eml', 'email');
  await INBOX.put(id + '-other/m.eml', 'other');
  await BRAND_ASSETS.put('projects/example/sender-logos/logo.svg', 'logo');
  await BRAND_ASSETS.put('projects/example-two/sender-logos/logo.svg', 'other');
  assert.equal((await submit(remove, { ...form, confirm_slug: original.slug })).pathname, '/');
  assert.equal(await project(), null);
  for (const table of [...retained, 'identities']) assert.equal(await count(table), 0);
  assert.equal(await INBOX.head(id + '/m.eml'), null);
  assert.equal(await BRAND_ASSETS.head('projects/example/sender-logos/logo.svg'), null);
  assert.ok(await INBOX.head(id + '-other/m.eml'));
  assert.ok(await BRAND_ASSETS.head('projects/example-two/sender-logos/logo.svg'));
  assert.equal(await sql("SELECT count(*) n FROM suppressions WHERE product_id='*'").first('n'), 1);
  assert.equal(await sql('SELECT count(*) n FROM identities').first('n'), 2);
  await submit('/products', { ...original, domain: 'new.example' });
  await submit(remove, { ...form, confirm_slug: original.slug }, 'err');
  const replacement = await project();
  assert.notEqual(replacement.id, id);

  // Simulate a zone lookup for an old domain returning after an admin API update.
  const originalFetch = globalThis.fetch;
  const account = { id: 'a'.repeat(32), name: 'Test' };
  env.CLOUDFLARE_API_TOKEN = 'local-test';
  env.INBOX_ACCOUNT_ID = account.id;
  env.ADMIN_API_KEY = 'test-admin';
  try {
    globalThis.fetch = async (target) => {
      const domain = new URL(target).searchParams.get('name');
      if (domain === 'new.example') {
        const response = await worker.fetch(new Request(origin + '/v1/products/example', {
          method: 'PATCH', headers: { authorization: 'Bearer test-admin', 'content-type': 'application/json' },
          body: JSON.stringify({ domain: 'final.example' }),
        }), env);
        assert.equal(response.status, 200);
      }
      return Response.json({ success: true, result: [{ name: domain, id: 'b'.repeat(32), account }] });
    };
    const zone = () => sql('SELECT zone_name FROM project_cloudflare_connections WHERE product_id=?', replacement.id).first('zone_name');
    await request(settings);
    assert.equal((await project()).domain, 'final.example');
    assert.equal(await zone(), null);
    await request(settings);
    assert.equal(await zone(), 'final.example');
  } finally {
    globalThis.fetch = originalFetch;
  }

  // A Worker interrupted after the database commit leaves the cleanup marker for cron.
  await sql("INSERT INTO settings VALUES ('project-cleanup:interrupted','previous-id')").run();
  await INBOX.put('previous-id/m.eml', 'pending');
  await submit('/products', { ...original, slug: 'interrupted' }, 'err');
  const work = [];
  await worker.scheduled({}, env, { waitUntil: (task) => work.push(task) });
  await Promise.all(work);
  assert.equal(await INBOX.head('previous-id/m.eml'), null);
  await submit('/products', { ...original, slug: 'interrupted' });
  // Project slugs can be omitted. Custom slugs stay exact and never replace other projects.
  const generated = await submit('/products', { name: 'Café & Co.', domain: 'cafe.example' });
  assert.equal(generated.pathname, '/p/cafe-co');
  assert.equal(generated.searchParams.get('view'), 'domains');
  const next = await submit('/products', { name: 'Café & Co.', domain: 'second-cafe.example' });
  assert.equal(next.pathname, '/p/cafe-co-2');
  await submit('/products', { name: 'Duplicate', domain: 'missing.example', slug: 'cafe-co' }, 'err');
  assert.equal(await sql("SELECT domain FROM products WHERE slug='cafe-co'").first('domain'), 'cafe.example');
  console.log('Passed project domain, slug generation, deletion, confirmation, access and storage isolation checks.');
} finally {
  await platform.dispose();
  await rm(temp, { recursive: true, force: true });
}
