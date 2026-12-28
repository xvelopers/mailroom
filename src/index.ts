import { Hono } from 'hono';
import type { Env } from './env';
import { HttpError } from './lib/util';
import { api } from './routes/api';
import { auth } from './routes/auth';
import { pub } from './routes/public';
import { webhooks } from './routes/webhooks';
import { dash } from './dashboard/routes';
import { mcp } from './routes/mcp';
import { publicIntro } from './guide';
import { refreshPendingIdentities, retryProjectCleanup } from './services/products';
import { checkFlowSegments } from './services/flow-triggers';
import { processDue } from './services/sequences';
import { processCampaigns } from './services/campaigns';
import { processWebhooks } from './services/integrations';
import { extensions } from './routes/extensions';
import { receiveEmail } from './services/inbox';
import { forwardStored } from './services/inboxForwarding';
import { notifyInbox } from './services/inboxPush';
import { serveSenderLogo } from './services/senderLogoAssets';
import { inboxRelay } from './routes/inboxRelay';
import { cleanupIdempotency } from './services/idempotency';
import { mcpManifest } from './lib/mcpManifest';

const app = new Hono<{ Bindings: Env }>();

// Never sign links or encrypt project secrets with the old example value.
function hasAppSecret(env: Env) {
  const secret = env.APP_SECRET?.trim();
  return !!secret && secret !== 'change-me-to-a-long-random-string';
}

app.use('*', async (c, next) => {
  if (!hasAppSecret(c.env)) {
    return c.json({ ok: false, error: { code: 'not_configured', message: 'Configure APP_SECRET before using Mailroom.' } }, 503);
  }
  await next();
});

app.onError((err, c) => {
  if (err instanceof HttpError) {
    if (c.req.path.startsWith('/v1/')) return c.json({ error: { code: err.code, message: err.message } }, err.status as any);
    return c.text(err.message, err.status as any);
  }
  console.error(err);
  if (c.req.path.startsWith('/v1/')) return c.json({ error: { code: 'internal', message: 'Internal error' } }, 500);
  return c.text('Something went wrong', 500);
});

app.get('/health', (c) => c.json({ ok: true }));
app.on(['GET', 'HEAD'], '/assets/*', (c) => c.env.ASSETS.fetch(c.req.raw));
app.on(['GET', 'HEAD'], '/sender-logos/:slug/:file', (c) =>
  serveSenderLogo(c.env, c.req.param('slug'), c.req.param('file'), c.req.method === 'HEAD'));
app.route('/v1', api);
app.route('/', extensions);
app.get('/.well-known/mcp-registry-auth', (c) => {
  const key = c.env.MCP_REGISTRY_PUBLIC_KEY;
  if (!key || !/^[A-Za-z0-9+/]{43}=$/.test(key) || new URL(c.req.url).origin !== new URL(c.env.APP_URL).origin) return c.notFound();
  return c.text(`v=MCPv1; k=ed25519; p=${key}\n`);
});
app.get('/mcp/server.json', (c) => c.json(mcpManifest(c.env.APP_URL)));
app.route('/mcp', mcp);
app.get('/llms.txt', (c) => c.text(publicIntro(c.env.APP_URL.replace(/\/$/, ''))));
app.route('/webhooks', webhooks);
app.route('/inbox-relay', inboxRelay);
app.route('/', pub);
app.route('/', auth);
app.route('/', dash);

export default {
  fetch: app.fetch,
  /** Mail to a project's own domain (hello@example.com), via that zone's Email Routing catch-all. */
  async email(message: ForwardableEmailMessage, env: Env, ctx: ExecutionContext) {
    let receipt;
    try {
      receipt = await receiveEmail(env, message);
    } catch (e) {
      // Rethrown on purpose: Cloudflare answers 4xx and the sending server retries later.
      console.error('Could not store incoming email', message.to, e);
      throw e;
    }
    if (!receipt) return;
    if (env.INBOX_PUSH_KEYS) {
      const notification = notifyInbox(env, receipt);
      if (ctx) ctx.waitUntil(notification);
      else await notification;
    }
    // The original is durable. A forwarding failure must not trigger SMTP redelivery.
    await forwardStored(env, receipt, message).catch(() => console.error('Inbox forwarding unavailable'));
  },
  async scheduled(_event: ScheduledController, env: Env, ctx: ExecutionContext) {
    if (!hasAppSecret(env)) throw new Error('Configure APP_SECRET before running scheduled jobs.');
    ctx.waitUntil(retryProjectCleanup(env));
    ctx.waitUntil(cleanupIdempotency(env));
    ctx.waitUntil(processCampaigns(env));
    ctx.waitUntil(checkFlowSegments(env));
    ctx.waitUntil(processWebhooks(env));
    ctx.waitUntil(
      (async () => {
        // Keep draining while there's a backlog, within one tick.
        for (let i = 0; i < 5; i++) {
          const r = await processDue(env, 50);
          if (r.due < 50) break;
        }
        await refreshPendingIdentities(env);
      })(),
    );
  },
} satisfies ExportedHandler<Env>;
