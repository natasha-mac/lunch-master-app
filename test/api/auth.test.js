import { describe, it, expect } from 'vitest';
import { Client, TEST_CODE, TEST_PIN } from './client.js';

describe('group code sign-in', () => {
  it('health check works without signing in', async () => {
    const r = await new Client().get('/api/health');
    expect(r.status).toBe(200);
    expect(r.data.ok).toBe(true);
  });

  it('every data route needs a session (401)', async () => {
    const c = new Client();
    for (const [m, p] of [['GET', '/api/me'], ['GET', '/api/outings'], ['POST', '/api/outings'], ['GET', '/api/outings/abc'],
      ['POST', '/api/outings/abc/expenses'], ['GET', '/api/outings/abc/export'], ['GET', '/api/outings/abc/activity']]) {
      const r = await c.req(m, p, m === 'GET' ? undefined : {});
      expect(r.status, `${m} ${p}`).toBe(401);
      expect(r.data.error.code).toBe('unauthenticated');
    }
  });

  it('a wrong code is refused and sets no cookie', async () => {
    const c = new Client();
    const r = await c.post('/auth/code', { code: TEST_CODE + 'x', name: 'Mallory' });
    expect(r.status).toBe(401);
    expect(r.data.error.code).toBe('wrong_code');
    expect(c.cookie).toBe('');
    expect((await c.post('/auth/code', { code: '', name: 'x' })).status).toBe(401);
    expect((await c.post('/auth/code', { name: 'x' })).status).toBe(401);
  });

  it('the right code without a name returns the names to pick from, and creates nothing', async () => {
    await new Client().login('Meera');
    const c = new Client();
    const r = await c.post('/auth/code', { code: TEST_CODE });
    expect(r.status).toBe(200);
    expect(r.data.needName).toBe(true);
    expect(r.data.names).toContain('Meera');
    expect(c.cookie).toBe('');
  });

  it('spaces around a pasted code are ignored', async () => {
    const r = await new Client().post('/auth/code', { code: `  ${TEST_CODE}\n`, name: 'Paster' });
    expect(r.status).toBe(200);
  });

  it('code + name signs in with an HttpOnly, SameSite=Lax cookie that lasts 180 days', async () => {
    const c = new Client();
    const r = await c.post('/auth/code', { code: TEST_CODE, name: 'Cookie Person', pin: TEST_PIN });
    expect(r.status).toBe(200);
    expect(c.lastSetCookie).toMatch(/HttpOnly/);
    expect(c.lastSetCookie).toMatch(/SameSite=Lax/);
    expect(c.lastSetCookie).toMatch(/Max-Age=15552000/);
    expect(JSON.stringify(r.data)).not.toContain(c.cookie.split('=')[1]);
    expect((await c.get('/api/me')).data.user.name).toBe('Cookie Person');
  });

  it('the same name on another device is the same person (ignoring case)', async () => {
    const a = await new Client().login('Rohan');
    const b = await new Client().login('x', 'rohan');
    expect(b.user.id).toBe(a.user.id);
    expect(b.user.name).toBe('Rohan');
  });

  it('a new name is asked to choose a PIN, and nothing is created until it does', async () => {
    const c = new Client();
    const r = await c.post('/auth/code', { code: TEST_CODE, name: 'Brand New' });
    expect(r.status).toBe(200);
    expect(r.data).toEqual({ needPin: 'set', name: 'Brand New' });
    expect(c.cookie).toBe('');
    expect((await c.post('/auth/code', { code: TEST_CODE })).data.names).not.toContain('Brand New');
  });

  it('a name with a PIN is asked for it, and only the right PIN signs in', async () => {
    await new Client().login('Pinned', 'Pinned', '135790');
    const c = new Client();
    expect((await c.post('/auth/code', { code: TEST_CODE, name: 'pinned' })).data).toEqual({ needPin: 'enter', name: 'Pinned' });
    const wrong = await c.post('/auth/code', { code: TEST_CODE, name: 'Pinned', pin: '135791' });
    expect(wrong.status).toBe(401);
    expect(wrong.data.error.code).toBe('wrong_pin');
    expect(c.cookie).toBe('');
    const right = await c.post('/auth/code', { code: TEST_CODE, name: 'Pinned', pin: '135790' });
    expect(right.status).toBe(200);
    expect((await c.get('/api/me')).data.user.name).toBe('Pinned');
  });

  it('the PIN is never stored or returned as typed', async () => {
    const c = new Client();
    const r = await c.post('/auth/code', { code: TEST_CODE, name: 'Secretive', pin: '8642' });
    expect(JSON.stringify(r.data)).not.toContain('8642');
    expect(JSON.stringify((await c.get('/api/me')).data)).not.toContain('8642');
  });

  it('a PIN is 4 to 6 digits', async () => {
    for (const pin of ['123', '1234567', 'abcd', '12 34', 1234, true]) {
      const r = await new Client().post('/auth/code', { code: TEST_CODE, name: 'Shape', pin });
      expect(r.status, String(pin)).toBe(400);
      expect(r.data.error.details?.field).toBe('pin');
    }
  });

  it('after 5 wrong PINs for a name, even the right PIN waits 15 minutes; other names are unaffected', async () => {
    await new Client().login('Target', 'Target', '1111');
    const statuses = [];
    for (let i = 0; i < 6; i++) statuses.push((await new Client().post('/auth/code', { code: TEST_CODE, name: 'Target', pin: `200${i}` })).status);
    expect(statuses).toEqual([401, 401, 401, 401, 401, 429]);
    expect((await new Client().post('/auth/code', { code: TEST_CODE, name: 'Target', pin: '1111' })).status).toBe(429);
    expect((await new Client().post('/auth/code', { code: TEST_CODE, name: 'Bystander', pin: TEST_PIN })).status).toBe(200);
  });

  it('names must be 1 to 40 characters', async () => {
    expect((await new Client().post('/auth/code', { code: TEST_CODE, name: 'x'.repeat(41) })).status).toBe(400);
    expect((await new Client().post('/auth/code', { code: TEST_CODE, name: 42 })).status).toBe(400);
  });

  it('a tampered session token is rejected', async () => {
    const c = await new Client().login('Tamper');
    c.cookie = c.cookie.slice(0, -2) + (c.cookie.endsWith('AA') ? 'BB' : 'AA');
    expect((await c.get('/api/me')).status).toBe(401);
  });

  it('Lock ends the session on the server, not just in the browser', async () => {
    const c = await new Client().login('Locker');
    const saved = c.cookie;
    expect((await c.post('/auth/logout')).status).toBe(204);
    c.cookie = saved;
    expect((await c.get('/api/me')).status).toBe(401);
  });

  it('the old Google and test sign-in routes no longer exist', async () => {
    const c = new Client();
    expect((await c.post('/auth/dev-login', { email: 'a@b.c' })).status).toBe(404);
    expect((await c.req('GET', '/auth/login', undefined, { raw: true })).status).toBe(404);
    expect((await c.req('GET', '/auth/callback?code=x&state=y', undefined, { raw: true })).status).toBe(404);
  });

  it('refuses everyone when no code is configured (503)', async () => {
    const r = await new Client(process.env.LM_NOCODE_BASE).post('/auth/code', { code: 'anything', name: 'x' });
    expect(r.status).toBe(503);
    expect(r.data.error.code).toBe('not_configured');
  });

  it('after 10 wrong codes from one network, even the right code waits 15 minutes (429)', async () => {
    const c = new Client(process.env.LM_PROD_BASE);
    expect((await c.post('/auth/code', { code: TEST_CODE, name: 'Before' })).status).toBe(200);
    const statuses = [];
    for (let i = 0; i < 11; i++) statuses.push((await new Client(process.env.LM_PROD_BASE).post('/auth/code', { code: `guess-${i}`, name: 'x' })).status);
    expect(statuses.slice(0, 10)).toEqual(Array(10).fill(401));
    expect(statuses[10]).toBe(429);
    expect((await new Client(process.env.LM_PROD_BASE).post('/auth/code', { code: TEST_CODE, name: 'After' })).status).toBe(429);
  });
});

