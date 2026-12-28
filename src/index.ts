import { Hono } from 'hono';
import type { Env } from './env';
import { HttpError } from './lib/util';
import { campaignSpec } from './lib/campaignSpec';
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
app.get('/openapi.json', c => c.json(campaignSpec));
app.get('/api-docs', c => {
  c.header('Content-Security-Policy', "default-src 'self'; connect-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'");
  c.header('Referrer-Policy', 'no-referrer');
  return c.html(`<!doctype html><html lang="en"><head><meta charset="utf-8">
    <meta name="viewport" content="width=device-width,initial-scale=1"><title>Campaign API · Mailroom</title>
    <link rel="stylesheet" href="/assets/api-docs/swagger-ui.css">
    <style>body{margin:0;color:#171717;font:14px system-ui}nav{display:flex;align-items:center;gap:20px;padding:18px 4%;border-bottom:1px solid #ddd}nav a{color:inherit}nav a:last-child{margin-left:auto}.swagger-ui .info{margin:28px 0}.swagger-ui .opblock{box-shadow:none!important;background:#fafafa!important;border-color:#ddd!important}.swagger-ui .opblock-summary{border-color:#ddd!important}.swagger-ui .opblock .opblock-summary-method{background:#242424!important}.swagger-ui .opblock-post .opblock-summary-method{background:#2b604a!important}.swagger-ui .info a{color:#444}@media(prefers-color-scheme:dark){html{background:#fff;filter:invert(.91) hue-rotate(180deg)}}</style>
    </head><body><nav><strong>Mailroom</strong><a href="/">Dashboard</a><a href="/openapi.json">OpenAPI JSON</a></nav>
    <main id="swagger-ui"></main><script src="/assets/api-docs/swagger-ui-bundle.js"></script><script src="/api-docs/init.js"></script></body></html>`);
});
app.get('/api-docs/init.js', c => c.body(`SwaggerUIBundle({
  url:'/openapi.json',dom_id:'#swagger-ui',deepLinking:true,validatorUrl:null,
  persistAuthorization:false,queryConfigEnabled:false,displayRequestDuration:true,
  requestInterceptor:request=>{request.redirect='error';return request}
});`, 200, { 'Content-Type': 'application/javascript; charset=utf-8' }));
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
