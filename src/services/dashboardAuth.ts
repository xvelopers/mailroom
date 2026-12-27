import { betterAuth } from 'better-auth';
import { magicLink } from 'better-auth/plugins';
import type { Env } from '../env';
import { hmac, normalizeEmail } from '../lib/util';
import { sendRaw } from './send';
import { teamAccess } from './access';

export async function canSignIn(env: Env, email: string) {
  return isAllowedEmail(env, email) || !!await teamAccess(env, email);
}

export const AUTH_PATH = '/api/auth';
export const SESSION_SECONDS = 30 * 24 * 60 * 60;
export const LINK_SECONDS = 15 * 60;
export const AUTH_COOKIE_PREFIX = 'mailroom';

export function isAllowedEmail(env: Env, email: string) {
  const candidate = normalizeEmail(email);
  return !!candidate && (env.ALLOWED_EMAILS ?? '').split(',').some((item) => normalizeEmail(item) === candidate);
}

export function googleSignInEnabled(env: Env) {
  return !!(env.GOOGLE_CLIENT_ID?.trim() && env.GOOGLE_CLIENT_SECRET?.trim());
}

export function dashboardSessionCookie(env: Env) {
  return (new URL(env.APP_URL).protocol === 'https:' ? '__Secure-' : '') + AUTH_COOKIE_PREFIX + '.session_token';
}

export async function createDashboardAuth(env: Env, execution?: Pick<ExecutionContext, 'waitUntil'>) {
  const baseURL = new URL(env.APP_URL).origin;
  const secret = env.BETTER_AUTH_SECRET?.trim() || (env.APP_SECRET && await hmac(env.APP_SECRET, 'mailroom.dashboard-auth.v1'));
  if (!secret) throw new Error('Mailroom authentication requires BETTER_AUTH_SECRET or APP_SECRET');

  return betterAuth({
    appName: 'Mailroom',
    baseURL,
    basePath: AUTH_PATH,
    secret,
    database: env.DB,
    trustedOrigins: [baseURL],
    user: { modelName: 'auth_user' },
    session: { modelName: 'auth_session', expiresIn: SESSION_SECONDS, disableSessionRefresh: true },
    account: { modelName: 'auth_account', encryptOAuthTokens: true },
    verification: { modelName: 'auth_verification' },
    rateLimit: { modelName: 'auth_rate_limit', enabled: true, storage: 'database', window: 60, max: 30 },
    advanced: { cookiePrefix: AUTH_COOKIE_PREFIX, ipAddress: { ipAddressHeaders: ['cf-connecting-ip'] } },
    onAPIError: { errorURL: `${baseURL}/login?method=google` },
    socialProviders: googleSignInEnabled(env) ? {
      google: {
        clientId: env.GOOGLE_CLIENT_ID!.trim(),
        clientSecret: env.GOOGLE_CLIENT_SECRET!.trim(),
        prompt: 'select_account',
        accessType: 'online',
        disableDefaultScope: true,
        scope: ['openid', 'email', 'profile'],
      },
    } : {},
    databaseHooks: {
      user: {
        create: {
          before: async (user) => {
            if (!user.emailVerified || !await canSignIn(env, user.email)) return false;
          },
        },
      },
      session: {
        create: {
          before: async (session) => {
            const user = await env.DB.prepare('SELECT email, emailVerified FROM auth_user WHERE id = ?')
              .bind(session.userId).first<{ email: string; emailVerified: number }>();
            if (!user?.emailVerified || !await canSignIn(env, user.email)) return false;
          },
        },
      },
    },
    plugins: [
      magicLink({
        expiresIn: LINK_SECONDS,
        storeToken: 'hashed',
        sendMagicLink: async ({ email, token }) => {
          if (!await canSignIn(env, email)) return;
          // Mail scanners can GET the confirmation page without using the token.
          const link = `${baseURL}/auth/link/${encodeURIComponent(token)}`;
          if (env.DEV_LOG_MAGIC_LINKS === '1' && /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(baseURL)) {
            console.log(`Magic link for ${email}: ${link}`);
            return;
          }
          const html = `<p>Click to sign in to Mailroom:</p><p><a href="${link}">Sign in to Mailroom</a></p><p>This link expires in 15 minutes. If you did not request it, ignore this email.</p>`;
          const send = sendRaw(env, env.LOGIN_FROM, email, 'Your Mailroom sign-in link', html, `Sign in to Mailroom: ${link}\n\nExpires in 15 minutes.`)
            .catch((error: unknown) => console.error('Magic link delivery failed', error));
          if (execution) execution.waitUntil(send);
          else await send;
        },
      }),
    ],
  });
}
