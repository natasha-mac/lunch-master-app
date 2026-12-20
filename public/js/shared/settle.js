// Balances and settle-up, shared by the browser and the Worker. All amounts are integer paise.
//
// Same method as the original workbook (Krishnagiri_Split.xlsm):
//   share  = amount × weight / Σweights      (Spend sheet; weights are 1 or 0 there)
//   net    = paid − share (+ adjustments)    (Summary sheet)
//   settle = repeatedly: largest debtor pays largest creditor   (GenerateSettlement macro)
// Difference from the workbook: money is whole paise. Each person's TOTAL share is their exact fair
// share (the workbook's figure) rounded with the largest-remainder method, so shares add up to the
// total exactly and every balance is within 1 paisa of the workbook, whatever order or ids expenses have.
// Per-expense splits (shown in the table and export) are rounded the same way within each expense,
// with ties rotated by a hash of the expense id so the same person does not always absorb them.

/** Small deterministic string hash (FNV-1a, 32-bit). */
function hash(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return h >>> 0;
}

/**
 * Split an amount between participants by weight, in whole paise that add up exactly.
 * @param {number} amountPaise positive integer
 * @param {{memberId:string, weight:number}[]} shares participants in member order, weight ≥ 1
 * @param {string} seed expense id, used to rotate tie-breaks
 * @returns {Map<string, number>} memberId → paise
 */
export function splitAmount(amountPaise, shares, seed = '') {
  const parts = shares.filter((s) => s.weight > 0);
  const W = parts.reduce((a, s) => a + s.weight, 0);
  if (!Number.isSafeInteger(amountPaise) || amountPaise <= 0) throw new Error('amount must be positive paise');
  if (!parts.length || !Number.isSafeInteger(W)) throw new Error('at least one participant is required');
  const n = parts.length, offset = hash(seed) % n;
  const base = parts.map((s) => Math.floor((amountPaise * s.weight) / W));
  let rem = amountPaise - base.reduce((a, b) => a + b, 0);
  const order = parts
    .map((s, i) => ({ i, frac: (amountPaise * s.weight) % W, rot: (i - offset + n) % n }))
    .sort((a, b) => b.frac - a.frac || a.rot - b.rot);
  for (let k = 0; rem > 0; k++, rem--) base[order[k].i] += 1;
  const out = new Map();
  parts.forEach((s, i) => out.set(s.memberId, (out.get(s.memberId) ?? 0) + base[i]));
  return out;
}

/**
 * Compute balances and the settle-up list for one outing.
 * @param {{
 *   members: {id:string, name?:string}[],
 *   expenses: {id:string, paidBy:string, amountPaise:number, shares:{memberId:string, weight:number}[]}[],
 *   transfers: {from:string, to:string, kind:'paid'|'owes', amountPaise:number}[]
 * }} outing
 */
export function computeOuting({ members, expenses, transfers }) {
  const ids = members.map((m) => m.id);
  const known = new Set(ids);
  const zero = () => Object.fromEntries(ids.map((id) => [id, 0]));
  const paid = zero(), adj = zero(), exact = zero();
  let total = 0;
  const perExpense = {};

  for (const e of expenses) {
    const parts = ids
      .map((id) => ({ memberId: id, weight: e.shares.find((s) => s.memberId === id)?.weight ?? 0 }))
      .filter((s) => s.weight > 0);
    if (!parts.length || !known.has(e.paidBy)) continue; // the API never stores these; skip defensively
    perExpense[e.id] = Object.fromEntries(splitAmount(e.amountPaise, parts, e.id));
    const W = parts.reduce((a, s) => a + s.weight, 0);
    for (const s of parts) exact[s.memberId] += (e.amountPaise * s.weight) / W;
    total += e.amountPaise;
    paid[e.paidBy] += e.amountPaise;
  }
  const share = roundTotals(ids, exact, total);

  for (const t of transfers) {
    if (!known.has(t.from) || !known.has(t.to)) continue;
    // "paid": from handed money to `to` (from's balance goes up). "owes": an extra debt from → to.
    const sign = t.kind === 'owes' ? -1 : 1;
    adj[t.from] += sign * t.amountPaise;
    adj[t.to] -= sign * t.amountPaise;
  }

  const net = Object.fromEntries(ids.map((id) => [id, paid[id] - share[id] + adj[id]]));
  return { paid, share, adj, net, total, perExpense, settle: settleUp(ids, net) };
}

/**
 * Round exact (fractional) paise per person to whole paise that add up to `total` exactly:
 * floor everyone, then give the leftover paise to the largest remainders (earlier member on ties).
 */
function roundTotals(ids, exact, total) {
  const x = ids.map((id) => Math.round(exact[id] * 1e6) / 1e6); // drop float noise like 17085.9999999
  const out = Object.fromEntries(ids.map((id, i) => [id, Math.floor(x[i])]));
  let rem = total - ids.reduce((a, id) => a + out[id], 0);
  const order = ids.map((id, i) => ({ id, i, f: x[i] - Math.floor(x[i]) })).sort((a, b) => b.f - a.f || a.i - b.i);
  for (let k = 0; rem > 0 && k < order.length; k++, rem--) out[order[k].id] += 1;
  return out;
}

/**
 * Greedy settle-up, exactly like the workbook macro but in whole paise (so it always ends at zero).
 * Ties go to the earlier member, as in the macro (strict comparison while scanning in order).
 * @param {string[]} ids member order
 * @param {Record<string, number>} net
 * @returns {{from:string, to:string, amountPaise:number}[]}
 */
export function settleUp(ids, net) {
  const bal = ids.map((id) => ({ id, v: net[id] ?? 0 }));
  const out = [];
  for (let guard = 0; guard < ids.length * ids.length + 1; guard++) {
    let c = null, d = null;
    for (const p of bal) {
      if (p.v > 0 && (!c || p.v > c.v)) c = p;
      if (p.v < 0 && (!d || p.v < d.v)) d = p;
    }
    if (!c || !d) break;
    const pay = Math.min(c.v, -d.v);
    out.push({ from: d.id, to: c.id, amountPaise: pay });
    c.v -= pay;
    d.v += pay;
  }
  return out;
}
