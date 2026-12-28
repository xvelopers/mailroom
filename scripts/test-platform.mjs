import assert from 'node:assert/strict';
import { createHash, createHmac } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { getPlatformProxy } from 'wrangler';
import { migrate } from './test-migrations.mjs';

const dir = await mkdtemp(path.join(tmpdir(), 'mailroom-platform-'));
const empty = path.join(dir, 'empty.env');
await writeFile(empty, '');
const platform = await getPlatformProxy({ persist: false, remoteBindings: false, envFiles: [empty] });
const realFetch = globalThis.fetch;
try {
  const { DB } = platform.env;
  await migrate(DB);
  const sql = (q, ...values) => DB.prepare(q).bind(...values);
  const output = path.join(dir, 'app.mjs');
  await build({
    stdin: {
      contents: `export {default as worker} from './src/index'; export {processWebhooks} from './src/services/integrations';
      export {isSubscribed} from './src/services/contacts';
      export {deliver,prepareEngagement} from './src/services/delivery';
      export {teamAccess,authorizeTeam} from './src/services/access';`,
      resolveDir: process.cwd(),
    },
    outfile: output,
    bundle: true,
    platform: 'node',
    format: 'esm',
    banner: { js: "import {createRequire} from 'node:module'; const require=createRequire(import.meta.url);" },
  });
  const { worker, processWebhooks, teamAccess, authorizeTeam, isSubscribed, deliver, prepareEngagement } = await import(
    pathToFileURL(output)
  );
  const origin = 'https://mail.example.test',
    secret = 'whsec_local',
    signing = 's'.repeat(48);
  const env = {
    DB,
    APP_URL: origin,
    APP_SECRET: 'local-only',
    ALLOWED_EMAILS: 'admin@example.test',
    ADMIN_API_KEY: 'local-admin',
    RESEND_API_KEY: 'local-resend',
    MAILROOM_INTEGRATIONS: JSON.stringify({
      p: { url: 'https://demo.example/hooks', secret: signing, stripe: secret },
    }),
  };
  const hash = (v) => createHash('sha256').update(v).digest('hex');
  await DB.batch([
    sql(
      "INSERT INTO products(id,slug,name,domain,from_name,created_at,updated_at) VALUES ('p','example','Demo','demo.example','Demo',1,1)",
    ),
    sql("INSERT INTO topics(id,product_id,key,name,created_at) VALUES ('topic','p','news','News',1)"),
    sql(
      "INSERT INTO topics(id,product_id,key,name,default_subscribed,created_at) VALUES ('other','p','promo','Offers',1,1)",
    ),
    sql(
      "INSERT INTO templates(id,product_id,key,name,stream,created_at,updated_at) VALUES ('login','p','code','Login','auth',1,1)",
    ),
    sql(
      "INSERT INTO template_variants(id,template_id,locale,subject,text,updated_at) VALUES ('code','login','en','Code','Code',1)",
    ),
    sql("INSERT INTO suppressions(product_id,email,reason,created_at) VALUES ('p','blocked@example.test','bounce',1)"),
    sql(
      "INSERT INTO event_types(id,product_id,name,created_at,updated_at) VALUES ('stripe','p','stripe.invoice.paid',1,1)",
    ),
    sql(
      "INSERT INTO contacts(id,product_id,external_id,email,created_at,updated_at) VALUES ('user','p','buyer','customer@example.test',1,1)",
    ),
    sql(
      "INSERT INTO sessions(id_hash,email,expires_at,created_at,product_id) VALUES (?,'admin@example.test',?,1,NULL)",
      hash('session'),
      Date.now() + 600000,
    ),
    ...['test', 'read', 'full', 'send'].map((scope) =>
      sql(
        "INSERT INTO api_keys(id,product_id,name,prefix,key_hash,created_at,scope) VALUES (?,'p','Demo','key',?,1,?)",
        scope,
        hash(scope),
        scope,
      ),
    ),
  ]);
  let hookStatus = 503;
  const messages = [],
    hooks = [];
  globalThis.fetch = async (url, options) => {
    if (url === 'https://demo.example/hooks') {
      const expected = createHmac('sha256', signing)
        .update(options.headers['Mailroom-Timestamp'] + '.' + options.body)
        .digest('base64url');
      assert.equal(options.headers['Mailroom-Signature'], expected);
      hooks.push(JSON.parse(options.body));
      return new Response('', { status: hookStatus });
    }
    assert.equal(url, 'https://api.resend.com/emails');
    messages.push(JSON.parse(options.body));
    return Response.json({ id: 'local-' + messages.length });
  };
  const req = async (route, body, key = 'full', headers = {}) => {
    const tasks = [];
    const form = body instanceof URLSearchParams;
    const r = await worker.fetch(
      new Request(origin + route, {
        method: body !== undefined ? 'POST' : 'GET',
        headers: {
          origin,
          authorization: 'Bearer ' + key,
          cookie: 'mr_session=session',
          ...(!form && body !== undefined && { 'Content-Type': 'application/json' }),
          ...headers,
        },
        body: form ? body : JSON.stringify(body),
      }),
      env,
      { waitUntil: (task) => tasks.push(task) },
    );
    await Promise.all(tasks);
    return r;
  };
  const post = (route, fields) => req(route, new URLSearchParams(fields));
  const base = '/p/example';
  env.ASSETS = { fetch: async url => {
    assert.equal(url.pathname, '/assets/guides/start.json');
    return Response.json({ title: 'Integration guide', headings: [{ id: 'connect', text: 'Connect', level: 2 }],
      html: '<h2 id="connect">Connect</h2>' });
  } };
  const doc = await req('/docs/start');
  assert.equal(doc.status, 200);
  assert.match(await doc.text(), /aria-label="Documentation"/);
  const projectDoc = await req(base + '/docs/start', undefined, 'full', { Accept: 'application/vnd.mailroom.dashboard+json' });
  assert.equal(projectDoc.status, 200);
  const { shell, html } = await projectDoc.json();
  assert.equal(shell.guide, 'start');
  assert.equal(shell.workspace.slug, 'example');
  assert.match(html, /href="\/p\/example\/docs\/platform"/);
  assert.match(html, /href="#connect"/);
  assert.equal((await req('/docs/not-a-guide')).status, 404);
  assert.equal((await post(base + '/team', { email: 'agent@example.test', role: 'support' })).status, 302);
  assert.deepEqual(await teamAccess(env, 'agent@example.test', 'example'), { productId: 'p', role: 'support' });
  assert.equal(await teamAccess(env, 'agent@example.test', 'another'), null);
  const access = (role, method, route) =>
    authorizeTeam({
      env,
      get: (key) => (key === 'role' ? role : 'p'),
      req: { path: route, method, query: () => undefined },
      text: (_, code) => code,
    });
  for (const role of ['support', 'viewer', 'editor']) {
    assert.equal(await access(role, 'GET', base + '/docs/start'), undefined);
    assert.equal(await access(role, 'GET', '/p/other/docs/start'), 403);
    assert.equal(await access(role, 'POST', base + '/docs/start'), 403);
  }
  assert.equal(await access('support', 'POST', base + '/inbox/abc/reply'), undefined);
  assert.equal(await access('support', 'POST', base + '/keys'), 403);
  assert.equal(await access('support', 'GET', base + '/inbox/delivery'), 403);
  assert.equal(await access('viewer', 'POST', base + '/campaigns'), 403);
  assert.equal(await access('editor', 'GET', base + '/inbox'), 403);
  assert.equal(await access('editor', 'GET', base + '/integrations'), 403);
  assert.equal((await post(base + '/team', { email: 'agent@example.test', role: 'remove' })).status, 302);
  assert.equal(await teamAccess(env, 'agent@example.test'), null);
  assert.equal(
    (
      await post(base + '/integrations', {
        site: 'https://demo.example',
        topic: 'news',
        chat: 'on',
        provider: 'resend',
        webhook: 'on',
        stripe: 'on',
      })
    ).status,
    302,
  );
  const email = {
    to: ['customer@example.test'],
    from: 'Demo <hi@auth.demo.example>',
    subject: 'Test',
    html: '<p>Test body</p>',
  };
  const testKey = await (
    await req('/v1/products/example/keys', { name: 'Limited', scope: 'read' }, 'local-admin')
  ).json();
  assert.equal((await (await req('/v1/whoami', undefined, testKey.key)).json()).scope, 'read');
  assert.equal((await req('/v1/products/example/keys', { scope: 'invalid' }, 'local-admin')).status, 400);
  assert.equal((await req('/v1/emails', { ...email, to: 'blocked@example.test' }, 'test')).status, 200);
  assert.equal((await req('/v1/emails', { ...email, to: 'blocked@example.test' }, 'send')).status, 422);
  const preview = await req(
    '/v1/send',
    { template: 'code', to: 'blocked@example.test', user: { id: 'no-persist' } },
    'test',
  );
  assert.equal((await preview.json()).status, 'simulated');
  assert.equal(await sql("SELECT COUNT(*) AS n FROM contacts WHERE external_id='no-persist'").first('n'), 0);
  assert.equal(await sql('SELECT COUNT(*) AS n FROM outbound_hooks').first('n'), 0);
  const project = await sql("SELECT * FROM products WHERE id='p'").first();
  await assert.rejects(deliver({ ...env, RESEND_API_KEY: '' }, project, email), /Resend API key is missing/);
  assert.equal((await req('/v1/emails', email, 'read')).status, 403);
  assert.equal((await req('/v1/contacts/buyer', undefined, 'send')).status, 403);
  assert.equal((await req('/v1/emails', email, 'test', { 'x-mailroom-product': 'other' })).status, 403);
  assert.equal((await req('/v1/emails', { ...email, from: 'bad@other.example' }, 'test')).status, 422);
  assert.equal((await (await req('/v1/emails', email, 'test', { 'idempotency-key': 'my-receipt' })).json()).test, true);
  assert.equal(
    (await (await req('/v1/events', { event: 'stripe.invoice.paid', user: { id: 'buyer' } }, 'test')).json()).simulated,
    true,
  );
  assert.equal(await sql('SELECT count(*) n FROM events').first('n'), 0);
  assert.equal(messages.length, 0);
  const tools = await (await req('/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/list' }, 'read')).json();
  assert.ok(tools.result.tools.find((t) => t.name === 'verify_project').annotations.readOnlyHint);
  const mismatch = await req(
    '/mcp',
    { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'verify_project', arguments: {} } },
    'send',
    { 'x-mailroom-product': 'other' },
  );
  assert.equal((await mismatch.json()).result.isError, true);
  assert.ok(!tools.result.tools.some((t) => t.name === 'send_event'));
  const invoke = (product) =>
    req(
      '/mcp',
      { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'verify_project', arguments: { product } } },
      'send',
    ).then((r) => r.json());
  assert.equal((await invoke('other')).result.isError, true);
  assert.equal(JSON.parse((await invoke('example')).result.content[0].text).scope, 'send');
  for (let i = 0; i < 2; i++)
    assert.equal((await req('/v1/emails', email, 'send', { 'idempotency-key': 'my-receipt' })).status, 200);
  assert.equal(messages.length, 1);
  await Promise.all([processWebhooks(env), processWebhooks(env)]);
  assert.equal(hooks.length, 1);
  assert.equal(hooks[0].type, 'message.sent');
  assert.ok(!JSON.stringify(hooks).includes('customer'));
  await sql('UPDATE outbound_hooks SET due_at=0').run();
  hookStatus = 200;
  await processWebhooks(env);
  assert.equal(hooks.length, 2);
  assert.equal(hooks[0].id, hooks[1].id);
  assert.equal(await sql('SELECT result FROM outbound_hooks').first('result'), 'delivered');
  const event = {
    id: 'evt_1',
    type: 'invoice.paid',
    data: { object: { metadata: { mailroom_user_id: 'buyer' }, amount_paid: 3999, currency: 'eur' } },
  };
  const ts = Math.floor(Date.now() / 1000);
  const sig = createHmac('sha256', secret)
    .update(ts + '.' + JSON.stringify(event))
    .digest('hex');
  const stripe = '/billing/example/stripe';
  assert.equal((await req(stripe, event)).status, 400);
  const wrongBuyer = { ...event, data: { object: { ...event.data.object, customer_email: 'someone@example.test' } } };
  const invalidClaim = createHmac('sha256', secret)
    .update(ts + '.' + JSON.stringify(wrongBuyer))
    .digest('hex');
  assert.equal(
    (await req(stripe, wrongBuyer, 'full', { 'stripe-signature': 't=' + ts + ',v1=' + invalidClaim })).status,
    422,
  );
  for (let i = 0; i < 2; i++)
    assert.equal((await req(stripe, event, 'full', { 'stripe-signature': 't=' + ts + ',v1=' + sig })).status, 200);
  assert.equal(await sql("SELECT count(*) n FROM events WHERE name='stripe.invoice.paid'").first('n'), 1);
  assert.equal((await post('/embed/example/signup', { email: 'new@example.test' })).status, 200);
  assert.equal(messages.length, 2);
  const confirm = new URL(messages.at(-1).text.match(/https:\/\/[^\s]+/)[0]).pathname;
  assert.equal((await req(confirm)).status, 200);
  assert.equal(await sql("SELECT count(*) n FROM contacts WHERE email='new@example.test'").first('n'), 0);
  assert.equal((await post(confirm, {})).status, 200);
  assert.equal((await post(confirm, {})).status, 410);
  assert.equal(await sql('SELECT subscribed FROM contact_topics').first('subscribed'), 1);
  const subscriber = await sql("SELECT * FROM contacts WHERE email='new@example.test'").first();
  assert.equal(await isSubscribed(env, subscriber, 'news'), true);
  assert.equal(await isSubscribed(env, subscriber, 'promo'), false);
  assert.equal(await isSubscribed(env, subscriber, null), false);
  await sql(
    "INSERT INTO messages(id,product_id,stream,to_email,from_email,status,created_at,updated_at) VALUES ('tracked','p','updates','a@example.test','b@example.test','sent',1,1)",
  ).run();
  const content =
    '<a href="https://demo.example/news">News</a><a href="https://demo.example/account?token=abc">Private</a>';
  assert.equal(await prepareEngagement(env, project, 'tracked', content, undefined, []), content);
  const linked = await prepareEngagement(env, project, 'tracked', content, true, []);
  assert.ok(linked.includes('https://demo.example/account?token=abc'));
  const [click, pixel] = [...linked.matchAll(/\/engage\/[^"]+/g)].map((m) => m[0]);
  assert.equal((await req(click)).headers.get('location'), 'https://demo.example/news');
  assert.equal((await req(pixel)).headers.get('content-type'), 'image/gif');
  const before = await sql("SELECT * FROM message_engagement WHERE message_id='tracked'").first();
  assert.ok(before.opened_at && before.clicked_at);
  await req(click);
  assert.deepEqual(await sql("SELECT * FROM message_engagement WHERE message_id='tracked'").first(), before);
  const start = await (await post('/embed/example/chat', { name: 'Guest', message: 'Question' })).json();
  assert.equal(start.messages[0].body, 'Question');
  assert.equal((await post('/embed/example/chat', { thread: start.thread, token: 'incorrect' })).status, 404);
  assert.equal((await post(base + '/chat', { thread: start.thread, body: 'Answer' })).status, 303);
  const answer = await (
    await post('/embed/example/chat', { thread: start.thread, token: start.token, after: start.messages[0].id })
  ).json();
  assert.equal(answer.messages[0].body, 'Answer');
  assert.ok(!JSON.stringify(answer).includes('admin@example.test'));
  console.log(
    'Passed team access, scoped API and MCP keys, simulation, Resend, signed retries, billing deduplication, double opt-in and chat checks.',
  );
} finally {
  globalThis.fetch = realFetch;
  await platform.dispose();
  await rm(dir, { recursive: true, force: true });
}
