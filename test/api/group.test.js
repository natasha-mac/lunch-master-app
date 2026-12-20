// Each outing is visible only to the people listed on it (matched to sign-in names, ignoring case).
// Everyone listed can open and change it; to anyone else it answers 404, as if it didn't exist.
import { describe, it, expect, beforeAll } from 'vitest';
import { Client, expense } from './client.js';

let asha, bilal, chen, T;

beforeAll(async () => {
  asha = await new Client().login('Asha');
  bilal = await new Client().login('Bilal');
  chen = await new Client().login('Chen');
  T = await asha.outing(['A', 'B', 'bilal'], 'Shared outing');   // Asha is added as its creator; Bilal by name (any case)
  await asha.post(`/api/outings/${T.oid}/expenses`, expense(T.m, 'A', '300', ['A', 'B']));
});

describe('outings are visible only to their people', () => {
  it('people on the list see the outing', async () => {
    expect((await bilal.get('/api/outings')).data.outings.map((o) => o.id)).toContain(T.oid);
    const r = await bilal.get(`/api/outings/${T.oid}`);
    expect(r.status).toBe(200);
    expect(r.data.expenses).toHaveLength(1);
  });

  it('someone not on the list can’t see it, open it or change it (404 everywhere)', async () => {
    expect((await chen.get('/api/outings')).data.outings.map((o) => o.id)).not.toContain(T.oid);
    const e = (await asha.get(`/api/outings/${T.oid}`)).data.expenses[0];
    const tries = [
      chen.get(`/api/outings/${T.oid}`),
      chen.get(`/api/outings/${T.oid}/activity`),
      chen.req('GET', `/api/outings/${T.oid}/export`),
      chen.patch(`/api/outings/${T.oid}`, { name: 'Mine now', members: [{ name: 'Chen' }, { name: 'X' }], version: 1 }),
      chen.post(`/api/outings/${T.oid}/expenses`, expense(T.m, 'A', '1')),
      chen.put(`/api/outings/${T.oid}/expenses/${e.id}`, { ...expense(T.m, 'A', '1'), version: e.version }),
      chen.del(`/api/outings/${T.oid}/expenses/${e.id}?version=${e.version}`),
      chen.post(`/api/outings/${T.oid}/transfers`, { from: T.m.A, to: T.m.B, kind: 'paid', amount: '1' }),
      chen.post(`/api/outings/${T.oid}/settle`, { from: T.m.B, to: T.m.A, amountPaise: 15000, rev: 1 }),
      chen.del(`/api/outings/${T.oid}`),
    ];
    for (const r of await Promise.all(tries)) {
      expect(r.status).toBe(404);
      expect(r.data.error.code).toBe('not_found');
    }
    const after = (await asha.get(`/api/outings/${T.oid}`)).data;
    expect(after.outing.name).toBe('Shared outing');
    expect(after.expenses).toHaveLength(1);
  });

  it('adding someone to the list shares the outing with them; removing them takes it away', async () => {
    const o = await asha.outing(['P', 'Q'], 'Changing list');
    expect((await chen.get(`/api/outings/${o.oid}`)).status).toBe(404);
    let r = await asha.patch(`/api/outings/${o.oid}`, { name: 'Changing list', members: [{ id: o.m.P, name: 'P' }, { id: o.m.Q, name: 'Q' }, o.self, { name: 'CHEN' }], version: 1 });
    expect(r.status).toBe(200);
    expect((await chen.get(`/api/outings/${o.oid}`)).status).toBe(200);
    expect((await chen.get('/api/outings')).data.outings.map((x) => x.id)).toContain(o.oid);
    const v = r.data.outing.outing.version;
    r = await asha.patch(`/api/outings/${o.oid}`, { name: 'Changing list', members: [{ id: o.m.P, name: 'P' }, { id: o.m.Q, name: 'Q' }, o.self], version: v });
    expect(r.status).toBe(200);
    expect((await chen.get(`/api/outings/${o.oid}`)).status).toBe(404);
  });

  it('a creator who leaves themselves off the list doesn’t see the outing', async () => {
    const r = await chen.post('/api/outings', { name: 'For others', members: [{ name: 'Asha' }, { name: 'Bilal' }] });
    expect(r.status).toBe(201);
    expect((await chen.get(`/api/outings/${r.data.id}`)).status).toBe(404);
    expect((await asha.get(`/api/outings/${r.data.id}`)).status).toBe(200);
  });

  it('everyone listed can add and edit; the app records who did what', async () => {
    const add = await bilal.post(`/api/outings/${T.oid}/expenses`, expense(T.m, 'B', '90', ['A', 'B']));
    expect(add.status).toBe(201);
    const first = add.data.outing.expenses.find((e) => e.id === add.data.id);
    expect(first.createdByName).toBe('Bilal');
    const ed = await asha.put(`/api/outings/${T.oid}/expenses/${first.id}`, { ...expense(T.m, 'B', '95', ['A', 'B']), version: first.version });
    expect(ed.status).toBe(200);
    const after = ed.data.outing.expenses.find((e) => e.id === first.id);
    expect(after.createdByName).toBe('Bilal');
    expect(after.updatedByName).toBe('Asha');
    const act = await asha.get(`/api/outings/${T.oid}/activity`);
    expect(act.data.activity.some((a) => a.userName === 'Bilal' && a.entity === 'expense' && a.action === 'create')).toBe(true);
    expect(act.data.activity.some((a) => a.userName === 'Asha' && a.entity === 'expense' && a.action === 'update')).toBe(true);
  });

  it('anyone listed can delete an outing', async () => {
    const o = await asha.outing(['P', 'Bilal'], 'Temporary');
    expect((await chen.del(`/api/outings/${o.oid}`)).status).toBe(404);
    expect((await bilal.del(`/api/outings/${o.oid}`)).status).toBe(204);
    expect((await asha.get(`/api/outings/${o.oid}`)).status).toBe(404);
  });

  it('only the payer or the receiver can mark a payment as paid, record one or remove one', async () => {
    // Bilal owes Asha; Chen is on the outing but not in that payment
    const o = await asha.outing(['Bilal', 'Chen'], 'Who pays');
    await asha.post(`/api/outings/${o.oid}/expenses`, { ...expense(o.m, 'Bilal', '100'), paidBy: o.self.id, split: [{ memberId: o.self.id }, { memberId: o.m.Bilal }] });
    const snap = (await chen.get(`/api/outings/${o.oid}`)).data;
    const pay = { ...snap.summary.settle[0], rev: snap.outing.rev };
    expect([pay.from, pay.to]).toEqual([o.m.Bilal, o.self.id]);

    let r = await chen.post(`/api/outings/${o.oid}/settle`, pay);
    expect(r.status).toBe(403);
    expect(r.data.error.code).toBe('not_involved');
    expect((await chen.post(`/api/outings/${o.oid}/transfers`, { from: o.m.Bilal, to: o.self.id, kind: 'paid', amount: '50' })).status).toBe(403);
    expect((await chen.get(`/api/outings/${o.oid}`)).data.transfers).toHaveLength(0);

    r = await bilal.post(`/api/outings/${o.oid}/settle`, pay);          // the payer marks it
    expect(r.status).toBe(201);
    const paidId = r.data.id;
    expect((await chen.del(`/api/outings/${o.oid}/transfers/${paidId}`)).status).toBe(403);
    expect((await asha.del(`/api/outings/${o.oid}/transfers/${paidId}`)).status).toBe(200);   // the receiver may undo it
    expect((await asha.post(`/api/outings/${o.oid}/transfers`, { from: o.m.Bilal, to: o.self.id, kind: 'paid', amount: '50' })).status).toBe(201);

    // "owes" adjustments (bets, loans) stay open to everyone on the outing
    const owes = await chen.post(`/api/outings/${o.oid}/transfers`, { from: o.m.Bilal, to: o.self.id, kind: 'owes', amount: '10', note: 'bet' });
    expect(owes.status).toBe(201);
    expect((await chen.del(`/api/outings/${o.oid}/transfers/${owes.data.id}`)).status).toBe(200);
  });

  it('the people endpoint lists sign-in names for suggestions', async () => {
    const r = await chen.get('/api/people');
    expect(r.status).toBe(200);
    expect(r.data.names).toEqual(expect.arrayContaining(['Asha', 'Bilal', 'Chen']));
  });

  it('made-up outing ids answer 404', async () => {
    expect((await asha.get('/api/outings/doesnotexist')).status).toBe(404);
    expect((await asha.get('/api/outings/bad%20id')).status).toBe(404);
  });

  it('the old sharing endpoints are gone', async () => {
    expect((await asha.post(`/api/outings/${T.oid}/invites`)).status).toBe(404);
    expect((await asha.post('/api/invites/accept', { token: 'x'.repeat(32) })).status).toBe(404);
  });
});