describe('cross-site request protection', () => {
  it('state-changing requests from another origin are refused (403)', async () => {
    const c = await new Client().login('Owner');
    const r = await c.post('/api/outings', { name: 'X', members: [{ name: 'a' }, { name: 'b' }] }, { origin: 'https://evil.example' });
    expect(r.status).toBe(403);
    expect(r.data.error.code).toBe('bad_origin');
  });

  it('requests with no Origin header are refused for writes', async () => {
    const c = await new Client().login('Owner');
    expect((await c.post('/api/outings', { name: 'X', members: [{ name: 'a' }, { name: 'b' }] }, { origin: null })).status).toBe(403);
  });

  it('a code attempt from another site is refused before it is checked', async () => {
    const r = await new Client().post('/auth/code', { code: TEST_CODE, name: 'x' }, { origin: 'https://evil.example' });
    expect(r.status).toBe(403);
  });

  it('Lock from another origin is refused', async () => {
    const c = await new Client().login('Owner');
    expect((await c.post('/auth/logout', undefined, { origin: 'https://evil.example' })).status).toBe(403);
    expect((await c.get('/api/me')).status).toBe(200);
  });
});

describe('security headers', () => {
  it('API responses carry a strict CSP and no-store', async () => {
    const r = await new Client().get('/api/health');
    expect(r.headers.get('content-security-policy')).toContain("script-src 'self'");
    expect(r.headers.get('x-frame-options')).toBe('DENY');
    expect(r.headers.get('x-content-type-options')).toBe('nosniff');
    expect(r.headers.get('cache-control')).toBe('no-store');
  });

  it('the app page carries the same CSP (from public/_headers) and has no inline code', async () => {
    const res = await new Client().req('GET', '/', undefined, { raw: true });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-security-policy')).toContain("script-src 'self'");
    expect(await res.text()).not.toMatch(/<script>(?!<\/script>)|style="/);
  });
});
