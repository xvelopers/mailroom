import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { getPlatformProxy } from 'wrangler';

// Real local D1/R2 and both Workers. Forwarding and relay HTTP stay inside this process.
const platform = await getPlatformProxy({ persist: false, remoteBindings: false });
const dir = await mkdtemp(path.join(tmpdir(), 'mailroom-forwarding-'));
const originalFetch = globalThis.fetch;
try {
  const { DB, INBOX } = platform.env;
  const env = { DB, INBOX, APP_URL: 'https://mailroom.example', APP_SECRET: 'test-secret' };
  const sql = (query, ...values) => DB.prepare(query).bind(...values);
  for (const migration of (await readdir('migrations')).sort()) {
    const source = await readFile(path.join('migrations', migration), 'utf8');
    const statements = source.replace(/--.*$/gm, '').split(';').map((s) => s.trim()).filter(Boolean);
    await DB.batch(statements.map((s) => DB.prepare(s)));
  }
  const outfile = path.join(dir, 'forwarding.mjs');
  await build({
    stdin: { contents: `
      export { default as worker } from './src/index';
      export { default as relay } from './workers/inbox-relay';
      export * from './src/services/inboxForwarding';
    `, resolveDir: process.cwd() },
    outfile, bundle: true, platform: 'node', format: 'esm',
    banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
  });
  const { worker, relay, listForwards, addForward, removeForward } = await import(pathToFileURL(outfile));
  for (const id of ['one', 'two']) {
    await sql('INSERT INTO products(id,slug,name,domain,from_name,created_at,updated_at) VALUES (?,?,?,?,?,1,1)',
      id, id, id, id + '.example', id).run();
    await sql('INSERT INTO inbox_domains(product_id, enabled_at) VALUES (?,1)', id).run();
    await sql("INSERT INTO mailboxes(product_id, local_part, created_at) VALUES (?,'help',1), (?,'sales',1)", id, id).run();
  }
  const project = { id: 'one', domain: 'one.example' };
  const rule = (address, mailbox = 'help') => addForward(env, project, mailbox, address);
  const list = () => listForwards(env, project.id);
  const statuses = async () => Object.fromEntries((await list()).filter((r) => r.mailbox === 'help').map((r) => [r.destination, r.last_status]));
  const accepted = 'team+support@example.test';
  env.ALLOWED_EMAILS = 'admin@example.test';
  for (const [sid, scope] of [['admin', null], ['guest', 'one']]) {
    await sql('INSERT INTO sessions(id_hash,email,expires_at,created_at,product_id) VALUES (?,?,?,1,?)',
      createHash('sha256').update(sid).digest('hex'), 'admin@example.test', Date.now() + 600_000, scope).run();
  }
  const inbox = env.APP_URL + '/p/one/inbox/';
  const dashboard = (session, path, origin = env.APP_URL) => worker.fetch(new Request(inbox + path, {
    headers: { cookie: 'mr_session=' + session, origin, accept: 'application/vnd.mailroom.dashboard+json' },
    ...(path === 'delivery' ? {} : { method: 'POST', body: new URLSearchParams({ mailbox: 'help', destination: accepted }) }),
  }), env);
  assert.equal((await dashboard('guest', 'forwarding')).status, 403);
  assert.equal((await dashboard('admin', 'forwarding', 'https://other.example')).status, 403);
  assert.deepEqual(await list(), []);
  const saved = await dashboard('admin', 'forwarding');
  assert.equal(saved.status, 302);
  assert.equal(new URL(saved.headers.get('location'), inbox).pathname, '/p/one/inbox/delivery');
  assert.ok((await (await dashboard('admin', 'delivery')).json()).html.includes(accepted));
  assert.ok(!(await (await dashboard('guest', 'delivery')).json()).html.includes(accepted));
  assert.equal((await dashboard('guest', 'forwarding/remove')).status, 403);
  assert.equal((await list()).length, 1);
  assert.equal((await dashboard('admin', 'forwarding/remove')).status, 302);
  assert.deepEqual(await list(), []);
  const rejected = 'unverified@example.test';
  const sender = 'author@example.test';
  const copies = [];
  function mail(id, { to = 'help+case@one.example', from = sender, headers = {}, canBeForwarded = true } = {}) {
    const raw = ['From: ' + from, 'To: ' + to, 'Message-ID: <' + id + '@example.test>', ...Object.entries(headers).map(([k, v]) => k + ': ' + v),
      '', 'Keep this original'].join('\r\n');
    return {
      to, from, raw: new Response(raw).body, headers: new Headers(headers), canBeForwarded, setReject: assert.fail,
      async forward(destination, extra) {
        copies.push([id, destination, extra.get('X-Mailroom-Forwarded')]);
        if (destination === rejected) throw new Error('private provider response');
      },
    };
  }
  const stored = (id) => sql('SELECT * FROM inbound_messages WHERE message_id=?', '<' + id + '@example.test>').first();
  await worker.email(mail('off'), env);
  assert.equal(copies.length, 0);
  await assert.rejects(rule(accepted, 'unknown'), { code: 'mailbox_not_found' });
  for (const address of ['help@one.example', 'Other@Two.Example']) await assert.rejects(rule(address), { code: 'forward_loop' });
  for (const address of ['', 'a,b@example.test', 'a@example.test\r\nBcc: other@example.test', 'not-an-email']) {
    await assert.rejects(rule(address), { code: 'invalid_destination' });
  }
  await rule(accepted.toUpperCase());
  await assert.rejects(rule(accepted), { code: 'forward_exists' });
  await rule(rejected);
  await rule(sender);
  await rule('test@another.example');
  const raced = await Promise.allSettled([rule('a@external.example'), rule('b@external.example')]);
  assert.equal(raced.filter((r) => r.status === 'fulfilled').length, 1);
  assert.equal(raced.find((r) => r.status === 'rejected').reason.code, 'forward_limit');
  assert.equal((await list()).length, 5);
  for (const address of ['a@external.example', 'b@external.example']) await removeForward(env, 'one', 'help', address);
  await sql("INSERT INTO products(id,slug,name,domain,from_name,created_at,updated_at) VALUES ('new','new','new','another.example','new',1,1)").run();
  assert.deepEqual(await listForwards(env, 'two'), []);
  await worker.email(mail('other', { to: 'help@two.example' }), env);
  await worker.email(mail('spam', { headers: { 'Authentication-Results': 'mx.cloudflare.net; dmarc=fail' } }), env);
  await worker.email(mail('loop', { headers: { 'X-Mailroom-Forwarded': '1' } }), env);
  await worker.email(mail('blocked', { canBeForwarded: false }), env);
  assert.equal((await stored('spam')).status, 'spam');
  assert.ok(await stored('loop'));
  assert.equal(copies.length, 0);
  await Promise.all([worker.email(mail('direct'), env), worker.email(mail('direct'), env)]);
  assert.deepEqual(copies.map(([, destination]) => destination).sort(), [accepted, rejected].sort());
  assert.ok(copies.every(([, , marker]) => marker === '1'));
  assert.deepEqual(await statuses(), {
    [accepted]: 'forwarded', [rejected]: 'failed', [sender]: 'skipped', 'test@another.example': 'skipped',
  });
  assert.ok((await list()).every((r) => r.last_at > 0));
  assert.match(await (await INBOX.get((await stored('direct')).r2_key)).text(), /Keep this original/);
  await rule(accepted, 'sales');
  await worker.email(mail('direct', { to: 'sales@one.example' }), env);
  assert.equal(copies.length, 3, 'Another mailbox can receive the same Message-ID');
  await removeForward(env, 'one', 'sales', accepted);
  assert.equal((await list()).length, 4);
  const helpThread = await sql("SELECT thread_id FROM inbound_messages WHERE mailbox='help' AND message_id='<direct@example.test>'").first('thread_id');
  await worker.email(mail('followup', { headers: { 'In-Reply-To': '<direct@example.test>' }, canBeForwarded: false }), env);
  assert.equal((await stored('followup')).thread_id, helpThread);

  const secret = Buffer.alloc(32, 3).toString('base64url');
  const url = env.APP_URL + '/inbox-relay/one';
  const relayEnv = { MAILROOM_INGRESS_URL: url, MAILROOM_RELAY_SECRET: secret };
  await sql("INSERT INTO project_inbox_relays VALUES ('one','account','zone','relay',?,1)",
    createHash('sha256').update(secret).digest('hex')).run();
  const ingress = (id, token = secret) => {
    const msg = mail(id);
    return worker.fetch(new Request(url, { method: 'POST', headers: {
      authorization: 'Bearer ' + token, 'x-mailroom-to': msg.to, 'x-mailroom-from': msg.from,
    }, body: msg.raw, duplex: 'half' }), env);
  };
  assert.equal((await ingress('unauthorized', 'wrong')).status, 401);
  assert.equal(await stored('unauthorized'), null);
  assert.equal((await ingress('legacy')).status, 204);
  assert.equal((await statuses())[accepted], 'relay_upgrade');
  let report;
  let dropReport = false;
  globalThis.fetch = async (target, init) => {
    assert.ok(target === url || target === url + '/forward-results');
    assert.equal(init.redirect, 'manual');
    if (target.endsWith('/forward-results')) {
      report = init;
      if (dropReport) throw new Error('report unavailable');
    }
    return worker.fetch(new Request(target, { ...init, duplex: 'half' }), env);
  };
  await relay.email(mail('remote'), relayEnv);
  assert.equal(copies.length, 5);
  assert.equal((await statuses())[accepted], 'forwarded');
  assert.equal((await statuses())[rejected], 'failed');
  assert.doesNotMatch(report.body, /private provider response/);
  const callback = url + '/forward-results';
  const earlier = report;
  assert.equal((await globalThis.fetch(callback, { ...earlier, headers: {} })).status, 401);
  assert.equal((await globalThis.fetch(callback, { ...earlier, body: '{}' })).status, 400);
  await relay.email(mail('remote'), relayEnv);
  await relay.email(mail('relay-loop', { headers: { 'X-Mailroom-Forwarded': '1' } }), relayEnv);
  await relay.email(mail('relay-spam', { headers: { 'Authentication-Results': 'mx.cloudflare.net; dmarc=fail' } }), relayEnv);
  assert.equal(copies.length, 5);
  dropReport = true;
  const log = console.error;
  const failures = [];
  try {
    console.error = (...args) => failures.push(args);
    await relay.email(mail('lost-report'), relayEnv);
  } finally {
    console.error = log;
  }
  assert.deepEqual(failures, [['Mailroom forwarding results unavailable']]);
  assert.ok(await stored('lost-report'));
  assert.equal((await statuses())[accepted], 'pending');
  dropReport = false;
  assert.equal((await globalThis.fetch(callback, earlier)).status, 204);
  assert.equal((await statuses())[accepted], 'pending', 'Stale results must not overwrite newer deliveries');
  await sql("DELETE FROM mailboxes WHERE product_id='one' AND local_part='help'").run();
  assert.deepEqual(await list(), []);
  await rule(accepted, 'sales');
  await sql("DELETE FROM inbox_domains WHERE product_id='one'").run();
  assert.deepEqual(await list(), []);
  console.log('Passed mailbox forwarding, loop prevention, limits, original storage, relay isolation and cleanup checks.');
} finally {
  globalThis.fetch = originalFetch;
  await platform.dispose();
  await rm(dir, { recursive: true, force: true });
}
