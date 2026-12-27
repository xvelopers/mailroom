import { ChevronDown, Mail, Terminal } from 'lucide-react';
import type { ReactNode } from 'react';
import { Alert } from '../dashboard/ui/alert';
import { Button } from '../dashboard/ui/button';
import { Card } from '../dashboard/ui/card';
import { Field, FieldLabel } from '../dashboard/ui/field';
import { Input } from '../dashboard/ui/input';
import { Hono, type Context } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import type { Env } from '../env';
import { documentHtml, Layout } from '../dashboard/layout';
import { Brand } from '../dashboard/shell';
import { getProductById } from '../services/products';
import { peekSetupLink, useSetupLink } from '../services/setupLinks';
import { AUTH_PATH, canSignIn, createDashboardAuth, dashboardSessionCookie, googleSignInEnabled, isAllowedEmail, SESSION_SECONDS } from '../services/dashboardAuth';
import { teamAccess } from '../services/access';
import { isEmail, normalizeEmail, now, randomString, sha256 } from '../lib/util';

const COOKIE = 'mr_session';
const SESSION_MS = SESSION_SECONDS * 1000;
const INVALID_LINK = '/login?method=link&error=invalid';
const GOOGLE_ERROR = '/login?method=google&error=sign_in_failed';

/** Keep existing sessions and product setup links valid alongside Better Auth dashboard sessions. */
export async function dashboardSession(c: Context<{ Bindings: Env; Variables: any }>) {
  const authCookie = getCookie(c, dashboardSessionCookie(c.env));
  if (authCookie) {
    const better = await createDashboardAuth(c.env);
    const session = await better.api.getSession({ headers: c.req.raw.headers });
    if (session?.user.emailVerified) {
      const admin = isAllowedEmail(c.env, session.user.email);
      const slug = c.req.path.startsWith('/p/') ? c.req.path.split('/')[2] : undefined;
      const access = admin ? null : await teamAccess(c.env, session.user.email, slug);
      if (!admin && !access) return null;
      return {
        email: session.user.email, productId: access?.productId ?? null, role: access?.role, sessionHash: await sha256(authCookie),
        pushSession: { authId: session.session.id, legacyId: null, expiresAt: new Date(session.session.expiresAt).getTime() },
      };
    }
  }
  const sid = getCookie(c, COOKIE);
  if (!sid) return null;
  const sessionHash = await sha256(sid);
  const row = await c.env.DB.prepare('SELECT email, expires_at, product_id FROM sessions WHERE id_hash = ?')
    .bind(sessionHash)
    .first<{ email: string; expires_at: number; product_id: string | null }>();
  if (!row || row.expires_at < now()) return null;
  return row.product_id || isAllowedEmail(c.env, row.email) ? {
    email: row.email, productId: row.product_id, sessionHash,
    pushSession: { authId: null, legacyId: sessionHash, expiresAt: row.expires_at },
  } : null;
}

export const sessionEmail = async (c: Context<{ Bindings: Env; Variables: any }>) => (await dashboardSession(c))?.email ?? null;

async function startSession(c: Context<{ Bindings: Env }>, email: string, ms: number, productId: string | null = null) {
  const sid = randomString(40);
  await c.env.DB.prepare('INSERT INTO sessions (id_hash, email, expires_at, created_at, product_id) VALUES (?,?,?,?,?)')
    .bind(await sha256(sid), email, now() + ms, now(), productId)
    .run();
  setCookie(c, COOKIE, sid, { httpOnly: true, secure: c.env.APP_URL.startsWith('https://'), sameSite: 'Lax', path: '/', maxAge: Math.floor(ms / 1000) });
}

export const auth = new Hono<{ Bindings: Env }>();

const noStore = (c: Context) => {
  c.header('Cache-Control', 'no-store');
  // Keep the link token out of referrers while allowing the confirmation form's first-party Origin.
  c.header('Referrer-Policy', 'strict-origin');
};

const isSameOrigin = (c: Context<{ Bindings: Env }>) => {
  const origin = c.req.header('origin');
  const site = c.req.header('sec-fetch-site');
  const app = new URL(c.env.APP_URL);
  // Wrangler rewrites the request host and first-party Origin to the configured site during local dev.
  const localWorker = ['localhost', '127.0.0.1'].includes(app.hostname) && origin === new URL(c.req.url).origin;
  return (!origin || origin === app.origin || localWorker) && (!site || site === 'same-origin' || site === 'none');
};

async function authRequest(c: Context<{ Bindings: Env }>, path: string, body?: object, query?: URLSearchParams | Record<string, string>) {
  const url = new URL(AUTH_PATH + path, c.env.APP_URL);
  if (query) url.search = new URLSearchParams(query).toString();
  const headers = new Headers(c.req.raw.headers);
  headers.delete('content-length');
  headers.delete('content-type');
  if (body) {
    headers.set('content-type', 'application/json');
    headers.set('origin', url.origin);
  }
  const better = await createDashboardAuth(c.env, c.executionCtx);
  return better.handler(new Request(url, { method: body ? 'POST' : 'GET', headers, body: body && JSON.stringify(body) }));
}

