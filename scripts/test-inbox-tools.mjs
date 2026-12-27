import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { migrate } from './test-migrations.mjs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { getPlatformProxy } from 'wrangler';

// Real local D1/R2 and the dashboard routes. No network sends or real AWS credentials.
const platform = await getPlatformProxy({ persist: false, remoteBindings: false });
const temp = await mkdtemp(join(tmpdir(), 'mailroom-tools-test-'));
const originalFetch = globalThis.fetch;
try {
  const { DB, INBOX } = platform.env;
  const origin = 'https://mailroom.example';
  const env = {
    DB, INBOX, APP_URL: origin, APP_SECRET: 'test-secret', ALLOWED_EMAILS: 'admin@example.test',
    AWS_ACCESS_KEY_ID: 'test', AWS_SECRET_ACCESS_KEY: 'test', AWS_REGION: 'us-east-1', SES_CONFIGURATION_SET: 'test',
  };
  const sql = (query, ...values) => DB.prepare(query).bind(...values);
  await migrate(DB);
  for (const id of ['one', 'two']) {
    await sql('INSERT INTO products(id, slug, domain, name, from_name, created_at, updated_at) VALUES (?,?,?,?,?,1,1)',
      id, id, id + '.example', id, id).run();
    await sql('INSERT INTO inbox_domains(product_id, enabled_at) VALUES (?,1)', id).run();
    await sql("INSERT INTO mailboxes(product_id, local_part, created_at) VALUES (?,'help',1)", id).run();
    await sql('INSERT INTO sessions(id_hash,email,expires_at,created_at,product_id) VALUES (?,?,?,?,?)',
      createHash('sha256').update(id).digest('hex'), 'admin@example.test', Date.now() + 600_000, Date.now(), id === 'one' ? null : id).run();
  }
  const outfile = join(temp, 'mailroom.mjs');
  await build({
    entryPoints: ['src/index.ts'], outfile, bundle: true, platform: 'node', format: 'esm',
    banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
  });
  const { default: worker } = await import(pathToFileURL(outfile));
  const sends = [];
  globalThis.fetch = async (request) => {
    assert.equal(request.url, 'https://email.us-east-1.amazonaws.com/v2/email/outbound-emails');
    sends.push(await request.json());
    return Response.json({ MessageId: 'ses-' + sends.length });
  };


  const base = '/p/one/inbox';
  const address = 'help@one.example';
  const admin = 'admin@example.test';
  const request = (url, fields, session = 'one', extraHeaders = {}) => worker.fetch(new Request(origin + url, {
    headers: { origin, accept: 'application/vnd.mailroom.dashboard+json', 'X-Mailroom-List': 'full', cookie: 'mr_session=' + session, ...extraHeaders },
    ...(fields && { method: 'POST', body: fields instanceof FormData ? fields : new URLSearchParams(fields) }),
  }), env);
  const page = async (url, session = 'one') => {
    const res = await request(url, undefined, session);
    assert.equal(res.status, 200, url);
    return res.json();
  };
  const submit = async (path, fields, success = true) => {
    const res = await request(path, fields);
    assert.equal(res.status, 302, path);
    const url = new URL(res.headers.get('location'), origin);
    assert.equal(url.searchParams.has('err'), !success, url.href);
    return url.pathname;
  };
  const receive = async (id, headers = []) => {
    const raw = ['From: person@example.test', 'To: ' + address, 'Subject: Question', 'Message-ID: <' + id + '@example.test>',
      ...headers, '', 'Can you help? '.repeat(30) + 'needle-in-body'].join('\r\n');
    await worker.email({ from: 'person@example.test', to: address, raw: new Response(raw).body, setReject: assert.fail }, env);
    return sql('SELECT * FROM inbound_messages WHERE message_id=?', '<' + id + '@example.test>').first();
  };
  const token = (page, name) => {
    const value = page.html.match(new RegExp('name="' + name + '" value="([^"]+)"'))?.[1];
    assert.ok(value, name);
    return value;
  };
  const folder = async (status, params = '') => (await page(base + '?status=' + status + params)).mail.view;
  const incoming = await receive('first');
  const path = base + '/' + incoming.id;
  assert.equal((await folder('inbox', '&q=needle-in-body')).rows[0].id, incoming.id);
  await sql('DELETE FROM inbox_search WHERE inbound_id=?', incoming.id).run();
  assert.equal((await folder('inbox', '&q=needle-in-body')).rows.length, 0);
  await submit(base + '/reindex', {});
  assert.equal((await folder('inbox', '&q=needle-in-body')).rows.length, 1);
  assert.equal((await request(path, undefined, 'two')).status, 403);
  const manage = (action, data = {}, ok = true) => submit(path + '/triage', { action, ...data }, ok);
  await manage('assign', { assignee: 'outsider@example.test' }, false);
  await manage('assign', { assignee: admin });
  await manage('star');
  await manage('label', { label: 'Urgent' });
  await manage('note', { note: 'Private <b>note</b>' });
  assert.match((await page(path)).html, /Private &lt;b&gt;note/);
  assert.equal((await folder('starred')).rows.length, 1);
  assert.equal((await folder('assigned')).rows[0].assignee, admin);
  assert.equal((await folder('inbox', '&label=Urgent')).rows[0].labels, 'Urgent');
  await manage('snooze', { hours: '1' });
  assert.equal((await folder('snoozed')).rows.length, 1);
  assert.equal((await folder('inbox')).rows.length, 0);
  await sql('UPDATE inbound_messages SET snoozed_until=1 WHERE id=?', incoming.id).run();
  assert.equal((await folder('inbox')).rows.length, 1);
  await submit(path + '/status', { status: 'trash' });
  assert.equal((await folder('trash')).rows.length, 1);
  assert.doesNotMatch((await page(path)).html, /name="reply_token"/);
  await submit(path + '/status', { status: 'restore' });
  await manage('unread');
  assert.equal((await folder('inbox')).counts.inbox.unread, 1);

  const suggest = path + '/suggest';
  assert.equal((await request(suggest, {})).status, 503);
  env.AI = { run: async (_model, input) => {
    assert.match(input.messages[1].content, /needle-in-body/);
    assert.doesNotMatch(JSON.stringify(input), /Private|admin@example|person@example/);
    return { response: 'Suggested text' };
  } };
  assert.equal((await request(suggest, {}, 'one', { origin: 'https://other.example' })).status, 403);
  assert.deepEqual(await (await request(suggest, {})).json(), { suggestion: 'Suggested text' });
  assert.equal(sends.length, 0);

  await submit(base + '/snippets', { kind: 'signature', name: 'Support', body: 'Kind regards' });
  const compose = base + '/compose';
  const start = await page(compose);
  assert.match(start.html, /Kind regards/);
  const fields = { compose_token: token(start, 'compose_token'), from: address, to: 'recipient@example.test',
    subject: 'Private subject', body: '**Thanks** <script>bad()</script>', rich: '1', intent: 'draft' };
  const draftPath = await submit(compose, fields);
  const saved = await page(draftPath);
  assert.match(saved.html, /Private subject/);
  assert.equal((await folder('drafts')).rows.length, 1);
  assert.equal(sends.length, 0);
  const draft = draftPath.split('/').pop();
  const out = { ...fields, draft, compose_token: token(saved, 'compose_token'), intent: 'send' };
  await submit(compose, { ...out, from: 'unknown@one.example' }, false);
  await submit(compose, { ...out, subject: 'hi\r\nBcc: other@example.test' }, false);
  await submit(compose, { ...out, to: 'two@example.test,other@example.test' }, false);
  const upload = (values, name) => {
    const form = new FormData();
    for (const [k,v] of Object.entries(values)) form.set(k, v);
    form.append('attachments', new Blob(['document']), name);
    return form;
  };
  await submit(compose, upload(out, 'bad.exe'), false);
  const sentPath = await submit(compose, upload(out, 'readme.txt'));
  await submit(compose, out, false);
  assert.equal(sends.length, 1);
  const sentBody = sends[0].Content.Simple;
  assert.match(sentBody.Body.Html.Data, /<strong>Thanks<\/strong> &lt;script&gt;/);
  assert.equal(sentBody.Attachments[0].RawContent, Buffer.from('document').toString('base64'));
  assert.equal((await folder('drafts')).rows.length, 0);
  assert.equal((await folder('sent', '&q=Thanks')).rows.length, 1);
  assert.match((await page(sentPath)).html, /readme.txt/);
  assert.equal((await request('/p/two/inbox/' + sentPath.split('/').pop())).status, 404);
  assert.equal(await sql("SELECT subject FROM messages WHERE template_key='inbox-compose'").first('subject'), null);
  const followup = await receive('response', ['In-Reply-To: <ses-1@us-east-1.amazonses.com>']);
  assert.match((await page(base + '/' + followup.id)).html, /Thanks/);

  const staleReply = token(await page(path), 'reply_token');
  await submit(path + '/reply', { intent: 'draft', body: 'Draft reply' });
  const replyDraft = (await folder('drafts')).rows[0];
  assert.match((await page(base + '/' + replyDraft.id)).html, /Draft reply/);
  const reply = await page(path);
  const revision = token(reply, 'revision');
  assert.match(reply.html, /Draft reply/);
  await submit(path + '/reply', upload({ intent: 'send', body: '**Response**', rich: '1', revision, reply_token: token(reply, 'reply_token') }, 'answer.txt'));
  assert.match(sends[1].Content.Simple.Body.Html.Data, /<strong>Response/);
  assert.equal(sends[1].Content.Simple.Attachments[0].FileName, 'answer.txt');
  assert.match((await page(path)).html, /<strong>Response<\/strong>/);
  await submit(path + '/reply', { intent: 'send', body: 'Stale second answer', reply_token: staleReply }, false);
  assert.doesNotMatch(JSON.stringify(sends), /Private &lt;b|Private <b>|Suggested text/);
  assert.equal((await folder('drafts')).rows.length, 0);
  await sql("INSERT INTO suppressions VALUES ('*','recipient@example.test','bounce',NULL,1)").run();
  await submit(compose, { ...fields, compose_token: token(await page(compose), 'compose_token'), intent: 'send' }, false);
  assert.equal(sends.length, 2);

  await DB.batch(Array.from({ length: 60 }, (_, i) =>
    sql(`INSERT INTO inbound_messages(id,product_id,thread_id,to_address,mailbox,from_email,subject,size,r2_key,received_at)
      VALUES (?,'one','thread','help@one.example','help','sender@example.test','Older',5,'missing',?)`, 'old-' + i, i)));
  assert.equal((await folder('inbox')).hasMore, true);
  assert.equal((await folder('inbox', '&page=2')).rows.length, 12);
  await sql("DELETE FROM products WHERE id='one'").run();
  for (const table of ['inbox_drafts','inbox_notes','inbox_labels','inbox_sent','inbox_search','inbox_snippets']) {
    assert.equal(await sql('SELECT count(*) AS n FROM ' + table).first('n'), 0);
  }
  console.log('Passed inbox triage, search, pagination, AI review, drafts, saved text, SES sends, attachments, isolation and cleanup.');
} finally {
  globalThis.fetch = originalFetch;
  await platform.dispose();
  await rm(temp, { recursive: true, force: true });
}
