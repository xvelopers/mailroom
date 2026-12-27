import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { migrate } from './test-migrations.mjs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { getPlatformProxy } from 'wrangler';

const temp = await mkdtemp(path.join(tmpdir(), 'mailroom-contact-test-'));
const empty = path.join(temp, 'empty.env');
await writeFile(empty, '');
const platform = await getPlatformProxy({ persist: false, remoteBindings: false, envFiles: [empty] });
try {
  const { DB } = platform.env;
  await migrate(DB);
  const outfile = path.join(temp, 'mailroom.mjs');
  await build({
    entryPoints: ['src/index.ts'], outfile, bundle: true, platform: 'node', format: 'esm',
    banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
  });
  const { default: worker } = await import(pathToFileURL(outfile));
  const origin = 'https://mailroom.example';
  const env = { DB, APP_URL: origin, APP_SECRET: 'test-secret', ALLOWED_EMAILS: 'admin@example.test' };
  const hash = (value) => createHash('sha256').update(value).digest('hex');
  const sql = (statement, ...args) => DB.prepare(statement).bind(...args);
  const recipient = 'customer@example.test';
  for (const p of ['one', 'two']) {
    await DB.batch([
      sql('INSERT INTO products(id,slug,name,domain,from_name,created_at,updated_at) VALUES (?,?,?,?,?,1,1)', p, p, p, p + '.example', p),
      sql('INSERT INTO contacts(id,product_id,external_id,email,created_at,updated_at) VALUES (?,?,?,?,1,1)', 'person-' + p, p, 'User-' + p, recipient),
      sql('INSERT INTO sessions VALUES (?,?,?,?,?)', hash(p), p + '@example.test', Date.now() + 600000, Date.now(), p),
      sql('INSERT INTO api_keys(id,product_id,name,prefix,key_hash,created_at) VALUES (?,?,?,?,?,1)', p, p, 'test', 'test', hash('key-' + p)),
      sql('INSERT INTO topics(id,product_id,key,name,created_at) VALUES (?,?,?,?,1)', 'topic-' + p, p, 'news', 'News ' + p),
      sql('INSERT INTO events VALUES (?,?,?,?,?,?)', 'event-' + p, p, 'person-' + p, 'started.' + p, '{"private":"payload"}', 5000),
      sql(`INSERT INTO messages(id,product_id,stream,to_email,subject,status,created_at,updated_at)
           VALUES (?,?,'auth',?,?,'delivered',4000,4001)`, 'auth-' + p, p, recipient, 'Sign-in code ' + p),
      sql(`INSERT INTO inbound_messages(id,product_id,thread_id,to_address,mailbox,from_email,subject,size,r2_key,received_at)
           VALUES (?,?,'thread','help@example.test','help',?,?,1,'private-key',3000)`, 'in-' + p, p, recipient, 'Question ' + p),
      sql(`INSERT INTO sequences(id,product_id,key,name,trigger_event,created_at,updated_at)
           VALUES (?,?,'welcome',?,'started',1,1)`, p, p, 'Welcome ' + p),
      sql(`INSERT INTO enrollments(id,sequence_id,contact_id,status,enrolled_at,updated_at)
           VALUES (?,?,?,'completed',2000,2001)`, p, p, 'person-' + p),
    ]);
  }
  await DB.batch([
    sql(`INSERT INTO messages(id,product_id,contact_id,stream,to_email,subject,status,created_at,updated_at)
         VALUES ('reply','one','person-one','reply',?,'Confidential reply','queued',6000,6000)`, recipient),
    sql(`INSERT INTO inbox_replies VALUES ('reply','in-one','private reply body')`),
    sql(`INSERT INTO suppressions VALUES ('two',?,'complaint','other project only',1)`, recipient),
  ]);
  const base = '/p/one/contacts/person-one';
  const request = (url, fields, site = origin) => worker.fetch(new Request(origin + url, {
    headers: { origin: site, cookie: 'mr_session=one', accept: 'application/vnd.mailroom.dashboard+json' },
    ...(fields && { method: 'POST', body: new URLSearchParams(fields) }),
  }), env);
  const html = async (url) => {
    const response = await request(url);
    assert.equal(response.status, 200);
    return (await response.json()).html;
  };
  assert.ok((await html('/p/one/contacts?q=User-one')).includes(base));
  const logs = await html('/p/one/messages?status=queued');
  assert.ok(logs.includes(base) && logs.includes('/p/one/inbox/in-one'));
  assert.ok((await html('/p/one/messages?status=delivered')).includes(base));
  const page = await html(base);
  for (const text of ['Sign-in code one', 'delivered', 'started.one', 'Welcome one', 'Question one', 'News one', 'queued']) {
    assert.ok(page.includes(text), text);
  }
  assert.doesNotMatch(page, /started.two|Sign-in code two|Welcome two|Question two|News two|complaint|private/);
  assert.doesNotMatch(await html(base + '?kind=event'), /Sign-in code one|Question one/);
  assert.equal((await request('/p/two/contacts/person-two')).status, 403);
  assert.equal((await request('/p/one/contacts/person-two')).status, 404);

  const pending = [];
  const ctx = { waitUntil: (promise) => pending.push(promise) };
  const api = (identifier, product = 'one') => worker.fetch(new Request(origin + '/v1/contacts/' + encodeURIComponent(identifier) + '/timeline', {
    headers: { authorization: 'Bearer key-one', 'x-mailroom-product': product },
  }), env, ctx);
  assert.equal((await api(recipient, 'two')).status, 403);
  const response = await api(recipient);
  assert.equal(response.status, 200);
  const timeline = await response.json();
  assert.equal(timeline.contact.mailroom_id, 'person-one');
  assert.deepEqual(timeline.activity.map((item) => item.kind), ['message', 'event', 'message', 'inbound', 'sequence']);
  assert.equal(timeline.activity[0].inbound_id, 'in-one');
  assert.doesNotMatch(JSON.stringify(timeline), /subject|private|code one|Question|other project only|person-two/);
  assert.equal((await api('person-two')).status, 404);
  const mcp = await worker.fetch(new Request(origin + '/mcp', {
    method: 'POST',
    headers: { authorization: 'Bearer key-one', 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call',
      params: { name: 'get_contact_timeline', arguments: { id: 'User-one' } } }),
  }), env, ctx);
  assert.equal(mcp.status, 200);
  assert.deepEqual(JSON.parse((await mcp.json()).result.content[0].text), timeline);
  await Promise.all(pending);

  // Exercise an actual member session and re-check the role on each request. The
  // localhost-only test login prints a synthetic link instead of contacting SES.
  const email = 'reader@example.test';
  await sql("INSERT INTO project_members VALUES ('one',?,'viewer')", email).run();
  const local = 'http://localhost:8787';
  const localEnv = { ...env, APP_URL: local, DEV_LOG_MAGIC_LINKS: '1' };
  let cookie = '', link;
  const asMember = (url, form) => worker.fetch(new Request(local + url, {
    headers: { origin: local, cookie, accept: 'application/vnd.mailroom.dashboard+json', 'cf-connecting-ip': '192.0.2.1' },
    ...(form && { method: 'POST', body: new URLSearchParams(form) }),
  }), localEnv, ctx);
  const log = console.log;
  try {
    console.log = line => {
      if (typeof line === 'string' && line.startsWith('Magic link for ' + email)) link = new URL(line.split(' ').pop()).pathname;
    };
    await asMember('/login', { email });
  } finally { console.log = log; }
  assert.ok(link);
  const login = await asMember(link, {});
  cookie = login.headers.getSetCookie().map(value => value.split(';')[0]).join('; ');
  assert.ok(cookie);
  await sql(`INSERT INTO messages(id,product_id,stream,template_key,to_email,subject,status,created_at,updated_at)
             VALUES ('compose','one','reply','inbox-compose',?,'Private compose','sent',7000,7000)`, recipient).run();
  for (const role of ['viewer', 'editor']) {
    await sql("UPDATE project_members SET role=? WHERE product_id='one' AND email=?", role, email).run();
    assert.equal((await asMember('/p/one/inbox/in-one')).status, 403);
    for (const url of [base, base + '?kind=inbound', '/p/one/messages']) {
      const response = await asMember(url);
      assert.equal(response.status, 200);
      const page = await response.json();
      assert.equal(page.shell.role, role);
      assert.match(page.html, /delivered/);
      assert.doesNotMatch(page.html, /Sign-in code|Question one|Confidential reply|Private compose|help@example|\/inbox\/|kind=inbound/);
      if (url === base) {
        assert.equal(page.html.includes('/preferences'), role === 'editor');
        assert.equal(page.html.includes('/sequences/welcome'), role === 'editor');
      }
    }
    if (role === 'viewer') assert.equal((await asMember(base + '/preferences', {})).status, 403);
  }
  await sql("UPDATE project_members SET role='support' WHERE product_id='one' AND email=?", email).run();
  assert.equal((await asMember(base)).status, 403);
  assert.equal((await asMember('/p/one/messages')).status, 403);
  await sql("DELETE FROM project_members WHERE product_id='one' AND email=?", email).run();
  assert.equal((await asMember(base)).headers.get('location'), '/login');

  const endpoint = base + '/preferences';
  const off = { topic_id: 'topic-one', version: 'default', subscribed: '0' };
  const saved = () => DB.prepare("SELECT subscribed,updated_at FROM contact_topics WHERE contact_id='person-one' AND topic='news'").first();
  async function submit(data, expected) {
    const response = await request(endpoint, data);
    assert.equal(response.status, 302);
    assert.ok(new URL(response.headers.get('location'), origin).searchParams.has(expected));
  }
  assert.equal((await request(endpoint, off, 'https://other.example')).status, 403);
  assert.equal((await request(endpoint, { ...off, subscribed: 'invalid' })).status, 400);
  await submit({ ...off, topic_id: 'topic-two' }, 'err');
  assert.equal(await saved(), null);
  await submit(off, 'ok');
  assert.equal((await saved()).subscribed, 0);
  await submit({ ...off, subscribed: '1' }, 'err');
  const on = { ...off, version: String((await saved()).updated_at), subscribed: '1' };
  await sql("UPDATE contacts SET unsubscribed_all=1 WHERE id='person-one'").run();
  await submit(on, 'err');
  assert.match(await html(base), /Unsubscribed from all updates/);
  await sql("UPDATE contacts SET unsubscribed_all=0 WHERE id='person-one'").run();
  await sql("INSERT INTO suppressions VALUES ('*',?,'bounce','private diagnostic',1)", recipient).run();
  await submit(on, 'err');
  assert.equal((await saved()).subscribed, 0);
  const blocked = await html(base);
  assert.match(blocked, /All email is blocked/);
  assert.doesNotMatch(blocked, /private diagnostic/);
  await sql("DELETE FROM suppressions WHERE product_id='*'").run();
  await submit(on, 'ok');
  assert.equal((await saved()).subscribed, 1);
  assert.equal(await DB.prepare('SELECT COUNT(*) AS n FROM contact_topics').first('n'), 1);
  console.log('Passed timeline ordering, scoped mail, member privacy and revocation, REST and MCP access, suppression, and topic preferences.');
} finally {
  await platform.dispose();
  await rm(temp, { recursive: true, force: true });
}