function copyCookies(c: Context, response: Response) {
  for (const cookie of response.headers.getSetCookie()) c.header('Set-Cookie', cookie, { append: true });
}

function SignInCard({ title, description, children }: { title: string; description?: ReactNode; children?: ReactNode }) {
  return (
    <Card className="mx-auto mt-[10vh] grid max-w-md gap-6 rounded-2xl p-6 sm:p-8">
      <div className="flex justify-center"><Brand /></div>
      <header className="grid gap-2 text-center">
        <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
        {description && <p className="text-sm text-muted-foreground">{description}</p>}
      </header>
      {children}
    </Card>
  );
}

/** Public, safe to share: what an agent should read and where the MCP lives. No keys. */
const AgentBox = ({ base }: { base: string }) => {
  const prompt = `Read ${base}/llms.txt and use Mailroom for this app's email. If you need anything from me first (the product in Mailroom, verified domains, an API key), tell me exactly what.`;
  const resources = [
    { id: 'cp-prompt', label: 'Prompt', content: prompt },
    { id: 'cp-llms', label: 'Public setup guide', content: <a className="text-foreground underline underline-offset-4" href={`${base}/llms.txt`}>{`${base}/llms.txt`}</a> },
    { id: 'cp-mcp', label: 'MCP server', content: `${base}/mcp` },
  ];
  return (
    <details className="group mx-auto mt-3 max-w-md">
      <summary className="flex list-none items-center justify-center gap-2 rounded-lg py-3 text-sm [&::-webkit-details-marker]:hidden">
        <Terminal aria-hidden="true" className="size-4" />
        For your coding agent
        <ChevronDown aria-hidden="true" className="size-4 group-open:rotate-180" />
      </summary>
      <Card className="mt-1 grid gap-4 p-5 sm:p-6">
        <p className="text-sm text-muted-foreground">Paste the prompt into your coding agent to connect your app. The MCP server requires a product API key.</p>
        {resources.map(({ id, label, content }) => (
          <div key={id} className="grid min-w-0 gap-1.5">
            <div className="flex items-center justify-between gap-3">
              <span className="font-medium">{label}</span>
              <Button type="button" variant="outline" size="sm" data-copy={id} aria-label={`Copy ${label}`}>Copy</Button>
            </div>
            <pre id={id} className="whitespace-pre-wrap">{content}</pre>
          </div>
        ))}
      </Card>
    </details>
  );
};

auth.get('/login', (c) => {
  noStore(c);
  const sent = c.req.query('sent');
  const google = googleSignInEnabled(c.env);
  const method = c.req.query('method');
  const error = c.req.query('error');
  const message = error && method === 'google'
    ? 'Google sign-in did not complete. Use an approved Google account or request an email link.'
    : error && method === 'link' ? 'That link is invalid or expired. Request a new one.' : c.req.query('err');
  const base = c.env.APP_URL.replace(/\/$/, '');
  return c.html(documentHtml(
    <Layout title="Sign in">
      <SignInCard title="Sign in to Mailroom" description="Use an approved email address to access the dashboard.">
        {sent && <Alert role="status" className="bg-muted">If that email is allowed, a sign-in link is on its way. It expires in 15 minutes.</Alert>}
        {message && <Alert>{message}</Alert>}
        {google && (
          <>
            <form method="post" action="/login/google">
              <Button type="submit" variant="outline" size="lg" className="h-10 w-full">Continue with Google</Button>
            </form>
            <div className="flex items-center gap-3 text-xs text-muted-foreground">
              <span className="h-px flex-1 bg-border" /> or use email <span className="h-px flex-1 bg-border" />
            </div>
          </>
        )}
        <form method="post" action="/login" className="grid gap-4">
          <Field>
            <FieldLabel htmlFor="email">Email</FieldLabel>
            <Input id="email" name="email" type="email" className="h-10" placeholder="you@example.com" required autoComplete="email" />
          </Field>
          <Button type="submit" size="lg" className="h-10 w-full"><Mail aria-hidden="true" />Email me a link</Button>
        </form>
      </SignInCard>
      <AgentBox base={base} />
    </Layout>,
  ));
});

auth.post('/login', async (c) => {
  noStore(c);
  if (!isSameOrigin(c)) return c.text('Bad origin', 403);
  const form = await c.req.parseBody();
  const email = normalizeEmail(String(form.email || ''));
  if (isEmail(email) && await canSignIn(c.env, email)) {
    const response = await authRequest(c, '/sign-in/magic-link', { email });
    if (response.status >= 500) console.error('Better Auth could not start an email sign-in', response.status);
  }
  // Same answer either way, so the form can't be used to discover allowed emails.
  return c.redirect('/login?sent=1');
});

