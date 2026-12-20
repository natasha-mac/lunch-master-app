// All SQL lives here. Swapping D1 for another SQLite (Turso) or Postgres means changing this file.
// Multi-statement changes use D1 batches, which run as one transaction.

import { Env, HttpError, newId } from './http';
import type { User } from './auth';
import type { OutingInput, ExpenseInput, TransferInput } from './validate';

type Stmt = D1PreparedStatement;

const now = () => Date.now();

/** Map D1 constraint errors to HTTP errors. */
function mapDbError(e: unknown, context: string): never {
  const msg = String((e as Error)?.message || e);
  if (/_guard|ok = 1/.test(msg)) throw new HttpError(409, 'conflict', 'Someone else changed this just now. The latest version has been loaded.');
  if (/UNIQUE constraint failed: members/.test(msg)) throw new HttpError(409, 'duplicate_name', 'Two people in this outing would have the same name.');
  if (/FOREIGN KEY constraint failed/.test(msg)) {
    throw new HttpError(context === 'members' ? 409 : 400, context === 'members' ? 'person_in_use' : 'invalid_reference',
      context === 'members' ? 'That person is used in expenses or adjustments, so they can’t be removed.' : 'One of the people picked isn’t in this outing.');
  }
  if (/CHECK constraint failed|NOT NULL constraint failed/.test(msg)) throw new HttpError(400, 'validation_failed', 'Some values were not accepted.');
  console.error('database error', context, msg);
  throw new HttpError(500, 'database_error', 'The database could not save that. Please try again.');
}

async function run(env: Env, stmts: Stmt[], context: string): Promise<D1Result[]> {
  try {
    return await env.DB.batch([...stmts, env.DB.prepare('DELETE FROM _guard')]);
  } catch (e) {
    mapDbError(e, context);
  }
}

