import type { Env } from '../env';
import { availableKey, keyFromName } from '../lib/resource-key';
import { assertKey, HttpError } from '../lib/util';

type Scope = { kind: 'project' } | { kind: 'template' | 'flow' | 'topic'; productId: string };
const tables = { template: 'templates', topic: 'topics', flow: 'sequences' } as const;

// A preview can be stale by the time the form arrives. Only call insert-only
// writers here so concurrent submissions can never replace an existing record.
export async function createWithKey<T>(env: Env, scope: Scope, name: string, override: string, insert: (key: string) => Promise<T>) {
  const project = scope.kind === 'project';
  const label = project ? 'Project slug' : 'Key';
  const custom = project ? override.trim().toLowerCase() : override.trim();
  if (custom) assertKey(custom, label);
  if (!name.trim() && !custom) throw new HttpError(400, 'Enter a name.');
  const base = custom || keyFromName(name, scope.kind);
  // A long stem may need to shrink to accommodate a numeric suffix.
  const pattern = base.slice(0, 80) + '*';
  const query = scope.kind === 'project'
    ? env.DB.prepare('SELECT slug AS key FROM products WHERE slug GLOB ?').bind(pattern)
    : env.DB.prepare(`SELECT key FROM ${tables[scope.kind]} WHERE product_id=? AND key GLOB ?`).bind(scope.productId, pattern);
  const taken = new Set((await query.all<{ key: string }>()).results.map(row => row.key));
  const duplicate = () => new HttpError(409, `${label} "${base}" is already taken. Choose another or leave it blank to generate one.`, 'key_taken');
  if (custom && taken.has(base)) throw duplicate();
  for (let attempt = 0; attempt < 5; attempt++) {
    const key = availableKey(base, taken);
    try {
      return await insert(key);
    } catch (error) {
      const constraint = scope.kind === 'project' ? 'products.slug' : `${tables[scope.kind]}.product_id, ${tables[scope.kind]}.key`;
      const collision = String(error).includes('UNIQUE constraint failed: ' + constraint)
        || (project && error instanceof HttpError && ['exists', 'cleanup_pending'].includes(error.code));
      if (!collision) throw error;
      if (custom) throw duplicate();
      taken.add(key);
    }
  }
  throw new HttpError(409, 'Could not reserve a unique identifier. Please try again.');
}
