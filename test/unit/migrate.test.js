// The artifact → database migration, on a synthetic export encrypted the same way the old app did it.
import { describe, it, expect, beforeAll } from 'vitest';
import { webcrypto as crypto } from 'node:crypto';
import { decryptExport, convert, reconcile, toSql } from '../../scripts/migrate-from-artifact.mjs';
import * as K from '../fixtures/krishnagiri.js';

const PW = 'Test-pass-9!';
const b64 = (u) => Buffer.from(u).toString('base64');

async function seal(key, obj) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(JSON.stringify(obj)));
  return { v: 1, iv: b64(iv), ct: b64(new Uint8Array(ct)) };
}

/** Build an export exactly like the old app stored it: rupee floats, split maps, encrypted per record. */
async function buildExport({ extraDocs = {}, corrupt = false } = {}) {
  const salt = b64(crypto.getRandomValues(new Uint8Array(16)));
  const iter = 1000;
  const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(PW), 'PBKDF2', false, ['deriveKey']);
  const key = await crypto.subtle.deriveKey({ name: 'PBKDF2', salt: Buffer.from(salt, 'base64'), iterations: iter, hash: 'SHA-256' }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt']);
  const tid = 'tkrish01';
  const docs = {
    [`trips/${tid}`]: await seal(key, { name: 'Krishnagiri', cur: '₹', members: K.members, created: 1 }),
  };
  for (const [i, e] of K.expenses.entries()) {
    const amount = Math.round(Function(`return ${e.expr}`)() * 100) / 100;
    docs[`trips/${tid}/expenses/${e.id}`] = await seal(key, {
      date: e.date, desc: e.description, paidBy: e.paidBy, expr: e.expr, amount,
      split: Object.fromEntries(e.shares.map((s) => [s.memberId, 1])), created: 100 + i,
    });
  }
  for (const t of K.transfers) docs[`trips/${tid}/transfers/${t.id}`] = await seal(key, { from: t.from, to: t.to, kind: t.kind, amount: Number(t.amount), note: t.note, date: '2026-09-19', created: 500 });
  for (const [p, v] of Object.entries(extraDocs)) docs[p] = await seal(key, v);
  if (corrupt) docs[`trips/${tid}/expenses/broken`] = { v: 1, iv: b64(new Uint8Array(12)), ct: b64(new Uint8Array(40)) };
  return { salt, iter, check: await seal(key, { ok: 'lunch-master' }), docs };
}

describe('migration from the old artifact', () => {
  let exp;
  beforeAll(async () => { exp = await buildExport(); });

  it('refuses a wrong password', async () => {
    await expect(decryptExport(exp, 'wrong')).rejects.toThrow(/Wrong password/);
  });

  it('converts every record and reconciles with the old arithmetic (total exact, balances within 1 paisa)', async () => {
    const { records, failed } = await decryptExport(exp, PW);
    expect(failed).toEqual([]);
    const { outings, problems } = convert(records);
    expect(problems).toEqual([]);
    expect(outings).toHaveLength(1);
    const o = outings[0];
    expect(o.expenses).toHaveLength(13);
    expect(o.transfers).toHaveLength(1);
    const r = reconcile(o);
    expect(r.totalOk).toBe(true);
    expect(r.totalNewPaise).toBe(K.excelTotalRupees * 100);
    expect(r.balancesOk).toBe(true);
    expect(r.settle).toHaveLength(K.excelSettlement.length);
  });

  it('reports records that cannot be decrypted instead of dropping them', async () => {
    const bad = await buildExport({ corrupt: true });
    const { failed } = await decryptExport(bad, PW);
    expect(failed).toEqual(['trips/tkrish01/expenses/broken']);
  });

  it('flags invalid old records (negative amount, split with nobody, unknown payer)', async () => {
    const withBad = await buildExport({
      extraDocs: {
        'trips/tkrish01/expenses/neg': { date: '2026-09-19', desc: 'Refund', paidBy: 'm1', expr: '-50', amount: -50, split: { m1: 1 }, created: 900 },
        'trips/tkrish01/expenses/nobody': { date: '2026-09-19', desc: 'Ghost', paidBy: 'm1', expr: '10', amount: 10, split: {}, created: 901 },
        'trips/tkrish01/expenses/gone': { date: '2026-09-19', desc: 'Old friend', paidBy: 'm99', expr: '10', amount: 10, split: { m1: 1 }, created: 902 },
      },
    });
    const { records } = await decryptExport(withBad, PW);
    const { problems } = convert(records);
    expect(problems.some((p) => p.includes('Refund') && p.includes('not above zero'))).toBe(true);
    expect(problems.some((p) => p.includes('Ghost') && p.includes('nobody'))).toBe(true);
    expect(problems.some((p) => p.includes('Old friend') && p.includes('no longer in the outing'))).toBe(true);
  });

  it('writes SQL that starts with guards and escapes quotes', async () => {
    const { records } = await decryptExport(exp, PW);
    const { outings } = convert(records);
    outings[0].name = "Raj's trip";
    const sql = toSql(outings, 'Meera');
    const lines = sql.split('\n');
    const firstWrite = lines.findIndex((l) => l.startsWith('INSERT INTO outings'));
    const guards = lines.filter((l) => l.startsWith('INSERT INTO _guard'));
    expect(guards).toHaveLength(1);
    expect(lines.findIndex((l) => l.startsWith('INSERT OR IGNORE INTO users'))).toBeLessThan(firstWrite);
    expect(lines.findIndex((l) => l.startsWith('INSERT INTO _guard'))).toBeLessThan(firstWrite);
    expect(sql).toContain("'Raj''s trip'");
    expect(sql.match(/INSERT INTO expenses /g)).toHaveLength(13);
  });
});
