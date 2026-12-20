// The Krishnagiri workbook, entered through the real API, must settle the same way Excel did.
import { describe, it, expect, beforeAll } from 'vitest';
import { Client } from './client.js';
import { members, expenses, transfers, excelSettlement, excelTotalRupees } from '../fixtures/krishnagiri.js';

let c, oid, data;

beforeAll(async () => {
  c = await new Client().login('golden@test.example', 'Golden');
  // The signed-in person is listed too (with no expenses), so the outing is visible to them.
  const r = await c.post('/api/outings', { name: 'Krishnagiri', members: [...members.map((m) => ({ name: m.name })), { name: 'Golden' }] });
  oid = r.data.id;
  const map = Object.fromEntries(members.map((m) => [m.id, r.data.outing.members.find((x) => x.name === m.name).id]));
  for (const e of expenses) {
    const x = await c.post(`/api/outings/${oid}/expenses`, {
      date: e.date, description: e.description, paidBy: map[e.paidBy], amount: e.expr, split: e.shares.map((s) => ({ memberId: map[s.memberId], weight: s.weight })),
    });
    expect(x.status).toBe(201);
  }
  for (const t of transfers) {
    expect((await c.post(`/api/outings/${oid}/transfers`, { from: map[t.from], to: map[t.to], kind: t.kind, amount: t.amount, note: t.note })).status).toBe(201);
  }
  data = (await c.get(`/api/outings/${oid}`)).data;
});

describe('Krishnagiri workbook through the API', () => {
  it('total matches the workbook', () => {
    expect(data.summary.total).toBe(excelTotalRupees * 100);
  });

  it('settle-up has the same payments as the workbook, each within 1 paisa', () => {
    const name = (id) => data.members.find((m) => m.id === id).name;
    const got = data.summary.settle.map((s) => [name(s.from), name(s.to), s.amountPaise]);
    expect(got.map(([f, t]) => `${f}>${t}`).sort()).toEqual(excelSettlement.map(([f, t]) => `${f}>${t}`).sort());
    for (const [f, t, rupees] of excelSettlement) {
      const row = got.find(([a, b]) => a === f && b === t);
      expect(Math.abs(row[2] - rupees * 100), `${f} → ${t}`).toBeLessThanOrEqual(1);
    }
  });

  it('CSV export has every expense and neutralises spreadsheet formulas', async () => {
    await c.post(`/api/outings/${oid}/expenses`, { date: '2026-09-20', description: '=HYPERLINK("http://x")', paidBy: data.members[0].id, amount: '1', split: [{ memberId: data.members[0].id }] });
    const res = await c.req('GET', `/api/outings/${oid}/export?format=csv`, undefined, { raw: true });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-disposition')).toContain('Krishnagiri.csv');
    const csv = await res.text();
    expect(csv).toContain('Sat Breakfast');
    expect(csv).toContain(`"'=HYPERLINK(""http://x"")"`);
    expect(csv).not.toMatch(/(^|,)=HYPERLINK/m);
  });

  it('JSON export round-trips the data without session details', async () => {
    const r = await c.get(`/api/outings/${oid}/export?format=json`);
    expect(r.status).toBe(200);
    expect(r.data.expenses.length).toBe(expenses.length + 1);
    expect(r.data.access).toBeUndefined();
  });
});
