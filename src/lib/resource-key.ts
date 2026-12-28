export type ResourceKind = 'project' | 'template' | 'flow' | 'topic';

export function keyFromName(name: string, fallback: ResourceKind) {
  return name.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-/, '').slice(0, 100).replace(/-$/, '') || fallback;
}

export function availableKey(base: string, taken: ReadonlySet<string>) {
  let key = base;
  for (let n = 2; taken.has(key); n++) {
    const suffix = '-' + n;
    key = base.slice(0, 100 - suffix.length).replace(/-$/, '') + suffix;
  }
  return key;
}
