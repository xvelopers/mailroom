import type { Env } from '../env';
import type { C } from '../dashboard/routes';
import { normalizeEmail } from '../lib/util';

export type MemberRole = 'support' | 'viewer' | 'editor';
export const canManageProject = (c: C) => !c.get('role');

export async function projectMembers(env: Env, productId: string): Promise<string[]> {
  const members = await env.DB.prepare("SELECT email FROM project_members WHERE product_id=? AND role='support'")
    .bind(productId)
    .all<{ email: string }>();
  return [
    ...new Set(
      [...(env.ALLOWED_EMAILS || '').split(',').map(normalizeEmail), ...members.results.map((m) => m.email)].filter(
        Boolean,
      ),
    ),
  ].sort();
}

export async function teamAccess(env: Env, email: string, slug?: string) {
  return env.DB.prepare(
    `SELECT m.product_id AS productId,m.role FROM project_members m
    JOIN products p ON p.id=m.product_id WHERE m.email=? AND (? IS NULL OR p.slug=?) ORDER BY p.slug LIMIT 1`,
  )
    .bind(normalizeEmail(email), slug ?? null, slug ?? null)
    .first<{ productId: string; role: MemberRole }>();
}

export const sections: Record<MemberRole, string[]> = {
  viewer: ['messages', 'contacts', 'campaigns', 'segments', 'reports'],
  editor: ['contacts', 'segments', 'campaigns', 'templates', 'sequences', 'events', 'topics', 'messages', 'reports'],
  support: ['inbox', 'chat'],
};

export async function authorizeTeam(c: C) {
  const role = c.get('role')!;
  const slug = await c.env.DB.prepare('SELECT slug FROM products WHERE id=?')
    .bind(c.get('productId'))
    .first<string>('slug');
  if (!slug) return c.text('Project not found', 404);
  const root = '/p/' + slug;
  const path = c.req.path;
  if ((path === '/' || path === root) && c.req.method === 'GET') return c.redirect(root + '/' + sections[role][0]);
  const [section, sub] = path.slice(root.length + 1).split('/');
  if (path.startsWith(root + '/') && section === 'docs' && c.req.method === 'GET') return;
  const denied =
    !path.startsWith(root + '/') ||
    !sections[role].includes(section) ||
    (role === 'viewer' && c.req.method !== 'GET' && c.req.method !== 'HEAD') ||
    (role === 'support' &&
      section === 'inbox' &&
      (['enable', 'refresh', 'mailboxes', 'forwarding', 'reindex', 'delivery', 'push'].includes(sub) ||
        c.req.query('view') === 'setup' ||
        c.req.query('review_mx') === '1'));
  if (denied) return c.text('Your project role does not allow this action.', 403);
}