auth.post('/login/google', async (c) => {
  noStore(c);
  if (!isSameOrigin(c)) return c.text('Bad origin', 403);
  if (!googleSignInEnabled(c.env)) return c.redirect(GOOGLE_ERROR, 303);
  const response = await authRequest(c, '/sign-in/social', {
    provider: 'google', callbackURL: '/', errorCallbackURL: '/login?method=google',
  });
  if (!response.ok) return c.redirect(GOOGLE_ERROR, 303);
  const { url } = await response.json<{ url?: string }>();
  if (!url || new URL(url).origin !== 'https://accounts.google.com') return c.redirect(GOOGLE_ERROR, 303);
  copyCookies(c, response);
  return c.redirect(url, 303);
});

auth.get(AUTH_PATH + '/callback/google', async (c) => {
  noStore(c);
  if (!googleSignInEnabled(c.env)) return c.redirect(GOOGLE_ERROR);
  return authRequest(c, '/callback/google', undefined, new URL(c.req.url).searchParams);
});

function confirmLink(c: Context, action: string) {
  noStore(c);
  return c.html(documentHtml(
    <Layout title="Sign in">
      <SignInCard title="Finish signing in" description="Continue to open your dashboard in this browser.">
        <form method="post" action={action}>
          <Button type="submit" size="lg" className="h-10 w-full">Continue to Mailroom</Button>
        </form>
      </SignInCard>
    </Layout>,
  ));
}

// Only expose the confirmation page to GET so link scanners cannot consume the sign-in token.
auth.get('/auth/link/:token', (c) => confirmLink(c, `/auth/link/${encodeURIComponent(c.req.param('token'))}`));
auth.post('/auth/link/:token', async (c) => {
  noStore(c);
  if (!isSameOrigin(c)) return c.text('Bad origin', 403);
  const response = await authRequest(c, '/magic-link/verify', undefined, {
    token: c.req.param('token'), callbackURL: '/', errorCallbackURL: '/login?method=link',
  });
  copyCookies(c, response);
  const location = response.headers.get('Location');
  return c.redirect(location === new URL('/', c.env.APP_URL).href ? '/' : INVALID_LINK, 303);
});

// Previously issued links are still accepted until their original expiration.
auth.get('/auth/:token', (c) => confirmLink(c, `/auth/${encodeURIComponent(c.req.param('token'))}`));

auth.post('/auth/:token', async (c) => {
  noStore(c);
  if (!isSameOrigin(c)) return c.text('Bad origin', 403);
  const hash = await sha256(c.req.param('token'));
  const time = now();
  const row = await c.env.DB.prepare('UPDATE magic_links SET used_at = ? WHERE token_hash = ? AND used_at IS NULL AND expires_at > ? RETURNING email')
    .bind(time, hash, time).first<{ email: string }>();
  if (!row || !isAllowedEmail(c.env, row.email)) return c.redirect(INVALID_LINK, 303);
  await startSession(c, row.email, SESSION_MS);
  await c.env.DB.prepare('DELETE FROM magic_links WHERE expires_at < ?').bind(now()).run();
  return c.redirect('/');
});

// Sign-in links (/g/<token>): GET only shows a button, so link previewers and scanners can't use them up.
auth.get('/g/:token', async (c) => {
  noStore(c);
  const link = await peekSetupLink(c.env, c.req.param('token'));
  return c.html(documentHtml(
    <Layout title="Mailroom setup">
      {link ? (
        <SignInCard title="Sign in to Mailroom" description={<>This one-time link gives you access to <strong className="font-medium text-foreground">{link.name}</strong>, including its DNS records and API keys.</>}>
          <form method="post" action={`/g/${c.req.param('token')}`}>
            <Button type="submit" size="lg" className="h-10 w-full">Continue</Button>
          </form>
        </SignInCard>
      ) : (
        <SignInCard title="This link has expired" description="Sign-in links work once and expire after 15 minutes. Ask for a new link to continue." />
      )}
    </Layout>,
  ));
});

auth.post('/g/:token', async (c) => {
  noStore(c);
  if (!isSameOrigin(c)) return c.text('Bad origin', 403);
  const productId = await useSetupLink(c.env, c.req.param('token'));
  if (!productId) return c.redirect(`/g/${c.req.param('token')}`);
  const product = await getProductById(c.env, productId);
  if (!product) return c.redirect(`/g/${c.req.param('token')}`);
  await startSession(c, 'signed in by link', SESSION_MS, product.id);
  return c.redirect(`/p/${product.slug}`);
});

auth.post('/logout', async (c) => {
  noStore(c);
  if (!isSameOrigin(c)) return c.text('Bad origin', 403);
  if (getCookie(c, dashboardSessionCookie(c.env))) {
    const response = await authRequest(c, '/sign-out', {});
    if (!response.ok) return c.text('Could not sign out. Try again.', 503);
    copyCookies(c, response);
  }
  const sid = getCookie(c, COOKIE);
  if (sid) await c.env.DB.prepare('DELETE FROM sessions WHERE id_hash = ?').bind(await sha256(sid)).run();
  deleteCookie(c, COOKIE, { path: '/' });
  return c.redirect('/login', 303);
});
