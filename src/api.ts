// JSON API. Every route needs someone signed in with the group code and their PIN. Each outing is
// visible only to the people listed on it (by sign-in name); they can all open and change it, and every
// change is recorded in the history. To anyone else an outing answers 404, as if it didn't exist.

import { Env, HttpError, json, readJson, assertSameOrigin, withHeaders } from './http';
import { requireUser, User } from './auth';
import * as db from './db';
import { outingInput, expenseInput, transferInput, settleInput, id as checkId, int } from './validate';
// @ts-ignore: shared plain-JS module, also served to the browser
import { computeOuting } from '../public/js/shared/settle.js';

const WRITE_LIMIT = 60;        // writes per user per minute
const MAX_OUTINGS = 500;       // in total, protects the free-tier database
const MAX_EXPENSES = 2000;     // per outing
const MAX_TRANSFERS = 1000;    // per outing

type Ctx = { env: Env; req: Request; url: URL; user: User; params: string[] };
type Handler = (c: Ctx) => Promise<Response>;
const routes: { method: string; pattern: RegExp; handler: Handler }[] = [];
const route = (method: string, path: string, handler: Handler) =>
  routes.push({ method, pattern: new RegExp('^' + path.replace(/:\w+/g, '([A-Za-z0-9_-]{1,64})') + '$'), handler });

const today = () => new Date().toISOString().slice(0, 10);

async function access(c: Ctx, outingId: string) {
  const a = await db.outingState(c.env, outingId, c.user.name);
  if (!a) throw new HttpError(404, 'not_found', 'That outing doesn’t exist or isn’t shared with you.');
  return a;
}

async function body(c: Ctx) {
  return readJson(c.req);
}

async function full(env: Env, outingId: string, userId: string) {
  const data = await db.loadOuting(env, outingId);
  if (!data) throw new HttpError(404, 'not_found', 'That outing no longer exists.');
  const summary = computeOuting({
    members: data.members,
    expenses: data.expenses as never,
    transfers: data.transfers as never,
  });
  return { ...data, me: userId, summary };
}

// ---------------------------------------------------------------- account

route('GET', '/api/me', async (c) => json({ user: c.user }));

// ---------------------------------------------------------------- outings

route('GET', '/api/outings', async (c) => json({ outings: await db.listOutings(c.env, c.user.name) }));

// Sign-in names, so the outing dialog can suggest the exact names people use.
route('GET', '/api/people', async (c) => json({ names: await db.listUserNames(c.env) }));

route('POST', '/api/outings', async (c) => {
  const input = outingInput(await body(c), false);
  const n = await c.env.DB.prepare('SELECT COUNT(*) AS n FROM outings').first<{ n: number }>();
  if ((n?.n ?? 0) >= MAX_OUTINGS) throw new HttpError(422, 'limit_reached', `Lunch Master can hold at most ${MAX_OUTINGS} outings. Delete an old one first.`);
  const id = await db.createOuting(c.env, c.user, input);
  return json({ id, outing: await full(c.env, id, c.user.id) }, 201);
});

route('GET', '/api/outings/:id', async (c) => {
  const [oid] = c.params;
  const a = await access(c, oid);
  const etag = `W/"${a.rev}"`;
  if (c.req.headers.get('If-None-Match') === etag) {
    return withHeaders(new Response(null, { status: 304, headers: { ETag: etag, 'Cache-Control': 'no-cache, private' } }));
  }
  return json(await full(c.env, oid, c.user.id), 200, { ETag: etag, 'Cache-Control': 'no-cache, private' });
});

route('PATCH', '/api/outings/:id', async (c) => {
  const [oid] = c.params;
  await access(c, oid);
  await db.updateOuting(c.env, c.user, oid, outingInput(await body(c), true));
  return json({ id: oid, outing: await full(c.env, oid, c.user.id) });
});

route('DELETE', '/api/outings/:id', async (c) => {
  const [oid] = c.params;
  await access(c, oid);
  await db.deleteOuting(c.env, c.user, oid);
  return json(null, 204);
});

