import { describe, it, expect, beforeAll } from 'vitest';
import { Client, expense } from './client.js';

let c, T, U;

// Each block signs in as its own person so the suite itself stays under the 60 writes/minute limit.
async function as(email) {
  c = await new Client().login(email);
  T = await c.outing(['A', 'B', 'C'], 'Integrity');
  U = await c.outing(['X', 'Y'], 'Other outing');
}

const bad = async (body, field) => {
  const r = await c.post(`/api/outings/${T.oid}/expenses`, body);
  expect(r.status, JSON.stringify(r.data)).toBe(400);
  if (field) expect(r.data.error.details?.field).toBe(field);
  return r;
};

describe('validation', () => {
  beforeAll(() => as('valid@test.example'));
  it('rejects zero, negative, absurd and malformed amounts', async () => {
    for (const a of ['0', '-5', '10-20', '1e9', 'abc', '', '5/0', '(1', '9'.repeat(61), '100000000000']) await bad(expense(T.m, 'A', a), 'amount');
  });
  it('rejects impossible dates, empty descriptions and empty or duplicate splits', async () => {
    await bad(expense(T.m, 'A', '10', undefined, { date: '2026-02-30' }), 'date');
    await bad(expense(T.m, 'A', '10', undefined, { date: '19/09/2026' }), 'date');
    await bad(expense(T.m, 'A', '10', undefined, { description: '   ' }), 'description');
    await bad(expense(T.m, 'A', '10', undefined, { description: 'x'.repeat(121) }), 'description');
    await bad(expense(T.m, 'A', '10', []), 'split');
    await bad({ ...expense(T.m, 'A', '10'), split: [{ memberId: T.m.A }, { memberId: T.m.A }] }, 'split');
    await bad({ ...expense(T.m, 'A', '10'), split: [{ memberId: T.m.A, weight: 0 }] });
  });
  it('rejects people from another outing (payer or split)', async () => {
    let r = await c.post(`/api/outings/${T.oid}/expenses`, { ...expense(T.m, 'A', '10'), paidBy: U.m.X });
    expect(r.status).toBe(400);
    r = await c.post(`/api/outings/${T.oid}/expenses`, { ...expense(T.m, 'A', '10'), split: [{ memberId: U.m.X }] });
    expect(r.status).toBe(400);
    r = await c.post(`/api/outings/${T.oid}/transfers`, { from: T.m.A, to: U.m.Y, kind: 'paid', amount: '5' });
    expect(r.status).toBe(400);
  });
  it('rejects a payment from a person to themselves and unknown kinds', async () => {
    expect((await c.post(`/api/outings/${T.oid}/transfers`, { from: T.m.A, to: T.m.A, kind: 'paid', amount: '5' })).status).toBe(400);
    expect((await c.post(`/api/outings/${T.oid}/transfers`, { from: T.m.A, to: T.m.B, kind: 'gift', amount: '5' })).status).toBe(400);
  });
  it('rejects outings with fewer than two people or duplicate names (any case)', async () => {
    expect((await c.post('/api/outings', { name: 'x', members: [{ name: 'a' }] })).status).toBe(400);
    expect((await c.post('/api/outings', { name: 'x', members: [{ name: 'Ann' }, { name: 'ann' }] })).status).toBe(400);
    expect((await c.post('/api/outings', { name: '', members: [{ name: 'a' }, { name: 'b' }] })).status).toBe(400);
  });
  it('rejects wrong content types, invalid JSON and oversized bodies', async () => {
    expect((await c.post('/api/outings', 'name=x', { headers: { 'Content-Type': 'application/x-www-form-urlencoded' } })).status).toBe(415);
    expect((await c.post('/api/outings', '{not json')).status).toBe(400);
    expect((await c.post('/api/outings', JSON.stringify({ name: 'x'.repeat(40_000) }))).status).toBe(413);
  });
  it('stores amounts as exact paise and keeps the typed sum', async () => {
    const r = await c.post(`/api/outings/${T.oid}/expenses`, expense(T.m, 'A', '2,088 - 169 - 179'));
    expect(r.status).toBe(201);
    const e = r.data.outing.expenses.find((x) => x.id === r.data.id);
    expect(e.amountPaise).toBe(174000);
    expect(e.expr).toBe('2,088 - 169 - 179');
    await c.del(`/api/outings/${T.oid}/expenses/${e.id}?version=${e.version}`);
  });
});

