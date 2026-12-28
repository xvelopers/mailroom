import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { getPlatformProxy } from 'wrangler';
import { migrate } from './test-migrations.mjs';
import { Mailroom } from '../sdk/index.ts';

// All database state is disposable. Simulate SES responses, including a failed send.
const dir = await mkdtemp(path.join(tmpdir(), 'mailroom-automation-'));
const emptyEnv = path.join(dir, 'test.env');
await writeFile(emptyEnv, '');
const platform = await getPlatformProxy({ persist: false, remoteBindings: false, envFiles: [emptyEnv] });
const originalFetch = globalThis.fetch;
try {
  const { DB } = platform.env;
  const sql = (query, ...values) => DB.prepare(query).bind(...values);
  await migrate(DB);
  const outfile = path.join(dir, 'automation.mjs');
  await build({
    stdin: { contents: `
      export * from './src/services/sequences';
      export * from './src/services/flow-triggers';
      export * from './src/dashboard/flow-tree';
      export { upsertEventType, deleteEventType } from './src/services/events';
      export { requireProduct } from './src/services/products';
      export { upsertTemplate, deleteTemplate } from './src/services/templates';
      export { default as worker } from './src/index';
    `, resolveDir: process.cwd() },
    outfile, bundle: true, platform: 'node', format: 'esm',
    banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
  });
  const service = await import(pathToFileURL(outfile));
  const env = {
    DB, APP_SECRET: 'test-secret', APP_URL: 'https://mailroom.example', ALLOWED_EMAILS: 'admin@example.test',
    AWS_ACCESS_KEY_ID: 'test-access', AWS_SECRET_ACCESS_KEY: 'test-secret', AWS_REGION: 'us-east-1',
  };
  const sent = [];
  let fail = false;
  globalThis.fetch = async (req) => {
    assert.equal(new URL(req.url).hostname, 'email.us-east-1.amazonaws.com');
    sent.push((await req.json()).Content.Simple.Subject.Data);
    if (fail) return Response.json({ message: 'Rejected' }, { status: 400 });
    return Response.json({ MessageId: 'ses-' + sent.length });
  };
  for (const id of ['one', 'two']) {
    await sql('INSERT INTO products(id,slug,name,domain,from_name,created_at,updated_at) VALUES (?,?,?,?,?,1,1)',
      id, id, id, id + '.example', id).run();
    for (const name of ['signup', 'purchase', 'upgrade', 'cancel', 'ready', 'retry', 'linear', 'again']) {
      await service.upsertEventType(env, id, name, {});
    }
  }
  const product = await service.requireProduct(env, 'one');
  const other = await service.requireProduct(env, 'two');
  for (const key of ['premium', 'welcome', 'reminder', 'followup', 'login']) {
    await service.upsertTemplate(env, product, key, {
      stream: key === 'login' ? 'auth' : 'updates', variants: [{ subject: key, text: key }],
    });
  }
  const save = (key, body) => service.upsertSequence(env, product, key, body);
  const track = (id, event, attributes = {}, properties = {}, p = product) =>
    service.trackEvent(env, p, { user: { id, email: id + '@example.test', attributes }, event, properties });
  const enrollment = (id) => sql('SELECT * FROM enrollments WHERE id=?', id).first();
  const due = () => service.processDue(env);
  const condition = { source: 'contact', field: 'plan', operator: 'equals', value: 'pro' };
  const flow = await save('onboard', {
    trigger_event: 'signup', exit_events: ['cancel'], goal_event: 'purchase',
    steps: [
      { condition, then: [{ template: 'premium' }], else: [
        { wait_for: { event: 'upgrade', timeout: '1d' },
          then: [{ template: 'welcome' }], else: [{ template: 'reminder' }] },
      ] },
      { template: 'followup', delay: '2d' },
    ],
  });
  assert.equal(flow.steps[0].else[0].wait_for.timeout, '1d');
  assert.equal(flow.goal.rate, null);
  for (const invalid of [
    { steps: [{ condition, then: [{ template: 'login' }] }] },
    { steps: [{ wait_for: { event: 'unknown', timeout: '5m' } }] },
    { steps: [{ wait_for: { event: 'cancel', timeout: '5m' } }] },
    { steps: [{ wait_for: { event: 'upgrade', timeout: 0 } }] },
    { steps: [flow.steps[1], flow.steps[1]] },
    { steps: [{ condition: { ...condition, operator: 'unsupported' } }] },
    { goal_event: 'undeclared' },
  ]) await assert.rejects(save('onboard', invalid), (e) => e.status === 400);
  for (const event of ['purchase', 'upgrade']) {
    await assert.rejects(service.deleteEventType(env, 'one', event), { code: 'event_in_use' });
  }
  const pro = (await track('pro', 'signup', { plan: 'pro' })).sequences[0].enrollment_id;
  await Promise.all([due(), due()]);
  assert.deepEqual(sent, ['premium']);
  assert.equal((await enrollment(pro)).last_step_id, flow.steps[0].then[0].id);
  const free = (await track('free', 'signup')).sequences[0].enrollment_id;
  await due();
  const waiting = await enrollment(free);
  assert.equal(waiting.waiting_event, 'upgrade');
  assert.equal(waiting.next_run_at, waiting.enrolled_at + 86_400_000);
  assert.deepEqual((await track('free', 'upgrade', {}, {}, other)).resumed, []);
  await save('onboard', { steps: flow.steps });
  assert.equal((await enrollment(free)).next_run_at, waiting.next_run_at);
  assert.deepEqual((await track('free', 'upgrade')).resumed, ['onboard']);
  await due();
  assert.deepEqual(sent, ['premium', 'welcome']);
  assert.equal((await enrollment(free)).last_step_id, flow.steps[0].else[0].then[0].id);

  // Move the entire window into the past. A late event must follow the timeout branch.
  const late = (await track('late', 'signup')).sequences[0].enrollment_id;
  await due();
  await sql('UPDATE enrollments SET advanced_at=?, next_run_at=1 WHERE id=?', Date.now() - 90_000_000, late).run();
  assert.deepEqual((await track('late', 'upgrade')).resumed, []);
  await due();
  assert.equal(sent.at(-1), 'reminder');
  const stopped = (await track('stopped', 'signup')).sequences[0].enrollment_id;
  await due();
  await track('stopped', 'cancel');
  await track('stopped', 'upgrade');
  assert.equal((await enrollment(stopped)).status, 'exited');

  // Both paths rejoin, and one conversion can still occur after the last email.
  await sql("UPDATE enrollments SET next_run_at=1 WHERE status='active'").run();
  await due();
  assert.deepEqual(sent.slice(-3), ['followup', 'followup', 'followup']);
  await track('free', 'purchase');
  await track('free', 'purchase');
  await track('pro', 'purchase', {}, {}, other);
  await sql('UPDATE enrollments SET enrolled_at=1 WHERE id=?', pro).run();
  await track('pro', 'purchase');
  const report = await save('onboard', { name: 'Updated' });
  assert.deepEqual(report.goal, { event: 'purchase', window_days: 30, enrolled: 4, converted: 1, rate: 0.25 });
  assert.equal((await save('onboard', { goal_event: 'ready' })).goal.enrolled, 0);

  // The chosen path survives a failed send, changed attributes and a flow edit.
  const retry = await save('retry', { trigger_event: 'retry', steps: [
    { condition, then: [{ template: 'premium' }], else: [{ template: 'welcome' }] },
  ] });
  const failed = (await track('retry', 'retry', { plan: 'pro' })).sequences[0].enrollment_id;
  fail = true;
  await due();
  fail = false;
  const retryAt = (await enrollment(failed)).next_run_at;
  await track('retry', 'ready', { plan: 'free' });
  await save('retry', { steps: [...retry.steps, { template: 'followup', delay: '2d' }] });
  assert.equal((await enrollment(failed)).next_run_at, retryAt);
  await sql('UPDATE enrollments SET next_run_at=1 WHERE id=?', failed).run();
  await due();
  assert.deepEqual(sent.slice(-2), ['premium', 'premium']);

  // A triggering event and a previously consumed event cannot satisfy a new wait.
  await save('chain', { trigger_event: 'again', steps: [
    { wait_for: { event: 'again', timeout: '1h' }, then: [
      { wait_for: { event: 'again', timeout: '1h' }, then: [
        { condition: { source: 'event', field: 'score', operator: 'gt', value: 3 }, then: [{ template: 'welcome' }] },
      ] },
    ] },
  ] });
  const chain = (await track('chained', 'again', {}, { score: 4 })).sequences[0].enrollment_id;
  await due();
  assert.equal((await enrollment(chain)).waiting_event, 'again');
  await track('chained', 'again');
  await due();
  assert.equal((await enrollment(chain)).waiting_event, 'again');
  await track('chained', 'again');
  await due();
  assert.equal((await enrollment(chain)).status, 'completed');
  assert.equal(sent.at(-1), 'welcome');

  // Legacy linear sequences keep their cursor when steps move and new emails are appended.
  const linear = await save('legacy', { trigger_event: 'linear', resume_completed: true, steps: [
    { delay: 0, template: 'welcome' }, { delay: 0, template: 'premium' },
  ] });
  const run = (await track('linear', 'linear')).sequences[0].enrollment_id;
  await due();
  await due();
  assert.equal((await enrollment(run)).status, 'completed');
  const before = sent.length;
  await save('legacy', { steps: [...linear.steps.reverse(), { template: 'followup' }] });
  await due();
  assert.deepEqual(sent.slice(before), ['followup']);

  // Exercise the standalone SDK and the actual dashboard editor against this worker.
  const hash = (value) => createHash('sha256').update(value).digest('hex');
  await sql('INSERT INTO api_keys(id,product_id,name,prefix,key_hash,created_at) VALUES (?,?,?,?,?,1)',
    'demo', product.id, 'demo', 'demo', hash('demo')).run();
  const client = new Mailroom({
    baseUrl: env.APP_URL, apiKey: 'demo', product: product.slug,
    fetch: async (url, init) => {
      const tasks = [];
      const response = await service.worker.fetch(new Request(url, init), env, { waitUntil: (task) => tasks.push(task) });
      await Promise.all(tasks);
      return response;
    },
  });
  assert.equal((await client.whoami()).product.slug, product.slug);
  const draft = await client.putSequence('draft', {
    status: 'paused', trigger_event: 'ready', goal_event: 'upgrade', steps: [{
      condition, then: [{ template: 'welcome' }], else: [{ wait_for: { event: 'again', timeout: '3h' } }],
    }],
  });
  assert.equal(draft.steps[0].else[0].wait_for.timeout, '3h');
  await sql('INSERT INTO sessions VALUES (?,?,?,?,?)', hash('admin'), 'admin@example.test', Date.now() + 60_000, Date.now(), null).run();
  const dashboard = (fields) => service.worker.fetch(new Request(env.APP_URL + '/p/one/sequences/draft', {
    headers: { origin: env.APP_URL, cookie: 'mr_session=admin', accept: 'application/vnd.mailroom.dashboard+json' },
    ...(fields && { method: 'POST', body: new URLSearchParams(fields) }),
  }), env);
  const response = await dashboard();
  assert.equal(response.status, 200);
  const { html, shell } = await response.json();
  assert.ok(shell.detailHeader.flowId);
  assert.equal(shell.detailHeader.title, draft.name);
  assert.match(html, /class="flow-workspace"/);
  assert.doesNotMatch(html, /id="sequence-name"|Flow view|Flow builder/);
  assert.match(html, /Flow settings/);
  assert.match(html, /Activity/);
  // Hidden trigger controls still belong to the same save form as the general settings.
  assert.match(html, /data-trigger-settings="" hidden=""[^>]*>[\s\S]*?id="sequence-trigger"/);
  assert.equal(html.match(/name="trigger_event"/g)?.length, 1);
  assert.match(html, /form="seq-form" name="trigger_event" value="ready"/);
  assert.match(html, /name="exit_events"/);
  assert.match(html, /name="goal_event"/);
  const props = JSON.parse(html.match(/data-sequence-flow="([^"]+)"/)[1].replaceAll('&quot;', '"'));
  assert.equal(props.goal.event, draft.goal.event);
  assert.deepEqual(props.steps, draft.steps);
  const form = {
    name: 'Updated draft', revision: draft.updated_at, trigger_event: 'ready', goal_event: 'purchase',
    flow_steps: JSON.stringify(draft.steps), entry: 'once', after: 'none',
  };
  assert.match((await dashboard(form)).headers.get('location'), /[?&]ok=/);
  const updated = await client.getSequence('draft');
  assert.equal(updated.name, 'Updated draft');
  assert.equal(updated.goal.event, 'purchase');
  assert.deepEqual(updated.steps, draft.steps);
  assert.match((await dashboard(form)).headers.get('location'), /[?&]err=/);

  // Reusing a template key for authentication cannot turn a scheduled update
  // into an auth email that bypasses marketing preferences.
  await service.upsertEventType(env, product.id, 'reuse', {});
  await service.upsertTemplate(env, product, 'reused', {
    stream: 'updates', variants: [{ subject: 'Originally updates', text: 'Updates' }],
  });
  await save('reuse', { trigger_event: 'reuse', steps: [{ template: 'reused' }] });
  const active = await track('active', 'reuse');
  const optedOut = await track('opted-out', 'reuse');
  await sql('UPDATE contacts SET unsubscribed_all=1 WHERE id=?', optedOut.contact_id).run();
  await service.upsertTemplate(env, product, 'reused', { stream: 'auth' });
  const beforeReuse = sent.length;
  await due();
  for (const result of [active, optedOut]) {
    const row = await enrollment(result.sequences[0].enrollment_id);
    assert.equal(row.status, 'exited');
    assert.match(row.exit_reason, /updates stream/);
    assert.equal(row.next_run_at, null);
    assert.equal(row.lease_until, null);
  }
  assert.equal(sent.length, beforeReuse);

  // Real dashboard tests honor existing permissions and never create contacts.
  const testSend = async (key, address, expected) => {
    const response = await service.worker.fetch(new Request(env.APP_URL + '/p/one/templates/' + key + '/test', {
      method: 'POST', headers: { origin: env.APP_URL, cookie: 'mr_session=admin' },
      body: new URLSearchParams({ test_to: address, orig_locale: 'en', orig_variant: 'default' }),
    }), env);
    assert.equal(response.status, 302);
    const location = new URL(response.headers.get('location'), env.APP_URL);
    assert.ok(location.searchParams.has(expected), location.href);
  };
  await testSend('login', 'test-auth@example.test', 'ok');
  await testSend('welcome', 'test-update@example.test', 'ok');
  assert.deepEqual(sent.slice(beforeReuse), ['login', 'welcome']);
  await testSend('welcome', 'OPTED-OUT@example.test', 'err');
  await sql("INSERT INTO suppressions VALUES ('one','test-blocked@example.test','manual',NULL,1)").run();
  await testSend('welcome', 'test-blocked@example.test', 'err');
  await service.upsertTemplate(env, product, 'topic', {
    stream: 'updates', topic: 'news', variants: [{ subject: 'News', text: 'News' }],
  });
  await sql("UPDATE topics SET default_subscribed=0 WHERE product_id='one' AND key='news'").run();
  await testSend('topic', 'test-topic@example.test', 'err');
  assert.equal(sent.length, beforeReuse + 2);
  assert.equal(await sql("SELECT COUNT(*) AS n FROM contacts WHERE email LIKE 'test-%'").first('n'), 0);
  assert.equal(await sql("SELECT COUNT(*) AS n FROM messages WHERE to_email LIKE 'test-%' AND contact_id IS NOT NULL").first('n'), 0);
  // Dashboard and graph operations use the same validated tree as the API.
  const flowRoot = '/p/one/sequences';
  const createFlow = (fields) => service.worker.fetch(new Request(env.APP_URL + flowRoot, {
    headers: { origin: env.APP_URL, cookie: 'mr_session=admin' },
    method: 'POST', body: new URLSearchParams(fields),
  }), env);
  const started = await createFlow({ key: 'inline', trigger_event: 'account.ready', declare_event: 'account.ready',
    preset: 'followup', mail: 'welcome', second: 'reminder' });
  assert.match(started.headers.get('location'), /inline\?ok=/);
  const savedFlow = await client.getSequence('inline');
  assert.equal(savedFlow.status, 'paused');
  assert.equal(savedFlow.steps.length, 2);
  assert.equal(savedFlow.steps[1].delay, '2d');
  // Dashboard keys are suggestions until creation. A later name change must not change the key.
  const createResource = async (path, fields, project = 'one') => {
    const response = await service.worker.fetch(new Request(env.APP_URL + '/p/' + project + '/' + path, {
      headers: { origin: env.APP_URL, cookie: 'mr_session=admin' },
      method: 'POST', body: new URLSearchParams(fields),
    }), env);
    assert.equal(response.status, 302);
    return response.headers.get('location');
  };
  const makeTemplate = (name, key = '', project) => createResource('templates', { name, key, stream: 'updates' }, project);
  assert.match(await createResource('templates', { name: 'Course alerts', topic: '@new', topic_name: 'Exam alerts' }), /templates\/course-alerts$/);
  assert.equal(await sql("SELECT topic FROM templates WHERE key='course-alerts' AND product_id='one'").first('topic'), 'exam-alerts');
  assert.equal(await sql("SELECT name FROM topics WHERE key='exam-alerts' AND product_id='one'").first('name'), 'Exam alerts');
  const inline = () => createResource('templates', { name: 'Weekly digest', topic: '@new', topic_name: 'Study tips' });
  const digests = await Promise.all([inline(), inline()]);
  assert.equal(new Set(digests).size, 2);
  assert.equal(await sql("SELECT count(*) FROM topics WHERE key GLOB 'study-tips*' AND product_id='one'").first('count(*)'), 2);
  assert.equal(await sql("SELECT count(DISTINCT topic) AS n FROM templates WHERE key GLOB 'weekly-digest*' AND product_id='one'").first('n'), 2);
  assert.match(await makeTemplate('Welcome'), /templates\/welcome-2$/);
  assert.match(await makeTemplate('Welcome'), /templates\/welcome-3$/);
  assert.match(await makeTemplate('Welcome override', 'welcome'), /templates\?err=/);
  assert.match(await makeTemplate('Welcome', '', 'two'), /templates\/welcome$/);
  assert.match(await makeTemplate('Déjà vu!'), /templates\/deja-vu$/);
  assert.match(await makeTemplate('مرحبا'), /templates\/template$/);
  assert.match(await makeTemplate('Explicit key', 'my.custom_key'), /templates\/my.custom_key$/);
  assert.match(await makeTemplate('Invalid', 'bad key'), /templates\?err=/);
  const large = 'a'.repeat(140);
  assert.equal((await makeTemplate(large)).split('/').pop(), large.slice(0,100));
  assert.equal((await makeTemplate(large)).split('/').pop(), large.slice(0,98) + '-2');
  const flowLinks = await Promise.all([1, 2].map(() => createResource('sequences', { name: 'Customer onboarding', trigger_event: '@manual' })));
  assert.deepEqual(flowLinks.map(url => url.split('?')[0].split('/').pop()).sort(), ['customer-onboarding', 'customer-onboarding-2']);
  assert.match(await createResource('sequences', { name: 'Overwrite', key: 'inline', trigger_event: '@manual' }), /sequences\?err=/);
  assert.equal((await client.getSequence('inline')).trigger_event, 'account.ready');
  assert.match(await createResource('topics', { name: 'Course news', default_subscribed: '0' }), /topics\?ok=/);
  assert.match(await createResource('topics', { name: 'Course news' }), /topics\?ok=/);
  const topic = await sql("SELECT * FROM topics WHERE product_id='one' AND key='course-news'").first();
  assert.ok(await sql("SELECT 1 FROM topics WHERE product_id='one' AND key='course-news-2'").first());
  assert.match(await createResource('topics', { name: 'Overwrite', key: 'course-news' }), /topics\?err=/);
  assert.equal(await sql('SELECT default_subscribed FROM topics WHERE id=?', topic.id).first('default_subscribed'), 0);
  assert.match(await createResource('topics', { name: 'New name', topic_id: topic.id, key: 'different' }), /topics\?ok=/);
  assert.equal(await sql("SELECT name FROM topics WHERE product_id='one' AND key='course-news'").first('name'), 'New name');
  assert.match(await createResource('topics', { name: 'Other project', topic_id: topic.id }, 'two'), /topics\?err=/);
  console.log('Passed generated keys, duplicates, concurrent creates, custom keys and stable topic edits.');

  const resourceList = async path => {
    const response = await service.worker.fetch(new Request(env.APP_URL + '/p/one/' + path, {
      headers: { cookie: 'mr_session=admin', accept: 'application/vnd.mailroom.dashboard+json' },
    }), env);
    assert.equal(response.status, 200);
    const { html } = await response.json();
    assert.doesNotMatch(html, /data-detail-panes/);
    assert.match(html, /<header[^>]*>[\s\S]*?data-resource-sheet=[\s\S]*?<template><form[\s\S]*?<\/form><\/template>[\s\S]*?<\/header>/);
    return html;
  };
  for (const [path, name] of Object.entries({
    templates: 'template', sequences: 'flow', events: 'event', topics: 'topic', segments: 'segment', campaigns: 'campaign',
  })) {
    const html = await resourceList(path);
    assert.ok(html.includes('New ' + name), path);
  }
  const editing = await resourceList('topics?edit=course-news');
  assert.match(editing, /Edit topic/);
  assert.match(editing, /&quot;open&quot;:true/);
  assert.ok(editing.includes('name="topic_id" value="' + topic.id + '"'));
  console.log('Passed full-width resource lists, sheet creation forms and topic editing.');
  const source = [{ id: 'check', condition, then: [{ template: 'welcome', id: 'yes' }], else: [] }, { template: 'reminder', id: 'next' }];
  const root = { path: 'flow', index: 0 }, left = { path: 'flow-0-then', index: 0 }, right = { path: 'flow-0-else', index: 0 };
  assert.equal(service.canMove(source, root, left), false);
  assert.equal(service.canMove(source, left, right), true);
  const moved = service.spliceTree(source, left, right, source[0].then[0]);
  assert.equal(moved[0].else[0].id, 'yes');
  assert.equal(moved[0].then.length, 0);
  assert.equal(source[0].then.length, 1);
  assert.deepEqual(service.duplicateStep(moved[0]), { condition, then: [], else: [{ template: 'welcome' }] });
  // Verify native triggers, project isolation, no backfill and one-shot scheduling.
  const at = Date.now(), planned = at + 86400000;
  const native = trigger_event => ({ trigger_event, status: 'active', steps: [{ template: 'welcome' }] });
  const runs = key => sql(`SELECT count(*) n FROM enrollments e JOIN sequences s ON s.id=e.sequence_id
    WHERE s.product_id='one' AND s.key=?`, key).first('n');
  await sql("INSERT INTO audience_segments VALUES ('trial','one','Trials',?,?)", JSON.stringify({ attribute: 'plan', value: 'testing' }), at).run();
  await sql("INSERT INTO contacts(id,product_id,email,attributes,created_at,updated_at) VALUES ('first','one','first@example.test',?,?,?)",
    '{"plan":"testing"}', at, at).run();
  for (const [k, t] of Object.entries({ contact: '@created', changes: '@updated', subscribed: '@topic:news', manual: '@manual',
    joined: '@join:trial', left: '@leave:trial', schedule: '@date:trial:' + planned, opened: '@opened:welcome', clicked: '@clicked:welcome' })) {
    await save('flow-' + k, { ...native(t), entry: 'every_time' });
  }
  await assert.rejects(service.upsertSequence(env, other, 'invalid', native('@join:trial')), /existing segment/);
  await assert.rejects(save('invalid', native('@date:trial:100')), /future/);
  await assert.rejects(save('invalid', native('@unknown')), /valid flow/);
  await service.checkFlowSegments(env);
  assert.equal(await runs('flow-joined'), 0);
  await sql("INSERT INTO contacts(id,product_id,email,created_at,updated_at) VALUES ('second','one','second@example.test',?,?),('different','two','second@example.test',?,?)", at, at, at, at).run();
  assert.equal(await runs('flow-contact'), 1);
  for (let n = 0; n < 2; n++) {
    await sql("UPDATE contacts SET attributes=?, updated_at=? WHERE id='second'", '{"plan":"testing"}', Date.now()).run();
    await service.checkFlowSegments(env);
  }
  assert.equal(await runs('flow-changes'), 1);
  assert.equal(await runs('flow-joined'), 1);
  await sql("UPDATE contacts SET attributes='{}' WHERE id='first'").run();
  await service.checkFlowSegments(env);
  assert.equal(await runs('flow-left'), 1);
  assert.equal(await runs('flow-schedule'), 0);
  await service.checkFlowSegments(env, planned);
  await service.checkFlowSegments(env, planned + 1);
  assert.equal(await runs('flow-schedule'), 1);
  await sql("INSERT INTO contact_topics VALUES ('second','news',1,?)", at).run();
  await sql("UPDATE contact_topics SET subscribed=1 WHERE contact_id='second'").run();
  assert.equal(await runs('flow-subscribed'), 1);
  const manual = (await service.getSequence(env, product.id, 'flow-manual')).id;
  await service.enrollManually(env, product.id, manual, 'second@example.test');
  await assert.rejects(service.enrollManually(env, 'two', manual, 'second@example.test'), /No enrollment/);
  assert.equal(await runs('flow-manual'), 1);
  await sql("INSERT INTO messages(id,product_id,contact_id,stream,template_key,to_email,status,created_at,updated_at) VALUES ('clicked','one','second','updates','welcome','second@example.test','sent',1,1)").run();
  await sql("INSERT INTO message_engagement VALUES ('clicked','one',?,NULL)", at).run();
  await sql("UPDATE message_engagement SET clicked_at=?,opened_at=? WHERE message_id='clicked'", at, at).run();
  assert.equal(await runs('flow-opened'), 1);
  assert.equal(await runs('flow-clicked'), 1);
  const removeSegment = await service.worker.fetch(new Request(env.APP_URL + '/p/one/segments/delete', {
    headers: { origin: env.APP_URL, cookie: 'mr_session=admin' },
    method: 'POST', body: new URLSearchParams({ id: 'trial' }),
  }), env);
  assert.match(removeSegment.headers.get('location'), /segments\?err=/);
  assert.equal(await sql("SELECT count(*) FROM audience_segments WHERE id='trial'").first('count(*)'), 1);
  await save('tracked-source', native('@clicked:topic'));
  await assert.rejects(service.deleteTemplate(env, product.id, 'topic'), /tracked-source/);
  await sql("UPDATE contacts SET unsubscribed_all=1 WHERE id='second'").run();
  await assert.rejects(service.enrollManually(env, product.id, manual, 'second@example.test'), /No enrollment/);
  assert.equal(await runs('flow-manual'), 1);
  await save('flow-contact', { status: 'paused' });
  await sql("INSERT INTO contacts(id,product_id,email,created_at,updated_at) VALUES ('paused','one','paused@example.test',?,?)", at, at).run();
  assert.equal(await runs('flow-contact'), 1);
  console.log('Passed flow editor, starter presets, custom and built-in triggers, scheduled and manual enrollment checks.');
  console.log('Passed automation, goal attribution, enrollment edits, template stream and test recipient safety checks.');
} finally {
  globalThis.fetch = originalFetch;
  await platform.dispose();
  await rm(dir, { recursive: true, force: true });
}