// ---------------------------------------------------------------- expenses

route('POST', '/api/outings/:id/expenses', async (c) => {
  const [oid] = c.params;
  await access(c, oid);
  const input = expenseInput(await body(c), false);
  const n = await c.env.DB.prepare('SELECT COUNT(*) AS n FROM expenses WHERE outing_id = ?').bind(oid).first<{ n: number }>();
  if ((n?.n ?? 0) >= MAX_EXPENSES) throw new HttpError(422, 'limit_reached', `An outing can hold at most ${MAX_EXPENSES} expenses.`);
  const id = await db.createExpense(c.env, c.user, oid, input);
  return json({ id, outing: await full(c.env, oid, c.user.id) }, 201);
});

route('PUT', '/api/outings/:id/expenses/:eid', async (c) => {
  const [oid, eid] = c.params;
  await access(c, oid);
  await db.updateExpense(c.env, c.user, oid, eid, expenseInput(await body(c), true));
  return json({ id: eid, outing: await full(c.env, oid, c.user.id) });
});

route('DELETE', '/api/outings/:id/expenses/:eid', async (c) => {
  const [oid, eid] = c.params;
  await access(c, oid);
  const version = Number(c.url.searchParams.get('version'));
  await db.deleteExpense(c.env, c.user, oid, eid, int(version, 'version', 1, Number.MAX_SAFE_INTEGER));
  return json({ outing: await full(c.env, oid, c.user.id) });
});

// ---------------------------------------------------------------- adjustments and payments

async function transferRoom(c: Ctx, oid: string) {
  const n = await c.env.DB.prepare('SELECT COUNT(*) AS n FROM transfers WHERE outing_id = ?').bind(oid).first<{ n: number }>();
  if ((n?.n ?? 0) >= MAX_TRANSFERS) throw new HttpError(422, 'limit_reached', `An outing can hold at most ${MAX_TRANSFERS} adjustments.`);
}

/** A payment ("paid") is recorded or removed only by the person who paid or the person who received it. */
async function mustBeInPayment(c: Ctx, oid: string, from: string, to: string) {
  if ((await db.inPayment(c.env, oid, from, to, c.user.name)) === false) {
    throw new HttpError(403, 'not_involved', 'Only the person who paid or the person who was paid can mark a payment as paid or remove it.');
  }
}

route('POST', '/api/outings/:id/transfers', async (c) => {
  const [oid] = c.params;
  await access(c, oid);
  const input = transferInput(await body(c), today());
  if (input.kind === 'paid') await mustBeInPayment(c, oid, input.from, input.to);
  await transferRoom(c, oid);
  const id = await db.createTransfer(c.env, c.user, oid, input);
  return json({ id, outing: await full(c.env, oid, c.user.id) }, 201);
});

route('DELETE', '/api/outings/:id/transfers/:tid', async (c) => {
  const [oid, tid] = c.params;
  await access(c, oid);
  const t = await db.transferParties(c.env, oid, tid);
  if (t?.kind === 'paid') await mustBeInPayment(c, oid, t.from, t.to);
  await db.deleteTransfer(c.env, c.user, oid, tid);
  return json({ outing: await full(c.env, oid, c.user.id) });
});

/** "Mark paid": records one suggested payment, only if the suggestion is still current. */
route('POST', '/api/outings/:id/settle', async (c) => {
  const [oid] = c.params;
  const a = await access(c, oid);
  const s = settleInput(await body(c));
  await mustBeInPayment(c, oid, s.from, s.to);
  if (s.rev !== a.rev) throw new HttpError(409, 'conflict', 'The balances changed since you loaded them. Check the updated list and try again.');
  const data = await full(c.env, oid, c.user.id);
  const match = (data.summary.settle as { from: string; to: string; amountPaise: number }[])
    .find((p) => p.from === s.from && p.to === s.to && p.amountPaise === s.amountPaise);
  if (!match) throw new HttpError(409, 'conflict', 'That payment is no longer in the settle-up list. Check the updated list.');
  await transferRoom(c, oid);
  const id = await db.createTransfer(c.env, c.user, oid,
    { from: s.from, to: s.to, kind: 'paid', paise: s.amountPaise, note: 'Settle-up payment', date: today() }, s.rev);
  return json({ id, outing: await full(c.env, oid, c.user.id) }, 201);
});

