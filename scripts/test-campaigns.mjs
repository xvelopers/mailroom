import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { getPlatformProxy } from 'wrangler';
import { migrate } from './test-migrations.mjs';

const platform = await getPlatformProxy({ persist: false, remoteBindings: false });
const temp = await mkdtemp(path.join(tmpdir(), 'mailroom-campaigns-'));
const realFetch = globalThis.fetch;
try {
  const { DB } = platform.env;
  const sql = (query, ...values) => DB.prepare(query).bind(...values);
  await migrate(DB);
  const outfile = path.join(temp, 'mailroom.mjs');
  await build({
    stdin: {
      contents: "export { default } from './src/index'; export * from './src/services/campaigns'; export { importContacts } from './src/services/contactCsv';",
      resolveDir: process.cwd(), loader: 'ts',
    },
    outfile, bundle: true, platform: 'node', format: 'esm',
    banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
  });
  const { default: worker, processCampaigns, campaignMetrics, getCampaign, importContacts } = await import(pathToFileURL(outfile));
  const origin = 'https://mailroom.example';
  const env = {
    DB, APP_URL: origin, APP_SECRET: 'test-secret', ALLOWED_EMAILS: 'admin@example.test',
    AWS_ACCESS_KEY_ID: 'test', AWS_SECRET_ACCESS_KEY: 'test', AWS_REGION: 'us-east-1', SES_CONFIGURATION_SET: 'test',
  };
  const sent = [];
  let providerStatus = 200;
  globalThis.fetch = async request => {
    assert.equal(request.url, 'https://email.us-east-1.amazonaws.com/v2/email/outbound-emails');
    sent.push(await request.json());
    return Response.json(providerStatus === 200 ? { MessageId: 'ses-' + sent.length } : { message: 'Temporary provider problem' }, { status: providerStatus });
  };

  for (const id of ['one', 'two']) {
    await DB.batch([
      sql('INSERT INTO products(id,slug,name,domain,from_name,created_at,updated_at) VALUES (?,?,?,?,?,1,1)', id,id,id,id + '.example',id),
      sql('INSERT INTO sessions(id_hash,email,expires_at,created_at,product_id) VALUES (?,?,?,?,?)',
        createHash('sha256').update(id).digest('hex'), 'admin@example.test', Date.now() + 600000, Date.now(), id),
      sql("INSERT INTO event_types(id,product_id,name,created_at,updated_at) VALUES (?,?,'purchase',1,1)",id,id),
      sql("INSERT INTO topics(id,product_id,key,name,created_at) VALUES (?,?,'news','News',1)",id,id),
    ]);
  }
  await DB.batch([
    sql("INSERT INTO templates(id,product_id,key,name,stream,topic,created_at,updated_at) VALUES ('t','one','monthly','Monthly','updates','news',1,1)"),
    sql("INSERT INTO templates(id,product_id,key,name,stream,created_at,updated_at) VALUES ('auth','one','auth','Sign-in','auth',1,1)"),
    sql("INSERT INTO contacts(id,product_id,email,created_at,updated_at) VALUES ('other','two','private@example.test',1,1)"),
    ...['default','beta'].map(v => sql(`INSERT INTO template_variants(id,template_id,locale,variant,subject,html,updated_at)
      VALUES (?,'t','en',?,?,?,1)`,v,v,'Hello ' + v,'<p>Updates from {{ product.name }}</p><a href="https://one.example/news">News</a>')),
  ]);

  const request = (url, fields, session = 'one', site = origin) => worker.fetch(new Request(origin + url, {
    headers: { cookie: 'mr_session=' + session, origin: site, accept: 'application/vnd.mailroom.dashboard+json' },
    ...(fields && { method: 'POST', body: fields instanceof FormData ? fields : new URLSearchParams(fields) }),
  }), env);
  async function submit(url, fields, success = true) {
    const res = await request(url, fields);
    assert.equal(res.status, 302);
    const redirect = new URL(res.headers.get('location'), origin);
    assert.ok(redirect.searchParams.has(success ? 'ok' : 'err'), redirect.href);
    return redirect;
  }
  async function page(url) {
    const res = await request(url);
    assert.equal(res.status, 200);
    return (await res.json()).html;
  }

  const segments = '/p/one/segments';
  const campaigns = '/p/one/campaigns';
  const editor = '/p/one/templates/monthly';
  const copy = await page(editor + '?new=1&copy=default');
  assert.match(copy, /value="Hello default"/);
  assert.match(copy, /value="alternative"/);
  assert.match(copy, /data-info-label="Variant"/);
  const collision = { locale: 'en', variant: 'default', subject: 'Overwrite', text: 'Do not overwrite' };
  await submit(editor, collision, false);
  await submit(editor, { ...collision, orig_locale: 'en', orig_variant: 'beta' }, false);
  assert.equal(await DB.prepare("SELECT subject FROM template_variants WHERE id='default'").first('subject'), 'Hello default');
  assert.equal(await DB.prepare("SELECT subject FROM template_variants WHERE id='beta'").first('subject'), 'Hello beta');
  const upload = (body, ok = true) => {
    const data = new FormData();
    data.append('file', new Blob([body], { type: 'text/csv' }), 'contacts.csv');
    return submit(segments + '/import', data, ok);
  };
  const email = n => `user${n}@example.test`;
  const contact = n => sql("SELECT * FROM contacts WHERE product_id='one' AND email=?",email(n)).first();
  assert.equal((await request(segments, {}, 'one', 'https://elsewhere.example')).status, 403);
  assert.equal((await request(campaigns, null, 'two')).status, 403);
  assert.equal((await request(segments + '/contacts.csv', null, 'two')).status, 403);
  assert.equal((await request(campaigns, null, 'expired')).status, 302);
  await upload('email\r\n' + email(1) + '\r\nbad', false);
  await upload('email,plan\r\n' + email(1) + ',"free', false);
  await assert.rejects(importContacts(env, 'one', 'email,external_id\n' + email(1) + ',owner', false), /project managers/);
  assert.equal(await contact(1), null);
  await upload(['email,external_id,locale,plan,name,unsubscribed_all',
    ...Array.from({ length: 10 }, (_, n) => `${email(n)},${n === 9 ? '=9' : n},en,${n === 9 ? 'paid' : 'free'},"Last, ""First""\nLine",${n === 8 ? 1 : 0}`),
  ].join('\r\n'));
  assert.equal(JSON.parse((await contact(0)).attributes).name, 'Last, "First"\nLine');
  await upload('email,external_id,locale\nnew@example.test,new,en\n' + email(0) + ',other,en', false);
  assert.equal(await DB.prepare("SELECT COUNT(*) n FROM contacts WHERE product_id='one'").first('n'), 10);
  await upload('email,unsubscribed_all,city\n' + email(8) + ',0,Example');
  assert.equal((await contact(8)).unsubscribed_all, 1);
  assert.equal(JSON.parse((await contact(8)).attributes).plan, 'free');
  const csv = await (await request(segments + '/contacts.csv')).text();
  assert.match(csv, /"'=9"/);
  assert.doesNotMatch(csv, /private@example/);
  await upload(csv);
  assert.equal((await contact(9)).external_id, '=9');

  await submit(segments, { name: 'Unknown', event: 'missing' }, false);
  const saved = await submit(segments, { name: 'Free', locale: 'EN', attribute: 'plan', value: 'free' });
  const segment = saved.searchParams.get('id');
  const selected = await page(segments + '?id=' + segment);
  assert.match(selected, /user0@example/);
  assert.match(selected, /plan = free/);
  assert.match(selected, /data-info-label="Lookback window \(days\)"/);
  assert.ok(selected.includes(campaigns + '?segment=' + segment));
  const starter = await page(campaigns + '?segment=' + segment);
  assert.ok(starter.includes('name="segment" value="' + segment + '"'));
  const fromSegment = await page(campaigns + '/new?template=monthly&segment=' + segment);
  assert.ok(fromSegment.includes('value="' + segment + '" selected="">Free</option>'));
  assert.match(fromSegment, /data-info-label="Topic consent"/);
  assert.equal((await request(campaigns + '/new?template=monthly&segment=missing')).status, 404);
  assert.doesNotMatch(selected, /user9@example|private@example/);
  assert.doesNotMatch(await (await request(segments + '/contacts.csv?id=' + segment)).text(), /user9@example/);
  assert.match(await page(campaigns), /Monthly/);
  for (const path of ['/new','/new?template=','/new?template=%20']) {
    const res = await request(campaigns + path);
    assert.equal(res.status, 302);
    assert.equal(res.headers.get('location'), campaigns);
  }
  const compose = async (template = 'monthly') => {
    const html = await page(campaigns + '/new?template=' + template);
    assert.match(html, /Version B/);
    if (template === 'monthly') assert.match(html, /value="explicit" selected="">Only explicit opt-ins/);
    const nonce = html.match(/name="nonce" value="([^"]+)"/)?.[1];
    assert.ok(nonce);
    return nonce;
  };
  const details = { name: 'June', template: 'monthly', nonce: await compose(), consent: 'preferences',
    segment, a: 'default', b: 'beta', goal: 'purchase', track: '1' };
  const freshDraft = async data => (await submit(campaigns, { ...data, nonce: await compose(data.template) })).pathname;
  await submit(campaigns, { ...details, nonce: '' }, false);
  await submit(campaigns, { ...details, template: 'auth' }, false);
  await submit(campaigns, { ...details, b: 'default' }, false);
  await submit(campaigns, { ...details, segment: 'missing' }, false);
  await sql("INSERT INTO suppressions VALUES ('*',?,'bounce',NULL,1)", email(7)).run();
  const [created, duplicate] = await Promise.all([submit(campaigns, details), submit(campaigns, details)]);
  const draft = created.pathname;
  assert.equal(duplicate.pathname, draft);
  assert.equal(await DB.prepare('SELECT COUNT(*) n FROM campaigns').first('n'), 1);
  const id = draft.split('/').pop();
  const campaign = await getCampaign(env, 'one', id);
  const metrics = () => campaignMetrics(env, campaign);
  const status = () => sql('SELECT status FROM campaigns WHERE id=?', id).first('status');
  const tick = () => processCampaigns(env);
  assert.equal(await status(), 'draft');
  assert.equal(await tick(), 0);
  assert.deepEqual((await metrics()).map(r => r.eligible).sort(), [3,4]);
  assert.match(await page(draft), /Schedule campaign/);
  assert.match(await page(draft), /Suppressed/);
  assert.match((await page(draft)).replaceAll('<!-- -->', ''), /Allow about 1 minute/);
  assert.match(await page(draft), /Updates from one/);
  assert.match(await page(draft), /Show template variables/);
  const exclusions = await page(draft + '?recipients=excluded');
  assert.match(exclusions, /aria-label="Recipient filters"/);
  assert.match(exclusions, /user7@example/);
  assert.doesNotMatch(exclusions, /user0@example/);
  assert.doesNotMatch(await page(draft + '?recipients=eligible'), /user7@example/);
  assert.equal((await request(draft.replace('/one/', '/two/'), null, 'two')).status, 404);
  await submit(draft + '/schedule', { when: '' }, false);
  await submit(draft + '/schedule', { confirm: '1', when: '2000-01-01T00:00' }, false);
  const start = { confirm: '1', when: new Date(Date.now() + 86400000).toISOString().slice(0,16) };
  await Promise.all([submit(draft + '/schedule', start), submit(draft + '/schedule', start)]);
  await submit(draft + '/schedule', { confirm: '1', when: '' });
  assert.equal((await getCampaign(env,'one',id)).scheduled_at, Date.parse(start.when + 'Z'));
  assert.equal(await tick(), 0);
  assert.equal(sent.length, 0);

  // The eligible snapshot cannot grow. Later suppressions, changed addresses,
  // changed attributes, topic opt-outs and global opt-outs must still win.
  await DB.batch([
    sql('UPDATE campaigns SET scheduled_at=1 WHERE id=?', id),
    sql("UPDATE template_variants SET subject='Changed after review'"),
    sql("INSERT INTO suppressions VALUES ('one',?,'manual',NULL,1)", email(2)),
    sql("UPDATE contacts SET unsubscribed_all=1 WHERE email=?", email(3)),
    sql("INSERT INTO contact_topics VALUES (?,'news',0,1)", (await contact(4)).id),
    sql("UPDATE contacts SET email='moved@example.test' WHERE email=?", email(5)),
    sql("UPDATE contacts SET attributes='{}' WHERE email=?", email(6)),
    sql("UPDATE contacts SET unsubscribed_all=0 WHERE email=?", email(8)),
  ]);
  assert.deepEqual((await Promise.all([tick(),tick()])).sort(), [0,7]);
  assert.equal(await status(), 'completed');
  assert.deepEqual(sent.map(s => s.Destination.ToAddresses[0]).sort(), [email(0),email(1)]);
  assert.equal((await metrics()).reduce((n,r) => n + r.suppressed, 0), 5);
  for (const message of sent) {
    assert.match(message.Content.Simple.Subject.Data, /^Hello (default|beta)$/);
    assert.ok(message.Content.Simple.Headers.some(h => h.Name === 'List-Unsubscribe'));
  }
  const tracked = [...sent[0].Content.Simple.Body.Html.Data.matchAll(/https:\/\/mailroom\.example\/engage\/[^"]+/g)];
  assert.equal(tracked.length, 2);
  for (const [url] of tracked) {
    const res = await worker.fetch(new Request(url), env);
    assert.ok([200,302].includes(res.status));
  }
  const recipient = await sql("SELECT id FROM contacts WHERE product_id='one' AND email=?",sent[0].Destination.ToAddresses[0]).first('id');
  const second = await sql("SELECT id FROM contacts WHERE product_id='one' AND email=?",sent[1].Destination.ToAddresses[0]).first('id');
  const event = (id, person, time, project = 'one') => sql("INSERT INTO events VALUES (?,?,?,'purchase','{}',?)",id,project,person,time);
  await DB.batch([
    event('first',recipient,Date.now()), event('again',recipient,Date.now()),
    event('early',second,1), event('wrong',second,Date.now(),'two'),
    sql("UPDATE messages SET status='delivered' WHERE contact_id=?", recipient),
  ]);
  const totals = await metrics();
  for (const key of ['sent','delivered','opened','clicked','converted']) {
    assert.equal(totals.reduce((n,r) => n + r[key], 0), key === 'sent' ? 2 : 1, key);
  }
  assert.match(await page(draft), /Split test results/);
  const skipped = await page(draft + '?recipients=skipped');
  assert.match(skipped, /user3@example/);
  assert.doesNotMatch(skipped, /user0@example|user7@example/);
  const buyers = await submit(segments, { name: 'Buyers', event: 'purchase', days: '7', activity: 'clicked', topic: 'news' });
  const sample = await page(segments + '?id=' + buyers.searchParams.get('id'));
  assert.ok(sample.includes(sent[0].Destination.ToAddresses[0]));
  assert.ok(!sample.includes(sent[1].Destination.ToAddresses[0]));

  const instant = { confirm: '1', when: '' };
  const later = { ...details, segment: buyers.searchParams.get('id'), b: '', track: '' };
  const cancelled = await freshDraft(later);
  await submit(cancelled + '/schedule', instant);
  await submit(cancelled + '/cancel', {});
  await submit(cancelled + '/cancel', {});
  await submit(cancelled + '/schedule', instant, false);
  const retry = await freshDraft(later);
  await submit(retry + '/schedule', instant);
  assert.equal(await tick(), 0, 'Shared budget must apply to the next campaign');
  const release = () => DB.prepare('UPDATE campaign_clock SET next_at=0').run();
  await release();
  providerStatus = 503;
  assert.equal(await tick(), 1);
  assert.equal(sent.length, 3, 'A provider error must not trigger a retry');
  assert.doesNotMatch(sent.at(-1).Content.Simple.Body.Html.Data, /engage/);
  assert.match(await page(retry), /Check delivery logs/);
  await release();
  assert.equal(await tick(), 0);
  assert.equal(sent.length, 3);

  // A crash after the claim could have happened after the provider accepted
  // the message. An expired claim must be reported without another network call.
  const interrupted = await freshDraft(later);
  const interruptedId = interrupted.split('/').pop();
  await submit(interrupted + '/schedule', instant);
  await sql("UPDATE campaign_recipients SET status='sending',claimed_at=1 WHERE campaign_id=?", interruptedId).run();
  assert.equal(await tick(), 0);
  assert.equal(sent.length, 3);
  assert.equal(await sql('SELECT status FROM campaign_recipients WHERE campaign_id=?',interruptedId).first('status'), 'uncertain');

  // A later matching campaign takes credit for subsequent purchases only.
  await release();
  providerStatus = 200;
  const repeat = await freshDraft(later);
  await submit(repeat + '/schedule', instant);
  assert.equal(await tick(), 1);
  const repeatCampaign = await getCampaign(env, 'one', repeat.split('/').pop());
  assert.equal((await campaignMetrics(env, repeatCampaign))[0].converted, 0);
  await event('next', recipient, Date.now()).run();
  assert.equal((await campaignMetrics(env, repeatCampaign))[0].converted, 1);
  await DB.prepare("DELETE FROM events WHERE id IN ('first','again')").run();
  assert.equal((await metrics()).reduce((n,r) => n + r.converted, 0), 0);

  // Embedded signup contacts require explicit consent even on default-on topics.
  await upload('email,explicit_topics_only\n' + email(9) + ',1');
  await upload('email,explicit_topics_only\n' + email(9) + ',0');
  assert.equal((await contact(9)).explicit_topics_only, 1);
  await upload(await (await request(segments + '/contacts.csv')).text());
  assert.equal((await contact(9)).explicit_topics_only, 1);
  const paid = (await submit(segments, { name: 'Paid', attribute: 'plan', value: 'paid' })).searchParams.get('id');
  const news = (await submit(segments, { name: 'News', topic: 'news' })).searchParams.get('id');
  const topicAudience = () => page(segments + '?id=' + news);
  assert.doesNotMatch(await topicAudience(), /user9@example/);
  const widget = { ...later, segment: paid };
  assert.match(await page(await freshDraft(widget)), /No topic consent/);
  assert.match(await page(await freshDraft({ ...details, consent: 'explicit' })), /No topic consent/);
  await DB.batch([
    sql("INSERT INTO contact_topics VALUES (?,'news',1,1)", (await contact(9)).id),
    sql("INSERT INTO templates(id,product_id,key,name,stream,created_at,updated_at) VALUES ('g','one','general','General','updates',1,1)"),
    sql("INSERT INTO template_variants(id,template_id,locale,variant,subject,text,updated_at) VALUES ('vg','g','en','default','Hello','Hello',1)"),
  ]);
  assert.match(await topicAudience(), /user9@example/);
  const general = await freshDraft({ ...widget, template: 'general' });
  assert.match(await page(general), /Topic-specific consent only/);
  await submit(general + '/schedule', instant, false);
  const subscribed = await freshDraft({ ...widget, consent: 'explicit' });
  await submit(subscribed + '/schedule', instant);
  await sql("DELETE FROM contact_topics WHERE contact_id=? AND topic='news'", (await contact(9)).id).run();
  await release();
  const prior = sent.length;
  assert.equal(await tick(), 1);
  assert.equal(sent.length, prior);
  assert.match(await page(subscribed), /No longer eligible/);

  // A malformed preference must never create a contact, opt someone in, or apply a partial patch.
  const preferences = body => worker.fetch(new Request(origin + '/v1/contacts/prefs/preferences', {
    method: 'PATCH',
    headers: { authorization: 'Bearer test-admin', 'x-mailroom-product': 'one', 'content-type': 'application/json' },
    body: JSON.stringify(body),
  }), { ...env, ADMIN_API_KEY: 'test-admin' });
  const prefsEmail = 'prefs@example.test';
  const prefsContact = () => sql("SELECT * FROM contacts WHERE product_id='one' AND external_id='prefs'").first();
  assert.equal((await preferences({ email: prefsEmail, topics: { news: 'false' } })).status, 422);
  assert.equal(await prefsContact(), null);
  assert.equal((await preferences({ email: prefsEmail, topics: { news: false }, unsubscribed_all: true })).status, 200);
  const prefsId = (await prefsContact()).id;
  const topicRows = async () => (await sql('SELECT topic,subscribed FROM contact_topics WHERE contact_id=?', prefsId).all()).results;
  for (const invalid of [
    { topics: { tips: true, news: 'false' }, unsubscribed_all: false },
    { topics: { news: 1 } }, { topics: { news: null } }, { topics: [true] }, { topics: null },
    { topics: { news: true }, unsubscribed_all: 'false' },
  ]) {
    assert.equal((await preferences(invalid)).status, 422);
    assert.deepEqual(await topicRows(), [{ topic: 'news', subscribed: 0 }]);
    assert.equal((await prefsContact()).unsubscribed_all, 1);
  }
  assert.equal((await preferences({ topics: { news: true }, unsubscribed_all: false })).status, 200);
  assert.deepEqual(await topicRows(), [{ topic: 'news', subscribed: 1 }]);
  assert.equal((await prefsContact()).unsubscribed_all, 0);
  // Merely reviewing a list must never enroll people in a welcome flow.
  await DB.batch([
    sql("INSERT INTO sequences(id,product_id,key,name,trigger_event,created_at,updated_at) VALUES ('welcome-flow','one','welcome-flow','Welcome','@created',1,1)"),
    sql("INSERT INTO sequence_steps(id,sequence_id,position,delay_minutes,template_key,created_at) VALUES ('welcome-step','welcome-flow',1,0,'general',1)"),
  ]);
  const welcomeEnrollments = () => DB.prepare("SELECT COUNT(*) AS n FROM enrollments WHERE sequence_id='welcome-flow'").first('n');
  const oneTime = { name: 'Announcement', template: 'general', a: 'default', nonce: await compose('general') };
  const uploadAudience = (text, permission = '1') => {
    const data = new FormData();
    for (const [key, value] of Object.entries({ ...oneTime, source: 'csv', permission })) data.append(key, value);
    data.append('file', new Blob([text]), 'audience.csv');
    return data;
  };
  const newForm = await page(campaigns + '/new?template=general');
  assert.match(newForm, /Audience source/);
  assert.match(newForm, /Connected application/);
  assert.match(newForm, /Upload CSV/);
  await submit(campaigns, { ...oneTime, source: 'invalid', segment: '' }, false);
  await submit(campaigns, { ...oneTime, source: 'app' }, false);
  await submit(campaigns, uploadAudience('email\nno-consent@example.test', '0'), false);
  await submit(campaigns, uploadAudience('email\nnew@example.test\nNEW@example.test'), false);
  await DB.prepare("UPDATE template_variants SET subject='Hi {{ user.first_name }}' WHERE id='vg'").run();
  await sql("INSERT INTO suppressions VALUES ('*','bounced@example.test','bounce',NULL,1)").run();
  const file = 'email,first_name,external_id,unsubscribed_all\nbounced@example.test,B,,0\nsingle@example.test,Sara,owner,0\nuser7@example.test,X,,0\nuser9@example.test,Y,,0\noptout@example.test,Z,,1';
  const single = (await submit(campaigns, uploadAudience(file))).pathname;
  assert.equal((await submit(campaigns, uploadAudience(file))).pathname, single);
  const review = await page(single);
  assert.match(review, /One-time CSV/);
  assert.match(review, /Suppressed/);
  assert.match(review, /Unsubscribed/);
  assert.match(review, /Topic-specific consent only/);
  assert.match(review, /Opted out in CSV/);
  assert.doesNotMatch(review, /user0@example/);
  const only = await DB.prepare("SELECT * FROM contacts WHERE email='single@example.test'").first();
  assert.equal(only.external_id, null);
  assert.equal(only.campaign_only, 1);
  assert.equal(only.attributes, '{}');
  assert.doesNotMatch(await page('/p/one/contacts'), /single@example/);
  assert.doesNotMatch(await (await request(segments + '/contacts.csv')).text(), /single@example/);
  const all = await freshDraft({ ...oneTime, segment: '' });
  assert.doesNotMatch(await page(all), /single@example/);
  const before = sent.length;
  await submit(single + '/schedule', instant);
  await release();
  assert.equal(await tick(), 1);
  assert.equal(sent.length, before + 1);
  assert.equal(sent.at(-1).Content.Simple.Subject.Data, 'Hi Sara');
  assert.deepEqual(sent.at(-1).Destination.ToAddresses, ['single@example.test']);
  await sql('UPDATE contacts SET unsubscribed_all=1 WHERE id=?', only.id).run();
  await upload('email\nsingle@example.test');
  assert.equal(await sql('SELECT campaign_only FROM contacts WHERE id=?', only.id).first('campaign_only'), 0);
  assert.equal(await sql('SELECT unsubscribed_all FROM contacts WHERE id=?', only.id).first('unsubscribed_all'), 1);

  const transport = globalThis.fetch;
  const endpoint = 'https://app.example.test/audience';
  const token = 'sample-token'.repeat(4);
  const config = url => JSON.stringify({ one: { audience: { url, token } } });
  const appForm = { ...oneTime, source: 'app' };
  let lists = 0, checks = 0, offline = true, malformed = true;
  globalThis.fetch = async (target, options) => {
    if (typeof target !== 'string') return transport(target, options);
    assert.equal(target, endpoint);
    assert.equal(options.headers.Authorization, 'Bearer ' + token);
    assert.equal(options.redirect, 'error');
    const body = JSON.parse(options.body);
    if (body.action === 'list') {
      if (malformed) return Response.json({ recipients: [{ email: 'bad@example.test' }] });
      lists++;
      return Response.json(body.cursor ? { recipients: [
        { email: 'left@example.test', subscribed: true },
        { email: 'single@example.test', subscribed: true },
        { email: 'disabled@example.test', subscribed: false },
      ] } : { recipients: [{ email: 'app@example.test', subscribed: true, attributes: { first_name: 'Bo' } }], next_cursor: 'p2' });
    }
    assert.equal(body.action, 'check');
    assert.deepEqual(body.emails.sort(), ['app@example.test','left@example.test']);
    checks++;
    return offline ? new Response('unavailable', { status: 503 }) : Response.json({ eligible: ['app@example.test'] });
  };
  env.MAILROOM_INTEGRATIONS = config('http://insecure.example.test');
  await submit(campaigns, appForm, false);
  env.MAILROOM_INTEGRATIONS = config(endpoint);
  await submit(campaigns, appForm, false);
  malformed = false;
  const connected = (await submit(campaigns, appForm)).pathname;
  assert.equal((await submit(campaigns, appForm)).pathname, connected);
  assert.equal(lists, 2);
  const appReview = await page(connected);
  assert.ok(!appReview.includes(token) && !appReview.includes(endpoint));
  assert.match(appReview, /Not subscribed in app/);
  assert.match(appReview, /Unsubscribed/);
  await submit(connected + '/schedule', instant);
  env.MAILROOM_INTEGRATIONS = config(endpoint + '/changed');
  await release();
  assert.equal(await tick(), 0);
  assert.equal(checks, 0);
  env.MAILROOM_INTEGRATIONS = config(endpoint);
  await release();
  assert.equal(await tick(), 0);
  assert.match(await page(connected), /Waiting for the connected app/);
  offline = false;
  await release();
  assert.equal(await tick(), 2);
  assert.equal(checks, 2);
  assert.equal(sent.length, before + 2);
  assert.equal(sent.at(-1).Content.Simple.Subject.Data, 'Hi Bo');
  assert.deepEqual(sent.at(-1).Destination.ToAddresses, ['app@example.test']);
  assert.match(await page(connected), /No longer eligible/);
  assert.equal(await welcomeEnrollments(), 0);
  await upload('email\napp@example.test');
  assert.equal(await welcomeEnrollments(), 1);
  globalThis.fetch = transport;
  console.log('Passed one-time CSV isolation, connected app pagination, consent rechecks, outages and safe replay.');
  console.log('Passed campaign CSV, segment, preview, scope, scheduling, cancellation, pacing, opt-out, A/B and attribution checks.');
} finally {
  globalThis.fetch = realFetch;
  await platform.dispose();
  await rm(temp, { recursive: true, force: true });
}
