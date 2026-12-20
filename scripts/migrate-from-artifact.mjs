// One-time move of the outings stored (encrypted) in the old Lunch Master artifact into the new database.
//
//   1. Export the artifact's records to a JSON file of the form
//        { "salt": "...", "iter": 310000, "check": {v,iv,ct}, "docs": { "trips/<id>": {v,iv,ct}, "trips/<id>/expenses/<id>": {...}, ... } }
//   2. Then run (it asks for the old group password; what you type isn't shown):
//        node scripts/migrate-from-artifact.mjs export.json --owner-name Meera --out migration.sql
//      For scripts, the password can come from LM_OLD_PASSWORD instead. Never put it on the command line.
//   3. Read the printed reconciliation. Only if every check says OK:
//        npx wrangler d1 execute lunch_master --remote --file migration.sql
//
// Nothing is written anywhere except the --out file. The imported records are marked as added by
// --owner-name (created if that person hasn't signed in yet). The SQL starts with a guard, so it changes
// nothing if an outing with the same id already exists (safe to re-run).
import { readFileSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';
import { webcrypto as crypto } from 'node:crypto';
import { parseAmount, isValidPaise } from '../public/js/shared/money.js';
import { computeOuting } from '../public/js/shared/settle.js';

const ID = /^[A-Za-z0-9_-]{1,40}$/;
const ub64 = (s) => Uint8Array.from(Buffer.from(s, 'base64'));

export async function deriveKey(password, salt, iter) {
  const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', salt: ub64(salt), iterations: iter, hash: 'SHA-256' }, base, { name: 'AES-GCM', length: 256 }, false, ['decrypt']);
}

async function unseal(key, d) {
  const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: ub64(d.iv) }, key, ub64(d.ct));
  return JSON.parse(new TextDecoder().decode(pt));
}

/** Decrypt every record. Throws on a wrong password; lists (never drops silently) records that fail. */
export async function decryptExport(exp, password) {
  const key = await deriveKey(password, exp.salt, exp.iter);
  let check;
  try { check = await unseal(key, exp.check); } catch { check = null; }
  if (check?.ok !== 'lunch-master') throw new Error('Wrong password: the check record did not decrypt.');
  const records = {}, failed = [];
  for (const [path, sealed] of Object.entries(exp.docs)) {
    try { records[path] = await unseal(key, sealed); } catch { failed.push(path); }
  }
  return { records, failed };
}

const validDate = (s) => {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const [y, m, d] = s.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d && y >= 2000 && y <= 2100;
};
const isoDay = (ms) => new Date(ms || Date.now()).toISOString().slice(0, 10);