/** Batch precondition: aborts the transaction unless `sql` (one row, one column) yields 1. */
const guard = (env: Env, sql: string, ...args: unknown[]) => env.DB.prepare(`INSERT INTO _guard (ok) VALUES ((${sql}))`).bind(...args);
const bumpRev = (env: Env, outingId: string) => env.DB.prepare('UPDATE outings SET rev = rev + 1, updated_at = ? WHERE id = ?').bind(now(), outingId);
const audit = (env: Env, outingId: string | null, userId: string, action: string, entity: string, entityId: string, detail: unknown) =>
  env.DB.prepare('INSERT INTO audit_log (outing_id, user_id, action, entity, entity_id, detail, at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .bind(outingId, userId, action, entity, entityId, JSON.stringify(detail ?? null), now());

// ---------------------------------------------------------------- rate limiting

/** Fixed-window counter. One small write per call; old windows are pruned occasionally. */
export async function rateLimit(env: Env, bucket: string, limit: number, windowSec: number): Promise<void> {
  const start = Math.floor(Date.now() / (windowSec * 1000)) * windowSec * 1000;
  const row = await env.DB.prepare(
    `INSERT INTO rate_limits (bucket, window_start, count) VALUES (?, ?, 1)
     ON CONFLICT (bucket, window_start) DO UPDATE SET count = count + 1 RETURNING count`,
  ).bind(bucket, start).first<{ count: number }>();
  if (Math.random() < 0.02) {
    await env.DB.prepare('DELETE FROM rate_limits WHERE window_start < ?').bind(Date.now() - 86400_000).run();
  }
  if ((row?.count ?? 0) > limit) {
    throw new HttpError(429, 'rate_limited', 'Too many requests. Please wait a minute and try again.');
  }
}

/** Wrong group-code attempts in the current window (read only). */
export async function failures(env: Env, bucket: string, windowSec: number): Promise<number> {
  const start = Math.floor(Date.now() / (windowSec * 1000)) * windowSec * 1000;
  const row = await env.DB.prepare('SELECT count FROM rate_limits WHERE bucket = ? AND window_start = ?').bind(bucket, start).first<{ count: number }>();
  return row?.count ?? 0;
}

export async function addFailure(env: Env, bucket: string, windowSec: number): Promise<void> {
  const start = Math.floor(Date.now() / (windowSec * 1000)) * windowSec * 1000;
  await env.DB.prepare(
    `INSERT INTO rate_limits (bucket, window_start, count) VALUES (?, ?, 1)
     ON CONFLICT (bucket, window_start) DO UPDATE SET count = count + 1`,
  ).bind(bucket, start).run();
}

// ---------------------------------------------------------------- people who sign in

export async function listUserNames(env: Env): Promise<string[]> {
  const { results } = await env.DB.prepare('SELECT name FROM users ORDER BY name COLLATE NOCASE').all<{ name: string }>();
  return results.map((r) => r.name);
}

/** The same name (ignoring case) is the same person, so picking your name on a new device finds you. */
export async function findUser(env: Env, name: string): Promise<{ id: string; name: string; pinHash: string | null } | null> {
  return env.DB.prepare('SELECT id, name, pin_hash AS pinHash FROM users WHERE name = ?').bind(name).first();
}

/** Give a name its first PIN (creating the person if new). Null if that name already has a PIN. */
export async function claimUser(env: Env, name: string, pinHash: string): Promise<{ id: string; name: string } | null> {
  await env.DB.prepare('INSERT OR IGNORE INTO users (id, name, created_at) VALUES (?, ?, ?)').bind(newId(), name, now()).run();
  return env.DB.prepare('UPDATE users SET pin_hash = ? WHERE name = ? AND pin_hash IS NULL RETURNING id, name')
    .bind(pinHash, name).first<{ id: string; name: string }>();
}

// ---------------------------------------------------------------- outings

// An outing is visible only to the people on its list: a signed-in person sees it when one of its
// people has their name (ignoring case). members_name indexes (outing_id, name COLLATE NOCASE).
const LISTED = 'EXISTS (SELECT 1 FROM members m WHERE m.outing_id = o.id AND m.name = ? COLLATE NOCASE)';

/** Current revision numbers of an outing, or null if it doesn't exist or this person isn't on it. */
export async function outingState(env: Env, outingId: string, userName: string): Promise<{ rev: number; version: number } | null> {
  return env.DB.prepare(`SELECT o.rev, o.version FROM outings o WHERE o.id = ? AND ${LISTED}`).bind(outingId, userName).first();
}

export async function listOutings(env: Env, userName: string) {
  const { results } = await env.DB.prepare(
    `SELECT o.id, o.name, o.currency, o.rev, o.created_at AS createdAt, o.updated_at AS updatedAt
     FROM outings o WHERE ${LISTED} ORDER BY o.created_at`,
  ).bind(userName).all();
  return results;
}

export async function loadOuting(env: Env, outingId: string) {
  const [o, m, e, s, t] = await env.DB.batch([
    env.DB.prepare('SELECT id, name, currency, version, rev, created_at AS createdAt, updated_at AS updatedAt FROM outings WHERE id = ?').bind(outingId),
    env.DB.prepare('SELECT id, name FROM members WHERE outing_id = ? ORDER BY position').bind(outingId),
    env.DB.prepare(
      `SELECT e.id, e.date, e.description, e.paid_by AS paidBy, e.amount_paise AS amountPaise, e.expr, e.version,
              e.created_at AS createdAt, e.updated_at AS updatedAt, cu.name AS createdByName, uu.name AS updatedByName
       FROM expenses e JOIN users cu ON cu.id = e.created_by JOIN users uu ON uu.id = e.updated_by
       WHERE e.outing_id = ? ORDER BY e.date, e.created_at`,
    ).bind(outingId),
    env.DB.prepare('SELECT expense_id AS expenseId, member_id AS memberId, weight FROM expense_shares WHERE outing_id = ?').bind(outingId),
    env.DB.prepare(
      `SELECT t.id, t.from_member AS "from", t.to_member AS "to", t.kind, t.amount_paise AS amountPaise, t.note, t.date,
              t.created_at AS createdAt, u.name AS createdByName
       FROM transfers t JOIN users u ON u.id = t.created_by WHERE t.outing_id = ? ORDER BY t.created_at`,
    ).bind(outingId),
  ]);
  const outing = o.results[0] as Record<string, unknown> | undefined;
  if (!outing) return null;
  const shares = new Map<string, { memberId: string; weight: number }[]>();
  for (const r of s.results as { expenseId: string; memberId: string; weight: number }[]) {
    if (!shares.has(r.expenseId)) shares.set(r.expenseId, []);
    shares.get(r.expenseId)!.push({ memberId: r.memberId, weight: r.weight });
  }
  const expenses = (e.results as Record<string, unknown>[]).map((x) => ({ ...x, shares: shares.get(x.id as string) ?? [] }));
  return { outing, members: m.results as { id: string; name: string }[], expenses, transfers: t.results };
}

export async function createOuting(env: Env, user: User, input: OutingInput): Promise<string> {
  const id = newId(), t = now();
  await run(env, [
    env.DB.prepare('INSERT INTO outings (id, name, currency, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
      .bind(id, input.name, input.currency, user.id, t, t),
    ...input.members.map((m, i) => env.DB.prepare('INSERT INTO members (id, outing_id, name, position) VALUES (?, ?, ?, ?)').bind(newId(), id, m.name, i)),
    audit(env, id, user.id, 'create', 'outing', id, { name: input.name, members: input.members.map((m) => m.name) }),
  ], 'outing');
  return id;
}

export async function updateOuting(env: Env, user: User, outingId: string, input: OutingInput): Promise<void> {
  const { results: current } = await env.DB.prepare('SELECT id FROM members WHERE outing_id = ?').bind(outingId).all<{ id: string }>();
  const keep = new Set(input.members.filter((m) => m.id).map((m) => m.id!));
  for (const k of keep) if (!current.some((c) => c.id === k)) throw new HttpError(400, 'invalid_reference', 'Unknown person in this outing.');
  const removed = current.filter((c) => !keep.has(c.id)).map((c) => c.id);
  const t = now();
  await run(env, [
    guard(env, 'SELECT CASE WHEN version = ? THEN 1 ELSE 0 END FROM outings WHERE id = ?', input.version, outingId),
    env.DB.prepare('UPDATE outings SET name = ?, currency = ?, version = version + 1, rev = rev + 1, updated_at = ? WHERE id = ?')
      .bind(input.name, input.currency, t, outingId),
    ...removed.map((mid) => env.DB.prepare('DELETE FROM members WHERE id = ? AND outing_id = ?').bind(mid, outingId)),
    // Two passes so renames that swap names don't trip the unique index mid-way.
    ...input.members.filter((m) => m.id).map((m, i) => env.DB.prepare("UPDATE members SET name = '~tmp~' || id, position = ? WHERE id = ? AND outing_id = ?").bind(1000 + i, m.id, outingId)),
    ...input.members.map((m, i) => m.id
      ? env.DB.prepare('UPDATE members SET name = ?, position = ? WHERE id = ? AND outing_id = ?').bind(m.name, i, m.id, outingId)
      : env.DB.prepare('INSERT INTO members (id, outing_id, name, position) VALUES (?, ?, ?, ?)').bind(newId(), outingId, m.name, i)),
    audit(env, outingId, user.id, 'update', 'outing', outingId, { name: input.name, currency: input.currency, members: input.members.map((m) => m.name), removed }),
  ], 'members');
}

export async function deleteOuting(env: Env, user: User, outingId: string): Promise<void> {
  // ON DELETE CASCADE removes people, expenses, shares and adjustments in one statement.
  await run(env, [
    audit(env, outingId, user.id, 'delete', 'outing', outingId, null),
    env.DB.prepare('DELETE FROM outings WHERE id = ?').bind(outingId),
  ], 'outing');
}

// ---------------------------------------------------------------- expenses

function shareStmts(env: Env, outingId: string, expenseId: string, input: ExpenseInput): Stmt[] {
  return input.split.map((s) => env.DB.prepare('INSERT INTO expense_shares (outing_id, expense_id, member_id, weight) VALUES (?, ?, ?, ?)')
    .bind(outingId, expenseId, s.memberId, s.weight));
}

export async function createExpense(env: Env, user: User, outingId: string, input: ExpenseInput): Promise<string> {
  const id = newId(), t = now();
  await run(env, [
    env.DB.prepare(
      `INSERT INTO expenses (id, outing_id, date, description, paid_by, amount_paise, expr, created_by, created_at, updated_by, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(id, outingId, input.date, input.description, input.paidBy, input.paise, input.expr, user.id, t, user.id, t),
    ...shareStmts(env, outingId, id, input),
    bumpRev(env, outingId),
    audit(env, outingId, user.id, 'create', 'expense', id, { description: input.description, amountPaise: input.paise, paidBy: input.paidBy }),
  ], 'expense');
  return id;
}

export async function updateExpense(env: Env, user: User, outingId: string, expenseId: string, input: ExpenseInput): Promise<void> {
  const exists = await env.DB.prepare('SELECT version FROM expenses WHERE id = ? AND outing_id = ?').bind(expenseId, outingId).first();
  if (!exists) throw new HttpError(404, 'not_found', 'That expense no longer exists.');
  await run(env, [
    guard(env, 'SELECT CASE WHEN version = ? THEN 1 ELSE 0 END FROM expenses WHERE id = ? AND outing_id = ?', input.version, expenseId, outingId),
    env.DB.prepare(
      `UPDATE expenses SET date = ?, description = ?, paid_by = ?, amount_paise = ?, expr = ?, version = version + 1, updated_by = ?, updated_at = ?
       WHERE id = ? AND outing_id = ?`,
    ).bind(input.date, input.description, input.paidBy, input.paise, input.expr, user.id, now(), expenseId, outingId),
    env.DB.prepare('DELETE FROM expense_shares WHERE expense_id = ? AND outing_id = ?').bind(expenseId, outingId),
    ...shareStmts(env, outingId, expenseId, input),
    bumpRev(env, outingId),
    audit(env, outingId, user.id, 'update', 'expense', expenseId, { description: input.description, amountPaise: input.paise, paidBy: input.paidBy }),
  ], 'expense');
}

export async function deleteExpense(env: Env, user: User, outingId: string, expenseId: string, version: number): Promise<void> {
  const row = await env.DB.prepare('SELECT description, amount_paise AS amountPaise FROM expenses WHERE id = ? AND outing_id = ?').bind(expenseId, outingId).first();
  if (!row) throw new HttpError(404, 'not_found', 'That expense no longer exists.');
  await run(env, [
    guard(env, 'SELECT CASE WHEN version = ? THEN 1 ELSE 0 END FROM expenses WHERE id = ? AND outing_id = ?', version, expenseId, outingId),
    env.DB.prepare('DELETE FROM expenses WHERE id = ? AND outing_id = ?').bind(expenseId, outingId),
    bumpRev(env, outingId),
    audit(env, outingId, user.id, 'delete', 'expense', expenseId, row),
  ], 'expense');
}

// ---------------------------------------------------------------- transfers (adjustments, payments)

export async function createTransfer(env: Env, user: User, outingId: string, input: TransferInput, expectRev?: number): Promise<string> {
  const id = newId();
  await run(env, [
    ...(expectRev ? [guard(env, 'SELECT CASE WHEN rev = ? THEN 1 ELSE 0 END FROM outings WHERE id = ?', expectRev, outingId)] : []),
    env.DB.prepare(
      `INSERT INTO transfers (id, outing_id, from_member, to_member, kind, amount_paise, note, date, created_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(id, outingId, input.from, input.to, input.kind, input.paise, input.note, input.date, user.id, now()),
    bumpRev(env, outingId),
    audit(env, outingId, user.id, 'create', 'transfer', id, { from: input.from, to: input.to, kind: input.kind, amountPaise: input.paise }),
  ], 'transfer');
  return id;
}

/**
 * Whether the signed-in person (by name, ignoring case) is the payer or the receiver of a payment.
 * Null when either id isn't a person in this outing, so the usual validation answers instead.
 */
export async function inPayment(env: Env, outingId: string, from: string, to: string, userName: string): Promise<boolean | null> {
  const r = await env.DB.prepare(
    'SELECT COUNT(*) AS n, COALESCE(SUM(name = ? COLLATE NOCASE), 0) AS mine FROM members WHERE outing_id = ? AND id IN (?, ?)',
  ).bind(userName, outingId, from, to).first<{ n: number; mine: number }>();
  if (!r || r.n < 2) return null;
  return r.mine > 0;
}

export async function transferParties(env: Env, outingId: string, transferId: string): Promise<{ from: string; to: string; kind: string } | null> {
  return env.DB.prepare('SELECT from_member AS "from", to_member AS "to", kind FROM transfers WHERE id = ? AND outing_id = ?')
    .bind(transferId, outingId).first();
}

export async function deleteTransfer(env: Env, user: User, outingId: string, transferId: string): Promise<void> {
  const row = await env.DB.prepare('SELECT kind, amount_paise AS amountPaise FROM transfers WHERE id = ? AND outing_id = ?').bind(transferId, outingId).first();
  if (!row) throw new HttpError(404, 'not_found', 'That adjustment no longer exists.');
  await run(env, [
    env.DB.prepare('DELETE FROM transfers WHERE id = ? AND outing_id = ?').bind(transferId, outingId),
    bumpRev(env, outingId),
    audit(env, outingId, user.id, 'delete', 'transfer', transferId, row),
  ], 'transfer');
}

// ---------------------------------------------------------------- activity

export async function activity(env: Env, outingId: string, limit = 50) {
  const { results } = await env.DB.prepare(
    `SELECT l.action, l.entity, l.entity_id AS entityId, l.detail, l.at, u.name AS userName
     FROM audit_log l LEFT JOIN users u ON u.id = l.user_id WHERE l.outing_id = ? ORDER BY l.id DESC LIMIT ?`,
  ).bind(outingId, limit).all();
  return results.map((r) => ({ ...r, detail: r.detail ? JSON.parse(r.detail as string) : null }));
}
