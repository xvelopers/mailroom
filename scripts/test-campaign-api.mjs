import assert from 'node:assert/strict';
import { Mailroom } from '../sdk/index.ts';
import { createHash, createHmac } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { getPlatformProxy } from 'wrangler';
import { migrate } from './test-migrations.mjs';

const platform = await getPlatformProxy({ persist: false, remoteBindings: false });
const temp = await mkdtemp(path.join(tmpdir(), 'mailroom-api-'));
const realFetch = globalThis.fetch;
try {
  const { DB } = platform.env;
  const sql = (query, ...values) => DB.prepare(query).bind(...values);
  await migrate(DB);
  const outfile = path.join(temp, 'mailroom.mjs');
  await build({
    stdin: {
      contents: "export { default } from './src/index'; export * from './src/services/campaigns'; export { processWebhooks } from './src/services/integrations';",
      resolveDir: process.cwd(), loader: 'ts',
    },
    outfile, bundle: true, platform: 'node', format: 'esm',
    banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
  });
  const { default: worker, processCampaigns, processWebhooks } = await import(pathToFileURL(outfile));
  const origin = 'https://mailroom.example';
  const env = {
    DB, APP_URL: origin, APP_SECRET: 'test-secret', ALLOWED_EMAILS: 'admin@example.test',
    AWS_ACCESS_KEY_ID: 'test', AWS_SECRET_ACCESS_KEY: 'test', AWS_REGION: 'us-east-1', SES_CONFIGURATION_SET: 'test',
  };
  for (const id of ['one','two']) await sql('INSERT INTO products(id,slug,name,domain,from_name,created_at,updated_at) VALUES (?,?,?,?,?,1,1)', id,id,id,id + '.example',id).run();
  for (const key of ['full','read','test','send','other']) {
    await sql('INSERT INTO api_keys(id,product_id,name,prefix,key_hash,created_at,scope) VALUES (?,?,?,?,?,1,?)',
      key, key === 'other' ? 'two' : 'one', key, key, createHash('sha256').update(key).digest('hex'), key === 'other' ? 'full' : key).run();
  }
  await DB.batch([
    sql("INSERT INTO templates(id,product_id,key,name,stream,created_at,updated_at) VALUES ('n','one','news','News','updates',1,1)"),
    sql("INSERT INTO template_variants(id,template_id,locale,variant,subject,text,updated_at) VALUES ('v','n','en','default','Hi {{ user.first_name }}','News',1)"),
    sql("INSERT INTO audience_segments VALUES ('seg_free','one','Free','{}',1)"),
    sql("INSERT INTO suppressions VALUES ('one','muted@example.test','manual',NULL,1)"),
    sql("INSERT INTO project_features(product_id,webhook) VALUES ('one',1)"),
  ]);
  const fetchWorker = async (url, init) => {
    const tasks = [];
    const result = await worker.fetch(new Request(url, init), env, { waitUntil: t => tasks.push(t) });
    await Promise.all(tasks);
    return result;
  };
  const make = (apiKey, product = 'one') => new Mailroom({ apiKey, product, baseUrl: origin, fetch: fetchWorker });
  const api = make('full').campaigns;
  const read = make('read').campaigns;
  const spec = await (await fetchWorker(origin + '/openapi.json')).json();
  assert.ok(spec.paths['/campaigns'].post);
  assert.match(await (await fetchWorker(origin + '/api-docs')).text(), /swagger-ui-bundle/);
  const headers = { authorization: 'Bearer full', 'content-type': 'application/json' };
  const post = (body, path = '') => fetchWorker(origin + '/v1/campaigns' + path, { method: 'POST', headers, body: JSON.stringify(body) });
  const input = {
    template: 'news', name: 'Monthly news',
    audience: { source: 'direct', consent: true, recipients: ['muted@example.test',
      { email: 'alex@example.test', attributes: { first_name: 'Alex' } }, 'bo@example.test'] },
  };
  assert.equal((await fetchWorker(origin + '/v1/campaigns')).status, 401);
  for (const k of ['send','test']) await assert.rejects(make(k).campaigns.list(), { status: 403 });
  await assert.rejects(read.create(input), { status: 403 });
  await assert.rejects(make('full','two').campaigns.create(input), { status: 403 });
  for (const audience of [undefined, {}, { source: 'contacts', segment: '' }, { source:'contacts', recipients:[] },
    { source:'csv',csv:'email\\na@example.test' }, { ...input.audience, consent: false },
    { ...input.audience, recipients:['a@example.test','A@example.test'] },
    { ...input.audience, recipients:[{ email:'a@example.test',external_id:'unsafe' }] }]) {
    assert.equal((await post({ ...input,audience })).status,422);
  }
  assert.equal((await post({ ...input, schedule:'now' })).status,422);
  assert.equal((await api.list()).data.length,0);
  const hooks = [], sent = [], actions = [];
  const secret = 'signed-hooks-only-in-tests-123456789';
  env.MAILROOM_INTEGRATIONS = JSON.stringify({ one: { url:'https://test.example/hooks', secret,
    audience:{url:'https://test.example/people', token:'x'.repeat(32)} } });
  let echo = false, delivered = false;
  globalThis.fetch = async (target, options) => {
    if (target === 'https://test.example/people') {
      const body = JSON.parse(options.body);
      actions.push(body);
      const data = body.action === 'check' ? { eligible: body.emails } : { recipients:[{email:'plus@example.test',subscribed:true}] };
      return Response.json({ ...data, segment:echo ? body.segment : undefined });
    }
    if (target === 'https://test.example/hooks') {
      const signature = createHmac('sha256', secret).update(options.headers['Mailroom-Timestamp'] + '.' + options.body).digest('base64url');
      if (options.headers['Mailroom-Signature'] !== signature) return new Response(null,{status:401});
      hooks.push(JSON.parse(options.body));
      return new Response(null,{status:delivered ? 200 : 503});
    }
    assert.equal(target.url,'https://email.us-east-1.amazonaws.com/v2/email/outbound-emails');
    sent.push(await target.json());
    return Response.json({ MessageId:'ses-' + sent.length });
  };
  const draft = await api.create(input, { idempotencyKey:'monthly-1' });
  assert.equal(draft.status,'draft');
  const contract = spec.components.schemas.Campaign.properties;
  assert.deepEqual(Object.keys(draft).sort(), Object.keys(contract).sort());
  assert.deepEqual(Object.keys(draft.metrics[0]).sort(), Object.keys(contract.metrics.items.properties).sort());
  assert.deepEqual(Object.keys(draft.exclusions[0]).sort(), Object.keys(contract.exclusions.items.properties).sort());
  assert.equal(draft.metrics[0].eligible,2);
  assert.equal(draft.metrics[0].excluded,1);
  assert.equal(draft.audience_source,'direct');
  assert.ok(!JSON.stringify(draft).includes('@example.test'));
  assert.deepEqual(await api.create(input,{idempotencyKey:'monthly-1'}), draft);
  await assert.rejects(api.create({ ...input, name:'Other' },{idempotencyKey:'monthly-1'}),{status:409});
  assert.equal((await read.list()).data.length,1);
  assert.equal((await read.get(draft.id)).id,draft.id);
  assert.equal((await read.recipients(draft.id,0,'excluded')).data[0].email,'muted@example.test');
  await assert.rejects(make('other','two').campaigns.get(draft.id),{status:404});
  await assert.rejects(read.cancel(draft.id),{status:403});
  assert.equal((await post({ confirm:'true' },'/'+draft.id+'/schedule')).status,422);
  assert.equal((await post({ confirm:true,scheduled_at:null },'/'+draft.id+'/schedule')).status,422);
  assert.equal(sent.length,0);
  const schedule = { confirm:true, scheduled_at:Date.now()+60000 };
  assert.equal((await api.schedule(draft.id,schedule)).scheduled_at,schedule.scheduled_at);
  assert.equal((await api.schedule(draft.id,{confirm:true})).scheduled_at,schedule.scheduled_at);
  assert.equal(await processCampaigns(env),0);
  // One recipient is already in flight so the first tick reports progress.
  await sql("UPDATE campaigns SET scheduled_at=1 WHERE id=?",draft.id).run();
  await sql("UPDATE campaign_recipients SET status='sending',claimed_at=? WHERE email='bo@example.test'",Date.now()).run();
  const tick = async () => { await DB.prepare('UPDATE campaign_clock SET next_at=0').run(); return processCampaigns(env); };
  assert.equal(await tick(),1);
  assert.equal(sent[0].Content.Simple.Subject.Data,'Hi Alex');
  await sql("UPDATE campaign_recipients SET status='pending' WHERE email='bo@example.test'").run();
  assert.equal(await tick(),1);
  assert.equal((await read.get(draft.id)).status,'completed');
  await assert.rejects(api.cancel(draft.id), {status:409});
  assert.equal((await read.segments()).data[0].id,'seg_free');
  const saved = await api.create({ ...input, audience:{source:'contacts',segment:'seg_free'} });
  assert.deepEqual(saved.metrics,[]);
  const csv = await api.create({ ...input, audience:{source:'csv',csv:'email\npat@example.test',consent:true} });
  assert.equal(csv.audience_source,'csv');
  assert.equal((await api.cancel(csv.id)).status,'cancelled');
  await api.cancel(csv.id);
  await assert.rejects(api.schedule(csv.id,{confirm:true}),{status:409});
  const premium = { ...input, audience:{source:'connected_app',segment:'premium-users'} };
  await assert.rejects(api.create(premium),{status:502});
  echo = true;
  const app = await api.create(premium);
  await api.schedule(app.id,{confirm:true});
  echo = false;
  assert.equal(await tick(),0);
  echo = true;
  assert.equal(await tick(),1);
  assert.deepEqual(actions.map(a=>a.action),['list','list','check','check']);
  assert.ok(actions.every(a=>a.segment === 'premium-users'));
  await processWebhooks(env);
  const progress = hooks.find(h=>h.type==='campaign.progress');
  assert.equal(progress.counts.sent,1);
  assert.equal(progress.counts.pending,1);
  assert.equal(hooks.find(h=>h.type==='campaign.completed' && h.campaign_id===draft.id).counts.sent,2);
  assert.equal(hooks.filter(h=>h.type==='campaign.cancelled').length,1);
  assert.ok(!JSON.stringify(hooks).includes('@example.test'));
  await DB.prepare('UPDATE campaign_hooks SET due_at=0').run();
  delivered = true;
  await Promise.all([processWebhooks(env),processWebhooks(env)]);
  assert.equal(hooks.filter(h=>h.id===progress.id).length,2);
  assert.equal(await DB.prepare("SELECT COUNT(*) AS n FROM campaign_hooks WHERE result='delivered'").first('n'),4);
  console.log('Passed campaign SDK, four audiences, project isolation, explicit scheduling, app segments and signed webhook retry checks.');
} finally {
  globalThis.fetch = realFetch;
  await platform.dispose();
  await rm(temp, { recursive:true,force:true });
}
