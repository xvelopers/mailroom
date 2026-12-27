/**
 * Template language (Mustache-like, with real conditions):
 *   {{ name }}                       HTML-escaped (in HTML), dotted paths ok: {{ user.first_name }}
 *   {{{ html_snippet }}}             raw, unescaped
 *   {{ name | "there" }}             fallback when missing/empty
 *   {{#if cond}}…{{else if cond}}…{{else}}…{{/if}}
 *   {{#unless cond}}…{{else}}…{{/unless}}
 *   {{#each items}}{{ this.title }} {{ @index }}{{/each}}
 * Conditions: a value (truthy?), or a comparison: ==, !=, >, <, >=, <= against a
 * "string", number, true/false/null or another path; combine with "and" / "or", negate with "not".
 *   {{#if user.onboarding_state == "posted"}} … {{else if user.plan != "free" and user.posts > 3}} … {{/if}}
 * Blocks nest freely.
 *
 * Helper:
 *   {{ login_url "/path" }}          signed sign-in link to the app (expires in 7 days)
 *   {{ login_url "/path" days=3 }}   custom expiry, up to 90 days (decimals ok: 0.5 = 12 hours)
 * The path is a literal starting with "/". The URL itself is supplied by the caller (see RenderOptions),
 * because signing is async and per recipient.
 */
export type Data = Record<string, unknown>;

type Node =
  | { t: 'text'; v: string }
  | { t: 'var'; expr: string; raw: boolean }
  | { t: 'if'; branches: { cond: string; body: Node[] }[]; otherwise: Node[] }
  | { t: 'each'; expr: string; body: Node[]; otherwise: Node[] }
  | { t: 'login'; path: string; days: number; raw: boolean };

export interface LoginLink {
  path: string;
  days: number;
}

export interface RenderOptions {
  /** Returns the full sign-in URL for a {{ login_url }} tag. Without it, templates using login_url can't render. */
  loginUrl?: (link: LoginLink) => string;
}

export const LOGIN_DEFAULT_DAYS = 7;
const LOGIN_MAX_DAYS = 90;

/** `login_url "/path" days=3` → link, or null if the tag isn't a login_url call. Throws on a malformed call. */
function parseLogin(tag: string): LoginLink | null {
  if (!/^login_url\b/.test(tag)) return null;
  const m = tag.match(/^login_url\s+"([^"]*)"(?:\s+days\s*=\s*(\d+(?:\.\d+)?))?$/);
  if (!m) throw new TemplateSyntaxError(`{{${tag}}}: write it as {{ login_url "/path" }} or {{ login_url "/path" days=3 }}`);
  const path = m[1];
  if (!path.startsWith('/') || path.startsWith('//') || path.startsWith('/\\') || /\s/.test(path) || path.length > 1000)
    throw new TemplateSyntaxError(`{{${tag}}}: the path must start with a single "/" and have no spaces, e.g. "/dashboard"`);
  const days = m[2] === undefined ? LOGIN_DEFAULT_DAYS : Number(m[2]);
  if (!(days * 1440 >= 1) || days > LOGIN_MAX_DAYS) throw new TemplateSyntaxError(`{{${tag}}}: days must be above 0 and at most ${LOGIN_MAX_DAYS} (decimals ok: 0.5 = 12 hours)`);
  return { path, days };
}

const escapeHtml = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

export class TemplateSyntaxError extends Error {}

// ---------- parse ----------

const TOKEN = /(\{\{\{[\s\S]*?\}\}\}|\{\{[\s\S]*?\}\})/;

