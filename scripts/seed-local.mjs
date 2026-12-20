// Loads the Krishnagiri trip (from the original workbook) into a LOCAL dev server through the API.
// Usage: npm run dev   (in another terminal), then
//        $env:LM_CODE = '<your local group code>'; node scripts/seed-local.mjs [http://127.0.0.1:8787] [name]
// Refuses to run against anything other than localhost.
import { members, expenses, transfers } from '../test/fixtures/krishnagiri.js';

const base = process.argv[2] || 'http://127.0.0.1:8787';
const who = process.argv[3] || 'Meera';
const code = process.env.LM_CODE;
if (!code) throw new Error('Set LM_CODE to the local group code (see `node scripts/access-code.mjs --local`).');
const host = new URL(base).hostname;
if (!['localhost', '127.0.0.1'].includes(host)) throw new Error('seed-local only runs against a local dev server');

let cookie = '';
async function call(method, path, body) {
  const r = await fetch(base + path, {
    method,
    headers: { Origin: base, Cookie: cookie, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const sc = r.headers.get('set-cookie');
  if (sc) cookie = sc.split(';')[0];
  const data = r.status === 204 ? null : await r.json();
  if (!r.ok) throw new Error(`${method} ${path} → ${r.status} ${JSON.stringify(data)}`);
  return data;
}

await call('POST', '/auth/code', { code, name: who });
const { id: oid, outing } = await call('POST', '/api/outings', { name: 'Krishnagiri', members: members.map((m) => ({ name: m.name })) });
const map = Object.fromEntries(members.map((m) => [m.id, outing.members.find((x) => x.name === m.name).id]));
for (const e of expenses) {
  await call('POST', `/api/outings/${oid}/expenses`, {
    date: e.date, description: e.description, paidBy: map[e.paidBy], amount: e.expr,
    split: e.shares.map((s) => ({ memberId: map[s.memberId], weight: s.weight })),
  });
}
for (const t of transfers) {
  await call('POST', `/api/outings/${oid}/transfers`, { from: map[t.from], to: map[t.to], kind: t.kind, amount: t.amount, note: t.note, date: '2026-09-19' });
}
const final = await call('GET', `/api/outings/${oid}`);
console.log(`Seeded outing ${oid}: total ₹${final.summary.total / 100}, ${final.summary.settle.length} payments to settle`);
