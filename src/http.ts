// HTTP plumbing: typed errors, JSON responses, security headers, cookies, body parsing.

export interface Env {
  DB: D1Database;
  ASSETS: Fetcher;
  APP_ENV: string;            // "development" | "production"
  ACCESS_CODE_HASH?: string;  // SHA-256 (base64url) of the group code; set with scripts/access-code.mjs
}

export class HttpError extends Error {
  constructor(public status: number, public code: string, message: string, public details?: unknown) {
    super(message);
  }
}

export const SECURITY_HEADERS: Record<string, string> = {
  'Content-Security-Policy':
    "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; " +
    "connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; object-src 'none'",
  'Strict-Transport-Security': 'max-age=31536000; includeSubDomains',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=()',
  'Cross-Origin-Opener-Policy': 'same-origin',
};

export function withHeaders(res: Response, extra: Record<string, string> = {}): Response {
  const out = new Response(res.body, res);
  for (const [k, v] of Object.entries({ ...SECURITY_HEADERS, ...extra })) out.headers.set(k, v);
  return out;
}

export function json(data: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return withHeaders(
    new Response(status === 204 ? null : JSON.stringify(data), {
      status,
      headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers },
    }),
  );
}

export function errorResponse(e: HttpError): Response {
  return json({ error: { code: e.code, message: e.message, details: e.details } }, e.status);
}

export async function readJson<T = unknown>(req: Request, maxBytes = 32 * 1024): Promise<T> {
  const type = req.headers.get('Content-Type') || '';
  if (!type.toLowerCase().startsWith('application/json')) {
    throw new HttpError(415, 'unsupported_media_type', 'Send JSON with Content-Type: application/json.');
  }
  const text = await req.text();
  if (text.length > maxBytes) throw new HttpError(413, 'payload_too_large', 'Request body is too large.');
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new HttpError(400, 'invalid_json', 'Request body is not valid JSON.');
  }
}

export function parseCookies(req: Request): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of (req.headers.get('Cookie') || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = part.slice(i + 1).trim();
  }
  return out;
}

export function isSecure(req: Request): boolean {
  return new URL(req.url).protocol === 'https:';
}

/** Cookie name: `__Host-` prefix (needs HTTPS) in production, plain name on http://localhost. */
export function cookieName(req: Request, base: string): string {
  return isSecure(req) ? `__Host-${base}` : base;
}

export function setCookie(req: Request, base: string, value: string, maxAgeSec: number): string {
  const parts = [`${cookieName(req, base)}=${value}`, 'Path=/', 'HttpOnly', 'SameSite=Lax', `Max-Age=${maxAgeSec}`];
  if (isSecure(req)) parts.push('Secure');
  return parts.join('; ');
}

/** Reject cross-site state-changing requests (CSRF defence on top of SameSite cookies). */
export function assertSameOrigin(req: Request): void {
  if (req.method === 'GET' || req.method === 'HEAD') return;
  const origin = req.headers.get('Origin');
  const self = new URL(req.url).origin;
  if (origin !== self) throw new HttpError(403, 'bad_origin', 'Cross-site request refused.');
}

export const b64url = (bytes: ArrayBuffer | Uint8Array): string => {
  const u = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let s = '';
  for (const b of u) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};

export const randomToken = (bytes = 32): string => b64url(crypto.getRandomValues(new Uint8Array(bytes)));

export async function sha256(text: string): Promise<string> {
  return b64url(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
}

export const newId = (): string => randomToken(12);