describe('balances always add up', () => {
  beforeAll(() => as('sums@test.example'));
  it('splits that do not divide evenly still sum to the exact amount, and nets sum to zero', async () => {
    const o = await c.outing(['A', 'B', 'C'], 'Thirds');
    for (const a of ['100', '0.01', '0.02', '1000.01', '333.33']) await c.post(`/api/outings/${o.oid}/expenses`, expense(o.m, 'A', a));
    const r = await c.get(`/api/outings/${o.oid}`);
    const s = r.data.summary;
    for (const e of r.data.expenses) expect(Object.values(s.perExpense[e.id]).reduce((x, y) => x + y, 0)).toBe(e.amountPaise);
    expect(Object.values(s.net).reduce((x, y) => x + y, 0)).toBe(0);
    expect(s.total).toBe(10000 + 1 + 2 + 100001 + 33333);
  });
});

describe('concurrent edits', () => {
  beforeAll(() => as('conc@test.example'));
  it('a stale expense edit gets 409 and does not overwrite the newer one', async () => {
    const r = await c.post(`/api/outings/${T.oid}/expenses`, expense(T.m, 'A', '100'));
    const id = r.data.id;
    const v1 = r.data.outing.expenses.find((e) => e.id === id).version;
    const ok = await c.put(`/api/outings/${T.oid}/expenses/${id}`, { ...expense(T.m, 'A', '200'), version: v1 });
    expect(ok.status).toBe(200);
    const stale = await c.put(`/api/outings/${T.oid}/expenses/${id}`, { ...expense(T.m, 'A', '999'), version: v1 });
    expect(stale.status).toBe(409);
    const now = (await c.get(`/api/outings/${T.oid}`)).data.expenses.find((e) => e.id === id);
    expect(now.amountPaise).toBe(20000);
    expect((await c.del(`/api/outings/${T.oid}/expenses/${id}?version=${v1}`)).status).toBe(409);
    expect((await c.del(`/api/outings/${T.oid}/expenses/${id}?version=${now.version}`)).status).toBe(200);
  });

  it('two people pressing "Mark as paid" on the same payment at once record it only once', async () => {
    // the two people in the payment (friend pays Race) press it at once
    const race1 = await new Client().login('race@test.example', 'Race');
    const o = await race1.outing(['friend'], 'Race');
    await race1.post(`/api/outings/${o.oid}/expenses`, { ...expense(o.m, 'friend', '100'), paidBy: o.self.id, split: [{ memberId: o.self.id }, { memberId: o.m.friend }] });
    const race2 = await new Client().login('friend@test.example');
    const snap = (await race1.get(`/api/outings/${o.oid}`)).data;
    const pay = { ...snap.summary.settle[0], rev: snap.outing.rev };
    const results = await Promise.all([race1.post(`/api/outings/${o.oid}/settle`, pay), race2.post(`/api/outings/${o.oid}/settle`, pay)]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
    const after = (await race1.get(`/api/outings/${o.oid}`)).data;
    expect(after.transfers.filter((t) => t.kind === 'paid')).toHaveLength(1);
    expect(after.summary.settle).toHaveLength(0);
  });

  it('"Mark as paid" refuses an amount or pair that is not in the current settle-up list', async () => {
    const o = await c.outing(['B'], 'Settle check');   // B owes the signed-in person, who may mark it
    await c.post(`/api/outings/${o.oid}/expenses`, { ...expense(o.m, 'B', '100'), paidBy: o.self.id, split: [{ memberId: o.self.id }, { memberId: o.m.B }] });
    const snap = (await c.get(`/api/outings/${o.oid}`)).data;
    const s = snap.summary.settle[0];
    expect((await c.post(`/api/outings/${o.oid}/settle`, { ...s, amountPaise: s.amountPaise + 1, rev: snap.outing.rev })).status).toBe(409);
    expect((await c.post(`/api/outings/${o.oid}/settle`, { from: s.to, to: s.from, amountPaise: s.amountPaise, rev: snap.outing.rev })).status).toBe(409);
  });

  it('unchanged outings answer 304 to a poll with the last ETag', async () => {
    const r1 = await c.get(`/api/outings/${T.oid}`);
    const tag = r1.headers.get('etag');
    expect(tag).toBeTruthy();
    expect((await c.get(`/api/outings/${T.oid}`, { headers: { 'If-None-Match': tag } })).status).toBe(304);
    await c.post(`/api/outings/${T.oid}/transfers`, { from: T.m.A, to: T.m.B, kind: 'owes', amount: '1', note: 'etag' });
    expect((await c.get(`/api/outings/${T.oid}`, { headers: { 'If-None-Match': tag } })).status).toBe(200);
  });
});

describe('people and outings', () => {
  beforeAll(() => as('people@test.example'));
  it('a person used in an expense cannot be removed (409); an unused one can', async () => {
    const o = await c.outing(['A', 'B', 'C'], 'Members');
    await c.post(`/api/outings/${o.oid}/expenses`, expense(o.m, 'A', '10', ['A', 'B']));
    let r = await c.patch(`/api/outings/${o.oid}`, { name: 'Members', members: [{ id: o.m.A, name: 'A' }, { id: o.m.C, name: 'C' }, o.self], version: 1 });
    expect(r.status).toBe(409);
    expect(r.data.error.code).toBe('person_in_use');
    r = await c.patch(`/api/outings/${o.oid}`, { name: 'Members', members: [{ id: o.m.A, name: 'A' }, { id: o.m.B, name: 'B' }, o.self], version: 1 });
    expect(r.status).toBe(200);
    expect(r.data.outing.members.map((m) => m.name)).toEqual(['A', 'B', o.self.name]);
  });

  it('renames that swap two names work in one save', async () => {
    const o = await c.outing(['Ann', 'Bob'], 'Swap');
    const r = await c.patch(`/api/outings/${o.oid}`, { name: 'Swap', members: [{ id: o.m.Ann, name: 'Bob' }, { id: o.m.Bob, name: 'Ann' }, o.self], version: 1 });
    expect(r.status).toBe(200);
    expect(r.data.outing.members.find((m) => m.id === o.m.Ann).name).toBe('Bob');
  });

  it('deleting an outing removes all its records in one step', async () => {
    const o = await c.outing(['A', 'B'], 'Delete me');
    await c.post(`/api/outings/${o.oid}/expenses`, expense(o.m, 'A', '10'));
    await c.post(`/api/outings/${o.oid}/transfers`, { from: o.m.A, to: o.m.B, kind: 'owes', amount: '1' });
    expect((await c.del(`/api/outings/${o.oid}`)).status).toBe(204);
    expect((await c.get(`/api/outings/${o.oid}`)).status).toBe(404);
    expect((await c.get('/api/outings')).data.outings.map((x) => x.id)).not.toContain(o.oid);
  });
});

describe('rate limiting', () => {
  it('more than 60 writes a minute from one person get 429', async () => {
    const l = await new Client().login('limit@test.example');
    const o = await l.outing(['A', 'B'], 'Limit');
    // The limit counts per clock minute. A burst that straddles a minute boundary is split across two
    // windows and never reaches 60 in either, so start it well inside one (the burst takes about a second).
    const msLeft = 60_000 - (Date.now() % 60_000);
    if (msLeft < 15_000) await new Promise((r) => setTimeout(r, msLeft + 250));
    const statuses = [];
    for (let i = 0; i < 64; i++) statuses.push((await l.post(`/api/outings/${o.oid}/transfers`, { from: o.m.A, to: o.m.B, kind: 'owes', amount: '1' })).status);
    expect(statuses).toContain(429);
    expect(statuses.filter((s) => s === 201).length).toBeLessThanOrEqual(60);
  }, 30_000);
});