function parse(src: string): Node[] {
  const parts = src.split(TOKEN);
  let i = 0;
  // Parses until one of the stop tags; returns nodes and the tag that stopped it.
  function until(stops: RegExp | null): { nodes: Node[]; stop: string | null } {
    const nodes: Node[] = [];
    while (i < parts.length) {
      const p = parts[i++];
      if (!p) continue;
      if (p.startsWith('{{{')) {
        const expr = p.slice(3, -3).trim();
        const login = parseLogin(expr);
        nodes.push(login ? { t: 'login', ...login, raw: true } : { t: 'var', expr, raw: true });
        continue;
      }
      if (!p.startsWith('{{')) {
        nodes.push({ t: 'text', v: p });
        continue;
      }
      const tag = p.slice(2, -2).trim();
      if (stops && stops.test(tag)) return { nodes, stop: tag };
      const login = parseLogin(tag);
      if (login) {
        nodes.push({ t: 'login', ...login, raw: false });
        continue;
      }
      let m: RegExpMatchArray | null;
      if ((m = tag.match(/^#(if|unless)\s+([\s\S]+)$/))) {
        const negate = m[1] === 'unless';
        const branches: { cond: string; body: Node[] }[] = [];
        let cond = negate ? `not (${m[2].trim()})` : m[2].trim();
        let otherwise: Node[] = [];
        for (;;) {
          const r = until(new RegExp(`^(else(\\s+if\\s+[\\s\\S]+)?|/${m[1]})$`));
          if (r.stop === null) throw new TemplateSyntaxError(`Missing {{/${m[1]}}}`);
          branches.push({ cond, body: r.nodes });
          if (r.stop === `/${m[1]}`) break;
          const elseIf = r.stop.match(/^else\s+if\s+([\s\S]+)$/);
          if (elseIf) {
            cond = elseIf[1].trim();
            continue;
          }
          const rest = until(new RegExp(`^/${m[1]}$`));
          if (rest.stop === null) throw new TemplateSyntaxError(`Missing {{/${m[1]}}}`);
          otherwise = rest.nodes;
          break;
        }
        nodes.push({ t: 'if', branches, otherwise });
      } else if ((m = tag.match(/^#each\s+([\s\S]+)$/))) {
        const r = until(/^(else|\/each)$/);
        if (r.stop === null) throw new TemplateSyntaxError('Missing {{/each}}');
        let otherwise: Node[] = [];
        if (r.stop === 'else') {
          const rest = until(/^\/each$/);
          if (rest.stop === null) throw new TemplateSyntaxError('Missing {{/each}}');
          otherwise = rest.nodes;
        }
        nodes.push({ t: 'each', expr: m[1].trim(), body: r.nodes, otherwise });
      } else if (/^(\/|else\b)/.test(tag)) {
        throw new TemplateSyntaxError(`Unexpected {{${tag}}}`);
      } else if (tag.startsWith('#')) {
        throw new TemplateSyntaxError(`{{${tag}}} needs a condition or list, e.g. {{#if user.plan == "pro"}}`);
      } else {
        nodes.push({ t: 'var', expr: tag, raw: false });
      }
    }
    return { nodes, stop: null };
  }
  return until(null).nodes;
}

// ---------- evaluate ----------

function lookup(data: Data, path: string): unknown {
  let cur: unknown = data;
  for (const part of path.split('.')) {
    if (cur == null || typeof cur !== 'object') return undefined;
    cur = (cur as Record<string, unknown>)[part];
  }
  return cur;
}

const truthy = (v: unknown) => !(v == null || v === false || v === '' || v === 0 || (Array.isArray(v) && v.length === 0));

function operand(tok: string, data: Data): unknown {
  const t = tok.trim();
  if (/^".*"$|^'.*'$/.test(t)) return t.slice(1, -1);
  if (/^-?\d+(\.\d+)?$/.test(t)) return Number(t);
  if (t === 'true') return true;
  if (t === 'false') return false;
  if (t === 'null') return null;
  return lookup(data, t);
}

/** cond := or ; or := and ("or" and)* ; and := unary ("and" unary)* ; unary := "not" unary | "(" or ")" | cmp */
function evalCond(src: string, data: Data): boolean {
  const toks = src.match(/"[^"]*"|'[^']*'|==|!=|>=|<=|>|<|\(|\)|[^\s()=!<>]+/g) || [];
  let i = 0;
  const peek = () => toks[i];
  const orE = (): boolean => {
    let v = andE();
    while (peek() === 'or') (i++, (v = andE() || v));
    return v;
  };
  const andE = (): boolean => {
    let v = unary();
    while (peek() === 'and') {
      i++;
      const r = unary();
      v = v && r;
    }
    return v;
  };
  const unary = (): boolean => {
    if (peek() === 'not') return i++, !unary();
    if (peek() === '(') {
      i++;
      const v = orE();
      if (toks[i++] !== ')') throw new TemplateSyntaxError(`Missing ) in "${src}"`);
      return v;
    }
    const left = toks[i++];
    if (left === undefined) throw new TemplateSyntaxError(`Empty condition`);
    const op = peek();
    if (op && ['==', '!=', '>', '<', '>=', '<='].includes(op)) {
      i++;
      const right = toks[i++];
      if (right === undefined) throw new TemplateSyntaxError(`Missing value after ${op} in "${src}"`);
      const a = operand(left, data), b = operand(right, data);
      switch (op) {
        case '==': return a == b || String(a ?? '') === String(b ?? '');
        case '!=': return !(a == b || String(a ?? '') === String(b ?? ''));
        case '>': return Number(a) > Number(b);
        case '<': return Number(a) < Number(b);
        case '>=': return Number(a) >= Number(b);
        case '<=': return Number(a) <= Number(b);
      }
    }
    return truthy(operand(left, data));
  };
  const v = orE();
  if (i < toks.length) throw new TemplateSyntaxError(`Unexpected "${toks[i]}" in condition "${src}"`);
  return v;
}

const str = (v: unknown) => (v == null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v));

function resolveExpr(expr: string, data: Data): unknown {
  const m = expr.match(/^([^|]+?)\s*(?:\|\s*([\s\S]+))?$/);
  const v = lookup(data, (m?.[1] ?? expr).trim());
  if ((v == null || v === '') && m?.[2]) return operand(m[2], data) ?? '';
  return v;
}

function run(nodes: Node[], data: Data, mode: 'html' | 'text', opts: RenderOptions): string {
  let out = '';
  for (const n of nodes) {
    if (n.t === 'text') out += n.v;
    else if (n.t === 'login') {
      if (!opts.loginUrl) throw new TemplateSyntaxError('login_url is not available here');
      const u = opts.loginUrl({ path: n.path, days: n.days });
      out += mode === 'html' && !n.raw ? escapeHtml(u) : u;
    }
    else if (n.t === 'var') {
      const s = str(resolveExpr(n.expr, data));
      out += mode === 'html' && !n.raw ? escapeHtml(s) : s;
    } else if (n.t === 'if') {
      const hit = n.branches.find((b) => evalCond(b.cond, data));
      out += run(hit ? hit.body : n.otherwise, data, mode, opts);
    } else {
      const list = lookup(data, n.expr);
      if (Array.isArray(list) && list.length) list.forEach((item, idx) => (out += run(n.body, { ...data, this: item, '@index': idx }, mode, opts)));
      else out += run(n.otherwise, data, mode, opts);
    }
  }
  return out;
}

export function render(tpl: string, data: Data, mode: 'html' | 'text', opts: RenderOptions = {}): string {
  return run(parse(tpl), data, mode, opts);
}

/** Every {{ login_url }} in these parts, in any branch, deduplicated. Throws TemplateSyntaxError like render. */
export function loginLinks(...parts: (string | null | undefined)[]): LoginLink[] {
  const seen = new Map<string, LoginLink>();
  const walk = (nodes: Node[]): void => {
    for (const n of nodes) {
      if (n.t === 'login') seen.set(`${n.days}|${n.path}`, { path: n.path, days: n.days });
      else if (n.t === 'if') (n.branches.forEach((b) => walk(b.body)), walk(n.otherwise));
      else if (n.t === 'each') (walk(n.body), walk(n.otherwise));
    }
  };
  for (const p of parts) if (p) walk(parse(p));
  return [...seen.values()];
}

/** Throws TemplateSyntaxError with a readable message if the template can't be parsed. */
export function checkSyntax(tpl: string | null | undefined) {
  if (!tpl) return;
  // Parse, then run every condition once against empty data so broken expressions fail on save, not on send.
  const walk = (nodes: Node[]): void => {
    for (const n of nodes) {
      if (n.t === 'if') {
        for (const b of n.branches) (evalCond(b.cond, {}), walk(b.body));
        walk(n.otherwise);
      } else if (n.t === 'each') (walk(n.body), walk(n.otherwise));
    }
  };
  walk(parse(tpl));
}

/** Variables a template refers to (for the editor's "variables" panel). */
export function extractVariables(...parts: (string | null | undefined)[]): string[] {
  const vars = new Set<string>();
  const KW = new Set(['else', 'this', 'if', 'unless', 'each', 'and', 'or', 'not', 'true', 'false', 'null']);
  for (const p of parts) {
    if (!p) continue;
    for (const tag of p.matchAll(/\{\{\{?([\s\S]*?)\}?\}\}/g)) {
      if (/^\s*login_url\b/.test(tag[1])) continue;
      const body = tag[1].replace(/^[#/]\s*(if|unless|each)?/, '').replace(/"[^"]*"|'[^']*'/g, '');
      for (const m of body.matchAll(/[a-zA-Z_@][\w.]*/g)) {
        const name = m[0];
        if (!KW.has(name) && !name.startsWith('this.') && !name.startsWith('@')) vars.add(name);
      }
    }
  }
  return [...vars].sort();
}

export function htmlToText(html: string): string {
  return html
    .replace(/<(style|script|head)[\s\S]*?<\/\1>/gi, '')
    .replace(/<a\s[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi, (_, href, t) => `${t.replace(/<[^>]+>/g, '')} (${href})`)
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|h[1-6]|li|tr|table)>/gi, '\n\n')
    .replace(/<li[^>]*>/gi, '• ')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
