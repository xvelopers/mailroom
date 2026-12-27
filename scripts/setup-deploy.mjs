import { existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { parseEnv } from 'node:util';

async function setup() {
  const root = realpathSync(new URL('../', import.meta.url));
  if (realpathSync(process.cwd()) !== root || JSON.parse(readFileSync('package.json', 'utf8')).name !== 'mailroom') {
    throw new Error('Run this wizard from the Mailroom project root.');
  }
  if (existsSync('.env.deploy') || existsSync('wrangler.deploy.json')) {
    throw new Error('Found an existing deployment configuration. For upgrades, see docs/deployment.md.');
  }

  const { deployConfig } = await import('./deploy-config.mjs');
  const defaults = parseEnv(readFileSync('.env.deploy.example', 'utf8'));
  const prompts = [
    ['CLOUDFLARE_ACCOUNT_ID', 'Cloudflare account ID (32 hex characters)'],
    ['WORKER_NAME', 'Worker name', defaults.WORKER_NAME],
    ['D1_DATABASE_NAME', 'D1 database name', defaults.D1_DATABASE_NAME],
    ['D1_DATABASE_ID', 'D1 database ID (UUID)'],
    ['BRAND_ASSETS_BUCKET', 'Private R2 bucket for sender logos', defaults.BRAND_ASSETS_BUCKET],
    ['INBOX_BUCKET', 'Separate private R2 bucket for incoming mail', defaults.INBOX_BUCKET],
    ['APP_URL', 'Public HTTPS origin without a path'],
    ['ALLOWED_EMAILS', 'Administrator emails, separated by commas'],
    ['LOGIN_FROM', 'Verified SES sender, optionally Name <email>'],
    ['AWS_REGION', 'SES region', defaults.AWS_REGION],
    ['SES_CONFIGURATION_SET', 'SES configuration set', defaults.SES_CONFIGURATION_SET],
  ];

  console.log('Set up a new Mailroom installation. Have your D1 and R2 resources ready.');
  console.log('This only creates .env.deploy locally. Do not enter credentials or API tokens.');
  const rl = createInterface({ input: process.stdin, output: process.stdout, crlfDelay: Infinity });
  const lines = rl[Symbol.asyncIterator]();
  const settings = {};
  try {
    for (const [name, label, fallback] of prompts) {
      process.stdout.write(`${label}${fallback ? ' [' + fallback + ']' : ''} > `);
      const { value, done } = await lines.next();
      if (done) throw new Error('Setup cancelled before all settings were supplied.');
      settings[name] = value.trim() || fallback || '';
    }
  } finally {
    rl.close();
  }

  const config = deployConfig(settings);
  const contents = Object.entries(settings).map(([name, value]) => {
    const quote = value.includes('"') ? "'" : '"';
    const line = `${name}=${quote}${value}${quote}`;
    if (/[\x00-\x1f\x7f]/.test(value) || parseEnv(line)[name] !== value) {
      throw new Error(`Cannot safely represent ${name} in .env.deploy. Check its quotes and spacing.`);
    }
    return line;
  }).join('\n') + '\n';
  writeFileSync('.env.deploy', contents, { flag: 'wx', mode: 0o600 });

  console.log('\nCreated .env.deploy. Review it before deploying. Shell environment variables take precedence.');
  console.log('Follow docs/deployment.md to verify the sender in SES, create the configuration set and configure AWS permissions.');
  console.log('In the SES sandbox, also verify the administrator recipients.');
  const { AWS_REGION, SES_CONFIGURATION_SET } = config.vars;
  if (/^[a-z0-9-]+$/.test(AWS_REGION) && /^[a-zA-Z0-9_-]+$/.test(SES_CONFIGURATION_SET)) {
    console.log('If the configuration set does not exist, create it in the AWS console or with the AWS CLI.');
    console.log(`aws sesv2 create-configuration-set --configuration-set-name ${SES_CONFIGURATION_SET} --region ${AWS_REGION}\n`);
  }
  console.log('Create a private secrets.json using the guide and supply ' + config.secrets.required.join(', ') + '.');
  console.log('Generate two independent random values of at least 32 bytes for APP_SECRET and BETTER_AUTH_SECRET.');
  console.log('Back up these secrets securely. Once the target Cloudflare account is confirmed, run the following commands.\n');
  console.log('npm run check');
  console.log('npm run deploy -- --dry-run');
  console.log('npm run db:migrate:remote');
  console.log('npm run deploy -- --secrets-file secrets.json');
  console.log('npm run cf -- secret list');
  console.log('\nRemove the local secrets.json after deployment. Check ' + config.vars.APP_URL + '/health and run one-time setup in the dashboard.');
}

setup().catch((error) => {
  console.error(error.code === 'EEXIST' ? 'Existing .env.deploy left unchanged.' : error.message);
  process.exitCode = 1;
});