/** Convert decrypted records to the new model. Every problem is reported; nothing is guessed silently. */
export function convert(records) {
  const outings = {}, problems = [];
  for (const [path, v] of Object.entries(records)) {
    const p = path.split('/');
    if (p[0] !== 'trips') { problems.push(`${path}: not an outing record, ignored`); continue; }
    if (p.length === 2) outings[p[1]] = { ...(outings[p[1]] || { expenses: [], transfers: [] }), id: p[1], raw: v };
  }
  for (const [path, v] of Object.entries(records)) {
    const p = path.split('/');
    if (p.length !== 4) continue;
    const o = outings[p[1]];
    if (!o) { problems.push(`${path}: belongs to an outing that no longer exists, ignored`); continue; }
    (p[2] === 'expenses' ? o.expenses : o.transfers).push({ id: p[3], ...v });
  }

  const out = [];
  for (const o of Object.values(outings)) {
    const t = o.raw, where = `outing "${t.name}" (${o.id})`;
    if (!ID.test(o.id)) { problems.push(`${where}: id not usable`); continue; }
    const members = (t.members || []).map((m) => ({ id: m.id, name: String(m.name || '').trim() }));
    const memberIds = new Set(members.map((m) => m.id));
    if (members.length < 2) problems.push(`${where}: fewer than two people`);
    if (members.some((m) => !ID.test(m.id) || !m.name || m.name.length > 40)) problems.push(`${where}: a person has an unusable id or name`);
    if (new Set(members.map((m) => m.name.toLowerCase())).size !== members.length) problems.push(`${where}: two people share a name`);

    const expenses = [];
    for (const e of o.expenses) {
      const w = `${where}, expense "${e.desc}" (${e.id})`;
      let paise;
      try { paise = e.expr ? parseAmount(e.expr) : Math.round(Number(e.amount) * 100); } catch { paise = NaN; }
      if (e.expr && Math.abs(paise / 100 - Number(e.amount)) > 0.005) problems.push(`${w}: stored amount ${e.amount} does not match its sum "${e.expr}"`);
      const shares = members.filter((m) => e.split?.[m.id]).map((m) => ({ memberId: m.id, weight: Number(e.split[m.id]) }));
      const unknownInSplit = Object.keys(e.split || {}).filter((k) => e.split[k] && !memberIds.has(k));
      if (!ID.test(e.id)) problems.push(`${w}: id not usable`);
      if (!isValidPaise(paise)) problems.push(`${w}: amount is not above zero`);
      if (!validDate(e.date)) problems.push(`${w}: date "${e.date}" is not valid`);
      if (!String(e.desc || '').trim() || String(e.desc).length > 120) problems.push(`${w}: description missing or too long`);
      if (!memberIds.has(e.paidBy)) problems.push(`${w}: paid by someone no longer in the outing`);
      if (!shares.length) problems.push(`${w}: split between nobody (the old app left it out of the totals)`);
      if (unknownInSplit.length) problems.push(`${w}: split includes someone no longer in the outing`);
      if (shares.some((s) => !Number.isInteger(s.weight) || s.weight < 1 || s.weight > 100)) problems.push(`${w}: unusual split weights`);
      if (e.expr && String(e.expr).length > 60) problems.push(`${w}: typed sum longer than 60 characters`);
      expenses.push({ id: e.id, date: e.date, description: String(e.desc || '').trim(), paidBy: e.paidBy, amountPaise: paise, expr: e.expr ? String(e.expr) : null, shares, created: e.created || 0, oldAmount: Number(e.amount), oldSplit: e.split || {} });
    }
    const transfers = [];
    for (const x of o.transfers) {
      const w = `${where}, adjustment ${x.id}`;
      const paise = Math.round(Number(x.amount) * 100);
      if (!ID.test(x.id)) problems.push(`${w}: id not usable`);
      if (!isValidPaise(paise)) problems.push(`${w}: amount is not above zero`);
      if (!memberIds.has(x.from) || !memberIds.has(x.to)) problems.push(`${w}: refers to someone no longer in the outing`);
      if (x.from === x.to) problems.push(`${w}: from and to are the same person`);
      if (x.kind !== 'paid' && x.kind !== 'owes') problems.push(`${w}: unknown kind "${x.kind}"`);
      if (String(x.note || '').length > 120) problems.push(`${w}: note longer than 120 characters`);
      transfers.push({ id: x.id, from: x.from, to: x.to, kind: x.kind, amountPaise: paise, note: String(x.note || ''), date: validDate(x.date) ? x.date : isoDay(x.created), created: x.created || 0, oldAmount: Number(x.amount) });
    }
    expenses.sort((a, b) => a.date.localeCompare(b.date) || a.created - b.created);
    transfers.sort((a, b) => a.created - b.created);
    out.push({ id: o.id, name: String(t.name || '').trim(), currency: String(t.cur || '₹').trim() || '₹', created: t.created || 0, members, expenses, transfers });
  }
  out.sort((a, b) => a.created - b.created);
  return { outings: out, problems };
}

/** The old app's arithmetic (floating-point rupees), to compare against. */
function oldBalances(o) {
  const net = Object.fromEntries(o.members.map((m) => [m.id, 0]));
  let total = 0;
  for (const e of o.expenses) {
    const ids = o.members.filter((m) => e.oldSplit[m.id]).map((m) => m.id);
    const w = ids.reduce((a, i) => a + Number(e.oldSplit[i]), 0);
    if (!w) continue;
    total += e.oldAmount;
    if (e.paidBy in net) net[e.paidBy] += e.oldAmount;
    for (const i of ids) net[i] -= (e.oldAmount * e.oldSplit[i]) / w;
  }
  for (const x of o.transfers) {
    if (!(x.from in net) || !(x.to in net)) continue;
    const s = x.kind === 'owes' ? -1 : 1;
    net[x.from] += s * x.oldAmount; net[x.to] -= s * x.oldAmount;
  }
  return { total, net };
}

