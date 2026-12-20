// Tiny HTTP client with a cookie jar, acting like one browser.
import { TEST_CODE } from '../../scripts/test-server.mjs';
export { TEST_CODE };
export const BASE = () => process.env.LM_BASE;
export const TEST_PIN = '2468';

export class Client {
  constructor(base = BASE()) { this.base = base; this.cookie = ''; this.lastSetCookie = ''; }

  async req(method, path, body, { headers = {}, origin = this.base, raw = false } = {}) {
    const h = { ...(origin ? { Origin: origin } : {}), ...(this.cookie ? { Cookie: this.cookie } : {}), ...headers };
    if (body !== undefined && !h['Content-Type']) h['Content-Type'] = 'application/json';
    const res = await fetch(this.base + path, {
      method, headers: h, redirect: 'manual',
      body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
    });
    const sc = res.headers.get('set-cookie');
    if (sc) { this.lastSetCookie = sc; const v = sc.split(';')[0]; this.cookie = v.endsWith('=') ? '' : v; }
    if (raw) return res;
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = text; }
    return { status: res.status, data, headers: res.headers };
  }

  get(p, o) { return this.req('GET', p, undefined, o); }
  post(p, b, o) { return this.req('POST', p, b, o); }
  put(p, b, o) { return this.req('PUT', p, b, o); }
  patch(p, b, o) { return this.req('PATCH', p, b, o); }
  del(p, o) { return this.req('DELETE', p, undefined, o); }

  /** Enter the group code, a name and that name's PIN (set on first use), like the sign-in screen does. */
  async login(who, name, pin = TEST_PIN) {
    const r = await this.post('/auth/code', { code: TEST_CODE, name: name || who.split('@')[0], pin });
    if (r.status !== 200) throw new Error(`login failed ${r.status} ${JSON.stringify(r.data)}`);
    this.user = r.data.user;
    return this;
  }

  /**
   * Create an outing with these people plus the signed-in person (added last, as the app does by default,
   * so they can see it). Returns {oid, m: {name: memberId} without the signed-in person, self: {id, name}, outing}.
   */
  async outing(names = ['A', 'B', 'C'], name = 'Trip') {
    const mine = this.user && !names.some((n) => n.toLowerCase() === this.user.name.toLowerCase());
    const all = mine ? [...names, this.user.name] : names;
    const r = await this.post('/api/outings', { name, members: all.map((n) => ({ name: n })) });
    if (r.status !== 201) throw new Error(`create outing failed ${r.status} ${JSON.stringify(r.data)}`);
    const self = r.data.outing.members.find((x) => this.user && x.name.toLowerCase() === this.user.name.toLowerCase());
    const m = Object.fromEntries(r.data.outing.members.filter((x) => !mine || x !== self).map((x) => [x.name, x.id]));
    return { oid: r.data.id, m, self, outing: r.data.outing };
  }
}

export const expense = (m, paidBy, amount, who = Object.keys(m), extra = {}) => ({
  date: '2026-12-01', description: 'Lunch', paidBy: m[paidBy], amount, split: who.map((n) => ({ memberId: m[n] })), ...extra,
});
