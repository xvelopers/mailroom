import { spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeDeployConfig } from './deploy-config.mjs';

const [slug, flag] = process.argv.slice(2);
const upgrade = flag === '--upgrade';
if (process.argv.length !== (upgrade ? 4 : 3) || !/^[a-z0-9][a-z0-9-]{0,40}$/.test(slug)) {
  throw new Error('Usage: node scripts/deploy-inbox-relay.mjs <project-slug> [--upgrade]');
}
const { path: mainConfig, config } = writeDeployConfig();
const origin = new URL(config.vars.APP_URL);
if (origin.protocol !== 'https:' || origin.href !== origin.origin + '/') throw new Error('Mailroom must be an HTTPS origin.');

const root = fileURLToPath(new URL('../', import.meta.url));
const cli = path.join(root, 'node_modules', 'wrangler', 'bin', 'wrangler.js');
const relayDeployToken = process.env.MAILROOM_RELAY_DEPLOY_TOKEN;
const adminEnv = { ...process.env, CLOUDFLARE_ACCOUNT_ID: config.account_id };
delete adminEnv.MAILROOM_RELAY_DEPLOY_TOKEN;
delete adminEnv.MAILROOM_RELAY_SECRET;

function wrangler(args, { env = adminEnv, capture = false } = {}) {
  const command = spawnSync(process.execPath, [cli, ...args], {
    cwd: root, env, encoding: 'utf8', stdio: capture ? ['ignore', 'pipe', 'pipe'] : ['ignore', 'inherit', 'inherit'],
  });
  if (command.status !== 0) throw new Error('Wrangler failed. Verify Cloudflare credentials for the requested account.');
  return command.stdout;
}

const quote = (value) => "'" + value.replaceAll("'", "''") + "'";
function d1(sql) {
  const output = wrangler(['d1', 'execute', 'DB', '--config', mainConfig, '--remote', '--json', '--command', sql], { capture: true });
  const [result] = JSON.parse(output);
  if (!result.success) throw new Error('The Mailroom database operation failed.');
  return result.results;
}

const [connection] = d1(`SELECT p.id, c.account_id, c.zone_id, r.worker_name, r.account_id AS relay_account, r.zone_id AS relay_zone FROM products p
  JOIN project_cloudflare_connections c ON c.product_id = p.id AND c.status = 'connected' AND c.zone_name = p.domain
  LEFT JOIN project_inbox_relays r ON r.product_id = p.id
  WHERE p.slug = ${quote(slug)}`);
if (!connection?.zone_id || !connection?.account_id) throw new Error('Authorize Cloudflare and save the exact zone for this project first.');
if (connection.worker_name && !upgrade) throw new Error('This project already has a relay. Use --upgrade to preserve its secret.');
if (upgrade && (!connection.worker_name || connection.relay_account !== connection.account_id || connection.relay_zone !== connection.zone_id)) {
  throw new Error('No matching relay is installed in this Cloudflare account and zone.');
}

const worker = upgrade ? connection.worker_name : config.name + '-inbox-' + slug;
const relayEnv = { ...adminEnv, CLOUDFLARE_ACCOUNT_ID: connection.account_id, ...(relayDeployToken && { CLOUDFLARE_API_TOKEN: relayDeployToken }) };
const wranglerDirectory = path.join(root, '.wrangler');
await mkdir(wranglerDirectory, { recursive: true });
const staging = await mkdtemp(path.join(wranglerDirectory, 'inbox-relay-'));
try {
  const relayConfig = path.join(staging, 'wrangler.json');
  await writeFile(relayConfig, JSON.stringify({
    name: worker,
    account_id: connection.account_id,
    main: './inbox-relay.ts',
    compatibility_date: config.compatibility_date,
    workers_dev: false,
    preview_urls: false,
    secrets: { required: ['MAILROOM_RELAY_SECRET'] },
    vars: { MAILROOM_INGRESS_URL: new URL('/inbox-relay/' + encodeURIComponent(connection.id), origin).href },
  }));
  await copyFile(path.join(root, 'workers', 'inbox-relay.ts'), path.join(staging, 'inbox-relay.ts'));
  const deploy = ['deploy', '--no-autoconfig', '--config', relayConfig];
  if (upgrade) {
    const names = JSON.parse(wrangler(['secret', 'list', '--config', relayConfig, '--format', 'json'], { env: relayEnv, capture: true }));
    if (!names.some(({ name }) => name === 'MAILROOM_RELAY_SECRET')) throw new Error('The installed relay is missing its secret.');
    wrangler(deploy, { env: relayEnv });
    console.log(`Upgraded inbox relay for ${slug} without rotating its secret.`);
  } else {
    const secrets = path.join(staging, 'secrets.json');
    const secret = randomBytes(32).toString('base64url');
    const secretHash = createHash('sha256').update(secret).digest('hex');
    await writeFile(secrets, JSON.stringify({ MAILROOM_RELAY_SECRET: secret }), { mode: 0o600 });
    wrangler([...deploy, '--secrets-file', secrets], { env: relayEnv });
    const saved = d1(`INSERT INTO project_inbox_relays (product_id, account_id, zone_id, worker_name, secret_hash, installed_at)
      SELECT product_id, account_id, zone_id, ${quote(worker)}, ${quote(secretHash)}, ${Date.now()}
      FROM project_cloudflare_connections
      WHERE product_id = ${quote(connection.id)} AND account_id = ${quote(connection.account_id)}
        AND zone_id = ${quote(connection.zone_id)} AND status = 'connected'
      RETURNING worker_name`);
    if (!saved.length) throw new Error('The project’s Cloudflare zone changed during relay deployment. Check Project settings.');
    console.log(`Inbox relay installed for ${slug}. Open Inbox to review and activate Email Routing.`);
  }
} finally {
  await rm(staging, { recursive: true, force: true });
}