/** Compare old and new results: totals exact, every balance within 1 paisa. */
export function reconcile(o) {
  const fresh = computeOuting(o);
  const old = oldBalances(o);
  const rows = o.members.map((m) => ({ name: m.name, oldRupees: old.net[m.id], newPaise: fresh.net[m.id], diffPaise: fresh.net[m.id] - old.net[m.id] * 100 }));
  const totalOk = Math.round(old.total * 100) === fresh.total;
  const balancesOk = rows.every((r) => Math.abs(r.diffPaise) <= 1);
  return { totalOld: old.total, totalNewPaise: fresh.total, totalOk, balancesOk, rows, settle: fresh.settle };
}

const q = (v) => (v === null || v === undefined ? 'NULL' : typeof v === 'number' ? String(v) : `'${String(v).replace(/'/g, "''")}'`);

/** SQL for `wrangler d1 execute --file`. Guards first: nothing is written if any outing id is already taken. */
export function toSql(outings, ownerName, ownerId = 'imp' + Date.now().toString(36)) {
  const owner = `(SELECT id FROM users WHERE name = ${q(ownerName)})`;
  const now = Date.now();
  const L = ['-- Lunch Master: import from the old artifact. Generated ' + new Date(now).toISOString(), 'DELETE FROM _guard;'];
  for (const o of outings) L.push(`INSERT INTO _guard (ok) VALUES ((SELECT CASE WHEN EXISTS (SELECT 1 FROM outings WHERE id = ${q(o.id)}) THEN 0 ELSE 1 END));`);
  L.push(`INSERT OR IGNORE INTO users (id, name, created_at) VALUES (${q(ownerId)}, ${q(ownerName)}, ${now});`);
  for (const o of outings) {
    const ts = o.created || now;
    L.push('', `-- ${o.name}`);
    L.push(`INSERT INTO outings (id, name, currency, created_by, created_at, updated_at) VALUES (${q(o.id)}, ${q(o.name)}, ${q(o.currency)}, ${owner}, ${ts}, ${now});`);
    o.members.forEach((m, i) => L.push(`INSERT INTO members (id, outing_id, name, position) VALUES (${q(m.id)}, ${q(o.id)}, ${q(m.name)}, ${i});`));
    for (const e of o.expenses) {
      const t = e.created || ts;
      L.push(`INSERT INTO expenses (id, outing_id, date, description, paid_by, amount_paise, expr, created_by, created_at, updated_by, updated_at) VALUES (${q(e.id)}, ${q(o.id)}, ${q(e.date)}, ${q(e.description)}, ${q(e.paidBy)}, ${e.amountPaise}, ${q(e.expr)}, ${owner}, ${t}, ${owner}, ${t});`);
      for (const s of e.shares) L.push(`INSERT INTO expense_shares (outing_id, expense_id, member_id, weight) VALUES (${q(o.id)}, ${q(e.id)}, ${q(s.memberId)}, ${s.weight});`);
    }
    for (const x of o.transfers) {
      L.push(`INSERT INTO transfers (id, outing_id, from_member, to_member, kind, amount_paise, note, date, created_by, created_at) VALUES (${q(x.id)}, ${q(o.id)}, ${q(x.from)}, ${q(x.to)}, ${q(x.kind)}, ${x.amountPaise}, ${q(x.note)}, ${q(x.date)}, ${owner}, ${x.created || ts});`);
    }
    L.push(`INSERT INTO audit_log (outing_id, user_id, action, entity, entity_id, detail, at) VALUES (${q(o.id)}, ${owner}, 'import', 'outing', ${q(o.id)}, ${q(JSON.stringify({ from: 'artifact', expenses: o.expenses.length, adjustments: o.transfers.length }))}, ${now});`);
  }
  L.push('', 'DELETE FROM _guard;', '');
  return L.join('\n');
}

