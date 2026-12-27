import { spawnSync } from 'node:child_process';
import { existsSync, unlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const uuid = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;
const label = /^[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?$/;
const required = ['APP_SECRET', 'BETTER_AUTH_SECRET', 'AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY'];

function check(ok, message) {
  if (!ok) throw new Error(message + ' See docs/deploy-button.md.');
}

function validEmail(value) {
  const match = /^[^@\s<>,]+@([a-z0-9.-]+\.[a-z]{2,})$/i.exec(value);
  return match && match[1].toLowerCase().split('.').every(part => label.test(part))
    && !/(^|\.)(test|invalid|localhost|example|example\.(com|net|org))$/i.test(match[1]);
}

// Start from an allowlist. Neither the development config nor the build
// environment is copied wholesale into the deployed Worker's bindings.
export function buttonConfig(source, env) {
  const name = source.name;
  check(label.test(name || '') && !name.endsWith('-local'), 'Choose a production Worker name.');
  const account = env.CLOUDFLARE_ACCOUNT_ID || source.account_id;
  check(/^[\da-f]{32}$/i.test(account || '') && (!source.account_id || source.account_id === account),
    'Set CLOUDFLARE_ACCOUNT_ID for the target Workers Builds account.');
  const db = source.d1_databases?.find(item => item.binding === 'DB');
  check(uuid.test(db?.database_id || '') && !/^0{8}-(?:0{4}-){3}0{12}$/.test(db.database_id)
    && /^[a-zA-Z0-9_-]+$/.test(db.database_name || '') && !db.database_name.endsWith('-local'),
    'Provision a production D1 database for DB.');
  const buckets = ['BRAND_ASSETS', 'INBOX'].map(binding => {
    const bucket = source.r2_buckets?.find(item => item.binding === binding)?.bucket_name;
    check(bucket?.length >= 3 && label.test(bucket) && !bucket.endsWith('-local'), 'Choose a production bucket for ' + binding + '.');
    return { binding, bucket_name: bucket };
  });
  check(buckets[0].bucket_name !== buckets[1].bucket_name, 'Use separate private R2 buckets.');

  const vars = source.vars || {};
  check(!('DEV_LOG_MAGIC_LINKS' in vars) && !required.some(key => key in vars),
    'Remove local settings and plaintext credentials from vars.');
  const url = URL.parse(vars.APP_URL);
  const parts = url?.hostname.split('.');
  check(url && url.protocol === 'https:' && url.href === url.origin + '/' && !url.port &&
    parts.length === 4 && parts[0] === name && label.test(parts[1]) && url.hostname.endsWith('.workers.dev'),
    'APP_URL must be the full HTTPS workers.dev origin for this Worker.');
  const admins = String(vars.ALLOWED_EMAILS || '').split(',').map(s => s.trim());
  check(admins.every(validEmail), 'Set ALLOWED_EMAILS to real administrator addresses.');
  const from = String(vars.LOGIN_FROM || '').trim();
  const sender = from.match(/^(?:[^<>\r\n]*<([^<>]+)>|([^<>]+))$/);
  check(sender && validEmail(sender[1] || sender[2]), 'Set LOGIN_FROM to your verified SES sender.');
  check(/^[a-z]{2}(?:-[a-z]+)+-\d+$/.test(vars.AWS_REGION || ''), 'Set AWS_REGION.');
  check(/^[a-zA-Z0-9_-]{1,64}$/.test(vars.SES_CONFIGURATION_SET || ''), 'Set SES_CONFIGURATION_SET.');
  check(/^\d{4}-\d\d-\d\d$/.test(source.compatibility_date || ''), 'Missing compatibility date.');

  return {
    name, account_id: account, main: 'src/index.ts',
    compatibility_date: source.compatibility_date, compatibility_flags: ['nodejs_compat'],
    workers_dev: true, preview_urls: false,
    assets: { directory: './dist', binding: 'ASSETS', html_handling: 'none' },
    r2_buckets: buckets,
    d1_databases: [{ binding: 'DB', database_name: db.database_name, database_id: db.database_id, migrations_dir: 'migrations' }],
    triggers: { crons: ['* * * * *'] },
    observability: { enabled: true },
    secrets: { required },
    vars: {
      APP_URL: url.origin, AWS_REGION: vars.AWS_REGION, ALLOWED_EMAILS: admins.join(','),
      LOGIN_FROM: from, SES_CONFIGURATION_SET: vars.SES_CONFIGURATION_SET,
      INBOX_WORKER: name, INBOX_ACCOUNT_ID: account,
    },
  };
}

function execute(script, args, cwd, capture = false) {
  const result = spawnSync(process.execPath, [join(cwd, script), ...args], {
    cwd, stdio: capture ? ['ignore','pipe','inherit'] : 'inherit', encoding: 'utf8',
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error('Deployment step failed. Review the preceding command output.');
  return result.stdout;
}

export async function deploy(args, env, cwd = root, run = execute) {
  if (env.WORKERS_CI !== '1' && !args.includes('--cloudflare-button')) {
    return run('scripts/cloudflare.mjs', ['deploy', '--no-autoconfig', ...args], cwd);
  }
  check(env.WORKERS_CI === '1' && env.CI === 'true' && uuid.test(env.WORKERS_CI_BUILD_UUID || '') && env.WORKERS_CI_BRANCH === 'main',
    'Button deployment requires a production Workers Build on main.');
  check(args.length === 1 && args[0] === '--cloudflare-button',
    'Explicitly opt in using npm run deploy -- --cloudflare-button.');
  check(!['.env.deploy','.dev.vars','.env','secrets.json'].some(file => existsSync(join(cwd, file))),
    'Remove local configuration from this build.');
  check(['dashboard.js', 'dashboard.css'].every(file => existsSync(join(cwd, 'dist/assets', file))),
    'Use npm run build as the build command.');
  const { experimental_readRawConfig } = await import('wrangler');
  const source = experimental_readRawConfig({ config: join(cwd, 'wrangler.jsonc') });
  check(!source.redirected, 'Use the repository Wrangler configuration.');
  const config = buttonConfig(source.rawConfig, env);
  const path = join(cwd, 'wrangler.deploy.button.json');
  writeFileSync(path, JSON.stringify(config, null, 2), { flag: 'wx', mode: 0o600 });
  try {
    const wrangler = (command, capture) => run('node_modules/wrangler/bin/wrangler.js', [...command, '--config', path], cwd, capture);
    const names = new Set(JSON.parse(wrangler(['secret','list','--format','json'], true)).map(item => item.name));
    check(required.every(key => names.has(key)), 'Set all four required Worker secrets before migrating.');
    check(!names.has('DEV_LOG_MAGIC_LINKS') && !Object.keys(config.vars).some(key => names.has(key)),
      'Remove development and duplicate secret bindings.');
    wrangler(['deploy','--dry-run','--no-autoconfig']);
    wrangler(['d1','migrations','apply','DB','--remote']);
    wrangler(['deploy','--no-autoconfig']);
  } finally {
    unlinkSync(path);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await deploy(process.argv.slice(2), process.env);
}
