import { describe, it, expect } from 'vitest';
import { computeOuting, splitAmount, settleUp } from '../../public/js/shared/settle.js';
import { parseAmount } from '../../public/js/shared/money.js';
import * as K from '../fixtures/krishnagiri.js';

const krishnagiri = () => ({
  members: K.members,
  expenses: K.expenses.map((e) => ({ ...e, amountPaise: parseAmount(e.expr) })),
  transfers: K.transfers.map((t) => ({ ...t, amountPaise: parseAmount(t.amount) })),
});

describe('golden: Krishnagiri_Split.xlsm', () => {
  const r = computeOuting(krishnagiri());
  const name = (id) => K.members.find((m) => m.id === id).name;

  it('total matches the workbook', () => {
    expect(r.total).toBe(K.excelTotalRupees * 100);
  });

  it('suggests the same payments as the workbook, each within 1 paisa', () => {
    // The workbook keeps fractional paise; the app works in whole paise, so each payment may
    // differ from the workbook's by at most one paisa. Pairs must be identical.
    const got = r.settle.map((s) => [name(s.from), name(s.to), s.amountPaise]);
    const want = K.excelSettlement.map(([f, t, rupees]) => [f, t, rupees * 100]);
    expect(got.map(([f, t]) => f + '>' + t).sort()).toEqual(want.map(([f, t]) => f + '>' + t).sort());
    for (const [f, t, paise] of got) {
      const w = want.find(([wf, wt]) => wf === f && wt === t);
      expect(Math.abs(paise - w[2])).toBeLessThanOrEqual(1);
    }
  });

  it('gives the same result whatever ids the expenses have (ids from the database are random)', () => {
    for (const prefix of ['x', 'kk_', 'Zq9-']) {
      const o = krishnagiri();
      o.expenses = o.expenses.map((e, i) => ({ ...e, id: prefix + (i * 7919).toString(36) }));
      expect(computeOuting(o).settle).toEqual(r.settle);
    }
  });

  it('balances sum to exactly zero and the settle-up clears every balance', () => {
    expect(Object.values(r.net).reduce((a, b) => a + b, 0)).toBe(0);
    const left = { ...r.net };
    for (const s of r.settle) { left[s.from] += s.amountPaise; left[s.to] -= s.amountPaise; }
    expect(Object.values(left).every((v) => v === 0)).toBe(true);
  });
});

describe('splitAmount', () => {
  it('splits in whole paise that add up exactly', () => {
    const parts = ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((m) => ({ memberId: m, weight: 1 }));
    const m = splitAmount(119600, parts, 'e00');
    expect([...m.values()].reduce((a, b) => a + b, 0)).toBe(119600);
    expect(Math.max(...m.values()) - Math.min(...m.values())).toBeLessThanOrEqual(1);
  });
  it('respects weights', () => {
    const m = splitAmount(30000, [{ memberId: 'a', weight: 2 }, { memberId: 'b', weight: 1 }], 'x');
    expect(m.get('a')).toBe(20000);
    expect(m.get('b')).toBe(10000);
  });
  it('rotates who absorbs leftover paise between expenses', () => {
    const parts = ['a', 'b', 'c'].map((m) => ({ memberId: m, weight: 1 }));
    const winners = new Set();
    for (let i = 0; i < 30; i++) {
      const m = splitAmount(100, parts, 'exp' + i); // 100 / 3 → one person gets 34
      winners.add([...m].find(([, v]) => v === 34)[0]);
    }
    expect(winners.size).toBe(3);
  });
  it('rejects zero, negative and fractional amounts and empty splits', () => {
    expect(() => splitAmount(0, [{ memberId: 'a', weight: 1 }])).toThrow();
    expect(() => splitAmount(-5, [{ memberId: 'a', weight: 1 }])).toThrow();
    expect(() => splitAmount(10.5, [{ memberId: 'a', weight: 1 }])).toThrow();
    expect(() => splitAmount(100, [])).toThrow();
  });
});