// ---------------------------------------------------------------- CLI
/** Ask on the terminal without echoing what is typed: the prompt stays, the keys show as dots. */
function askHidden(prompt) {
  const { stdin, stdout } = process;
  if (!stdin.isTTY) return Promise.reject(new Error('No terminal to ask for the password on. Set LM_OLD_PASSWORD instead.'));
  return new Promise((resolve) => {
    let typed = '';
    stdout.write(prompt);
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding('utf8');
    const done = (value) => { stdin.setRawMode(false); stdin.pause(); stdin.off('data', onData); stdout.write('\n'); resolve(value); };
    const onData = (chunk) => {
      for (const ch of chunk) {
        if (ch === '\r' || ch === '\n') return done(typed);
        if (ch === '\u0003') { stdout.write('\n'); process.exit(130); }      // Ctrl-C
        if (ch === '\u007f' || ch === '\b') { if (typed) { typed = typed.slice(0, -1); stdout.write('\b \b'); } continue; }
        if (ch < ' ') continue;                                               // other control keys
        typed += ch;
        stdout.write('\u2022');
      }
    };
    stdin.on('data', onData);
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const argv = process.argv.slice(2);
  const opt = (k) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : undefined; };
  const input = argv[0], ownerName = (opt('--owner-name') || '').trim(), outFile = opt('--out') || 'migration.sql';
  if (!input || !ownerName || ownerName.length > 40) {
    console.error('Usage: node scripts/migrate-from-artifact.mjs export.json --owner-name Meera [--out migration.sql]');
    process.exit(2);
  }
  const exp = JSON.parse(readFileSync(input, 'utf8'));
  let records, failed;
  for (let attempt = 1; ; attempt++) {
    const password = process.env.LM_OLD_PASSWORD || await askHidden('Old group password (shown as dots): ');
    if (!password) { console.error('No password entered.'); process.exit(2); }
    try { ({ records, failed } = await decryptExport(exp, password)); break; } catch (e) {
      if (!/Wrong password/.test(e.message)) throw e;
      if (process.env.LM_OLD_PASSWORD || attempt === 3) { console.error('That is not the old group password. Nothing was written.'); process.exit(1); }
      console.error(`That is not the old group password (it is case-sensitive). Try again (${3 - attempt} left).`);
    }
  }
  const { outings, problems } = convert(records);
  for (const f of failed) problems.unshift(`${f}: could not be decrypted (the old app hid such records)`);
  console.log(`Decrypted ${Object.keys(records).length} of ${Object.keys(exp.docs).length} records into ${outings.length} outing(s).`);
  let allOk = true;
  for (const o of outings) {
    const r = reconcile(o);
    allOk &&= r.totalOk && r.balancesOk;
    console.log(`\n${o.name}: ${o.members.length} people, ${o.expenses.length} expenses, ${o.transfers.length} adjustments`);
    console.log(`  total   old ₹${r.totalOld.toFixed(2)}   new ₹${(r.totalNewPaise / 100).toFixed(2)}   ${r.totalOk ? 'OK' : 'MISMATCH'}`);
    for (const row of r.rows) console.log(`  ${row.name.padEnd(14)} old ${row.oldRupees.toFixed(4).padStart(12)}   new ${(row.newPaise / 100).toFixed(2).padStart(10)}   diff ${row.diffPaise.toFixed(2)} paise`);
    console.log(`  balances ${r.balancesOk ? 'OK (each within 1 paisa)' : 'MISMATCH'}`);
  }
  if (problems.length) {
    console.log(`\n${problems.length} problem(s):`);
    for (const p of problems) console.log('  - ' + p);
  }
  if (problems.length || !allOk) {
    console.error('\nNo SQL written. Fix the problems above in the old app (or in the export file), then run this again.');
    process.exit(1);
  }
  writeFileSync(outFile, toSql(outings, ownerName));
  console.log(`\nWrote ${outFile}. Review it, then apply with: npx wrangler d1 execute lunch_master --remote --file ${outFile}`);
}