// ---------------------------------------------------------------- history and export

route('GET', '/api/outings/:id/activity', async (c) => {
  const [oid] = c.params;
  await access(c, oid);
  return json({ activity: await db.activity(c.env, oid) });
});

const csvCell = (v: unknown): string => {
  let s = String(v ?? '');
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`; // stop spreadsheet formula injection
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const rupees = (p: number) => (p / 100).toFixed(2);

route('GET', '/api/outings/:id/export', async (c) => {
  const [oid] = c.params;
  await access(c, oid);
  const data = await full(c.env, oid, c.user.id);
  const format = c.url.searchParams.get('format') || 'json';
  const slug = String(data.outing.name).replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'outing';
  if (format === 'json') {
    const { me: _m, ...rest } = data;
    return json(rest, 200, { 'Content-Disposition': `attachment; filename="${slug}.json"` });
  }
  if (format !== 'csv') throw new HttpError(400, 'validation_failed', 'format must be json or csv.', { field: 'format' });
  const name = new Map(data.members.map((m) => [m.id, m.name]));
  const rows: unknown[][] = [['Date', 'Description', 'Paid by', 'Amount', ...data.members.map((m) => `${m.name} share`), 'Added by']];
  for (const e of data.expenses as Record<string, unknown>[]) {
    const per = (data.summary.perExpense as Record<string, Record<string, number>>)[e.id as string] || {};
    rows.push([e.date, e.description, name.get(e.paidBy as string), rupees(e.amountPaise as number),
      ...data.members.map((m) => rupees(per[m.id] || 0)), e.createdByName]);
  }
  rows.push([]);
  rows.push(['Adjustments']);
  rows.push(['Date', 'From', 'To', 'Type', 'Amount', 'Note']);
  for (const t of data.transfers as Record<string, unknown>[]) {
    rows.push([t.date, name.get(t.from as string), name.get(t.to as string), t.kind === 'paid' ? 'paid' : 'owes', rupees(t.amountPaise as number), t.note]);
  }
  rows.push([]);
  rows.push(['Settle up']);
  rows.push(['From', 'To', 'Amount']);
  for (const s of data.summary.settle as { from: string; to: string; amountPaise: number }[]) {
    rows.push([name.get(s.from), name.get(s.to), rupees(s.amountPaise)]);
  }
  const csv = '﻿' + rows.map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
  return withHeaders(new Response(csv, {
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="${slug}.csv"`,
      'Cache-Control': 'no-store',
    },
  }));
});

// ---------------------------------------------------------------- dispatcher

export async function handleApi(env: Env, req: Request, url: URL): Promise<Response> {
  if (url.pathname === '/api/health' && req.method === 'GET') {
    const ok = await env.DB.prepare('SELECT 1 AS ok').first<{ ok: number }>().then((r) => r?.ok === 1).catch(() => false);
    return json({ ok, env: env.APP_ENV }, ok ? 200 : 503);
  }
  let pathMatched = false;
  for (const r of routes) {
    const m = r.pattern.exec(url.pathname);
    if (!m) continue;
    pathMatched = true;
    if (r.method !== req.method) continue;
    assertSameOrigin(req);
    const user = await requireUser(env, req);
    if (req.method !== 'GET') await db.rateLimit(env, `write:${user.id}`, WRITE_LIMIT, 60);
    for (const p of m.slice(1)) checkId(p, 'id');
    return r.handler({ env, req, url, user, params: m.slice(1) });
  }
  if (pathMatched) throw new HttpError(405, 'method_not_allowed', 'Method not allowed.');
  throw new HttpError(404, 'not_found', 'Not found.');
}