describe('settleUp', () => {
  it('matches the macro on ties: the earlier member wins', () => {
    expect(settleUp(['a', 'b', 'c'], { a: -100, b: -100, c: 200 })).toEqual([
      { from: 'a', to: 'c', amountPaise: 100 },
      { from: 'b', to: 'c', amountPaise: 100 },
    ]);
  });
  it('returns nothing when everyone is square', () => {
    expect(settleUp(['a', 'b'], { a: 0, b: 0 })).toEqual([]);
  });
});

describe('adjustments', () => {
  const members = [{ id: 'a' }, { id: 'b' }];
  it('"paid" moves the payer towards square', () => {
    const r = computeOuting({ members, expenses: [{ id: 'e', paidBy: 'b', amountPaise: 1000, shares: [{ memberId: 'a', weight: 1 }, { memberId: 'b', weight: 1 }] }], transfers: [{ from: 'a', to: 'b', kind: 'paid', amountPaise: 500 }] });
    expect(r.net).toEqual({ a: 0, b: 0 });
    expect(r.settle).toEqual([]);
  });
  it('"owes" adds a debt outside the bills', () => {
    const r = computeOuting({ members, expenses: [], transfers: [{ from: 'a', to: 'b', kind: 'owes', amountPaise: 700 }] });
    expect(r.settle).toEqual([{ from: 'a', to: 'b', amountPaise: 700 }]);
  });
  it('ignores transfers to people no longer in the outing', () => {
    const r = computeOuting({ members, expenses: [], transfers: [{ from: 'a', to: 'zz', kind: 'owes', amountPaise: 700 }] });
    expect(r.settle).toEqual([]);
  });
});

describe('property: random outings always balance', () => {
  let seed = 42;
  const rnd = (n) => { seed = (seed * 16807) % 2147483647; return seed % n; };
  it('net sums to zero, settle-up clears everything, at most n−1 payments', () => {
    for (let run = 0; run < 500; run++) {
      const n = 2 + rnd(12);
      const members = Array.from({ length: n }, (_, i) => ({ id: 'm' + i }));
      const expenses = Array.from({ length: rnd(40) }, (_, i) => {
        const shares = members.filter(() => rnd(3) > 0).map((m) => ({ memberId: m.id, weight: 1 + rnd(3) }));
        if (!shares.length) shares.push({ memberId: members[0].id, weight: 1 });
        return { id: 'e' + i, paidBy: members[rnd(n)].id, amountPaise: 1 + rnd(5_000_000), shares };
      });
      const transfers = Array.from({ length: rnd(4) }, () => {
        const a = rnd(n); const b = (a + 1 + rnd(n - 1)) % n;
        return { from: 'm' + a, to: 'm' + b, kind: rnd(2) ? 'paid' : 'owes', amountPaise: 1 + rnd(100000) };
      });
      const r = computeOuting({ members, expenses, transfers });
      expect(Object.values(r.net).reduce((x, y) => x + y, 0)).toBe(0);
      const left = { ...r.net };
      for (const s of r.settle) {
        expect(s.amountPaise).toBeGreaterThan(0);
        left[s.from] += s.amountPaise; left[s.to] -= s.amountPaise;
      }
      expect(Object.values(left).every((v) => v === 0)).toBe(true);
      expect(r.settle.length).toBeLessThanOrEqual(Math.max(0, n - 1));
      for (const e of expenses) {
        expect(Object.values(r.perExpense[e.id]).reduce((x, y) => x + y, 0)).toBe(e.amountPaise);
      }
      // every person's share is their exact fair share, rounded to within 1 paisa
      for (const m of members) {
        const exact = expenses.reduce((a, e) => {
          const W = e.shares.reduce((x, s) => x + s.weight, 0);
          return a + (e.amountPaise * (e.shares.find((s) => s.memberId === m.id)?.weight ?? 0)) / W;
        }, 0);
        expect(Math.abs(r.share[m.id] - exact)).toBeLessThan(1);
      }
      expect(Object.values(r.share).reduce((x, y) => x + y, 0)).toBe(r.total);
    }
  });
});
