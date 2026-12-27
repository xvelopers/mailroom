const ALPHABET = '0123456789abcdefghijklmnopqrstuvwxyz';

export function randomString(len = 24): string {
  const bytes = crypto.getRandomValues(new Uint8Array(len));
  let out = '';
  for (const b of bytes) out += ALPHABET[b % ALPHABET.length];
  return out;
}

export const newId = (prefix: string) => `${prefix}_${randomString(20)}`;
export const now = () => Date.now();

export class HttpError extends Error {
  constructor(public status: number, message: string, public code = 'error') {
    super(message);
  }
}

export async function sha256(input: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input));
  return toHex(buf);
}

function toHex(buf: ArrayBuffer): string {
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export function b64url(buf: ArrayBuffer | Uint8Array): string {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function b64urlDecode(s: string): string {
  s = s.replace(/-/g, '+').replace(/_/g, '/');
  while (s.length % 4) s += '=';
  return atob(s);
}

async function hmacKey(secret: string) {
  return crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
}

/** AES-GCM with a key derived from `secret`: for values Mailroom must read back (signing secrets). */
async function aesKey(secret: string) {
  const raw = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`mailroom-at-rest:${secret}`));
  return crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
}

export async function encrypt(secret: string, plain: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await aesKey(secret), new TextEncoder().encode(plain));
  return `${b64url(iv)}.${b64url(ct)}`;
}

export async function decrypt(secret: string, box: string): Promise<string> {
  const [iv, ct] = box.split('.').map((p) => Uint8Array.from(b64urlDecode(p), (ch) => ch.charCodeAt(0)));
  const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, await aesKey(secret), ct);
  return new TextDecoder().decode(pt);
}

export async function hmac(secret: string, data: string): Promise<string> {
  const sig = await crypto.subtle.sign('HMAC', await hmacKey(secret), new TextEncoder().encode(data));
  return b64url(sig);
}

/** Signed, URL-safe token carrying a small JSON payload (no expiry: unsubscribe links must keep working). */
export async function signToken(secret: string, payload: unknown): Promise<string> {
  const body = b64url(new TextEncoder().encode(JSON.stringify(payload)));
  return `${body}.${(await hmac(secret, body)).slice(0, 22)}`;
}

export async function verifyToken<T>(secret: string, token: string): Promise<T | null> {
  const [body, sig] = token.split('.');
  if (!body || !sig) return null;
  const expected = (await hmac(secret, body)).slice(0, 22);
  if (!timingSafeEqual(expected, sig)) return null;
  try {
    return JSON.parse(decodeURIComponent(escape(b64urlDecode(body)))) as T;
  } catch {
    return null;
  }
}

export function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

/** "30m" | "2h" | "1d" | "1w" | number (minutes) -> minutes */
export function parseDelay(v: unknown): number {
  if (typeof v === 'number' && Number.isFinite(v) && v >= 0) return Math.round(v);
  if (typeof v === 'string' && /^\s*(immediately|now|none)?\s*$/i.test(v)) return 0;
  if (typeof v === 'string') {
    const m = v.trim().match(/^(\d+(?:\.\d+)?)\s*(m|min|mins|minutes?|h|hours?|d|days?|w|weeks?)?$/i);
    if (m) {
      const n = parseFloat(m[1]);
      const unit = (m[2] || 'm').toLowerCase()[0];
      const mult = unit === 'h' ? 60 : unit === 'd' ? 1440 : unit === 'w' ? 10080 : 1;
      return Math.round(n * mult);
    }
  }
  throw new HttpError(400, `Invalid delay "${String(v)}". Use minutes or e.g. "30m", "2h", "1d", "1w".`, 'invalid_delay');
}

export function formatDelay(minutes: number): string {
  if (minutes === 0) return 'immediately';
  if (minutes % 10080 === 0) return `${minutes / 10080}w`;
  if (minutes % 1440 === 0) return `${minutes / 1440}d`;
  if (minutes % 60 === 0) return `${minutes / 60}h`;
  return `${minutes}m`;
}

export function parseJson<T>(s: string | null | undefined, fallback: T): T {
  if (!s) return fallback;
  try {
    return JSON.parse(s) as T;
  } catch {
    return fallback;
  }
}

export const normalizeEmail = (e: string) => e.trim().toLowerCase();
export const isEmail = (e: unknown): e is string => typeof e === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e.trim());
export const isKey = (k: unknown): k is string => typeof k === 'string' && /^[a-z0-9][a-z0-9._-]{0,99}$/i.test(k);

export function assertKey(k: unknown, what: string): string {
  if (!isKey(k)) throw new HttpError(400, `${what} must be 1-100 chars: letters, digits, . _ -`, 'invalid_key');
  return k;
}
