// Server-side validation of every request body. The database constraints are the second line.

import { HttpError } from './http';
// @ts-ignore: shared plain-JS module, also served to the browser
import { parseAmount, isValidPaise } from '../public/js/shared/money.js';

const ID = /^[A-Za-z0-9_-]{1,40}$/;

function bad(field: string, message: string): never {
  throw new HttpError(400, 'validation_failed', message, { field });
}
function obj(v: unknown): Record<string, unknown> {
  if (!v || typeof v !== 'object' || Array.isArray(v)) bad('body', 'Request body must be a JSON object.');
  return v as Record<string, unknown>;
}
export function text(v: unknown, field: string, min: number, max: number): string {
  if (typeof v !== 'string') bad(field, `${field} must be text.`);
  // Strip control characters, collapse surrounding whitespace.
  const s = (v as string).replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
  if (s.length < min) bad(field, min === 1 ? `${field} is required.` : `${field} is too short.`);
  if (s.length > max) bad(field, `${field} must be at most ${max} characters.`);
  return s;
}
export function id(v: unknown, field: string): string {
  if (typeof v !== 'string' || !ID.test(v)) bad(field, `${field} is not a valid id.`);
  return v as string;
}
export function int(v: unknown, field: string, min: number, max: number): number {
  if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < min || v > max) bad(field, `${field} must be a whole number from ${min} to ${max}.`);
  return v as number;
}
export function date(v: unknown, field = 'date'): string {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) bad(field, 'Date must look like 2026-09-19.');
  const [y, m, d] = (v as string).split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d || y < 2000 || y > 2100) bad(field, 'That date does not exist.');
  return v as string;
}
export function amount(v: unknown, field = 'amount'): { paise: number; expr: string } {
  const expr = typeof v === 'number' ? String(v) : typeof v === 'string' ? v.trim() : '';
  let paise: number;
  try {
    paise = parseAmount(expr);
  } catch (e) {
    bad(field, (e as Error).message);
  }
  if (!isValidPaise(paise!)) bad(field, 'Amount must be more than zero and less than ₹1,00,00,00,000.');
  return { paise: paise!, expr };
}

export interface OutingInput { name: string; currency: string; members: { id?: string; name: string }[]; version?: number }
export function outingInput(body: unknown, update: boolean): OutingInput {
  const b = obj(body);
  const name = text(b.name, 'name', 1, 80);
  const currency = b.currency === undefined ? '₹' : text(b.currency, 'currency', 1, 4);
  if (!Array.isArray(b.members)) bad('members', 'members must be a list.');
  const list = b.members as unknown[];
  if (list.length < 2) bad('members', 'Add at least two people.');
  if (list.length > 50) bad('members', 'An outing can have at most 50 people.');
  const members = list.map((m, i) => {
    const o = obj(m);
    return { id: o.id === undefined ? undefined : id(o.id, `members[${i}].id`), name: text(o.name, `members[${i}].name`, 1, 40) };
  });
  const lower = members.map((m) => m.name.toLowerCase());
  if (new Set(lower).size !== lower.length) bad('members', 'Two people have the same name.');
  const ids = members.map((m) => m.id).filter(Boolean);
  if (new Set(ids).size !== ids.length) bad('members', 'Duplicate person id.');
  const version = update ? int(b.version, 'version', 1, Number.MAX_SAFE_INTEGER) : undefined;
  return { name, currency, members, version };
}

export interface ExpenseInput { date: string; description: string; paidBy: string; paise: number; expr: string; split: { memberId: string; weight: number }[]; version?: number }
export function expenseInput(body: unknown, update: boolean): ExpenseInput {
  const b = obj(body);
  const { paise, expr } = amount(b.amount);
  if (!Array.isArray(b.split) || b.split.length === 0) bad('split', 'Pick at least one person to split with.');
  if ((b.split as unknown[]).length > 50) bad('split', 'Too many people in the split.');
  const split = (b.split as unknown[]).map((s, i) => {
    const o = obj(s);
    return { memberId: id(o.memberId, `split[${i}].memberId`), weight: o.weight === undefined ? 1 : int(o.weight, `split[${i}].weight`, 1, 100) };
  });
  if (new Set(split.map((s) => s.memberId)).size !== split.length) bad('split', 'A person appears twice in the split.');
  return {
    date: date(b.date),
    description: text(b.description, 'description', 1, 120),
    paidBy: id(b.paidBy, 'paidBy'),
    paise, expr, split,
    version: update ? int(b.version, 'version', 1, Number.MAX_SAFE_INTEGER) : undefined,
  };
}

export interface TransferInput { from: string; to: string; kind: 'paid' | 'owes'; paise: number; note: string; date: string }
export function transferInput(body: unknown, today: string): TransferInput {
  const b = obj(body);
  const from = id(b.from, 'from'), to = id(b.to, 'to');
  if (from === to) bad('to', 'Pick two different people.');
  if (b.kind !== 'paid' && b.kind !== 'owes') bad('kind', 'kind must be "paid" or "owes".');
  return {
    from, to, kind: b.kind as 'paid' | 'owes',
    paise: amount(b.amount).paise,
    note: b.note === undefined || b.note === '' ? '' : text(b.note, 'note', 0, 120),
    date: b.date === undefined ? today : date(b.date),
  };
}

export function settleInput(body: unknown): { from: string; to: string; amountPaise: number; rev: number } {
  const b = obj(body);
  return {
    from: id(b.from, 'from'), to: id(b.to, 'to'),
    amountPaise: int(b.amountPaise, 'amountPaise', 1, 10_000_000_000),
    rev: int(b.rev, 'rev', 1, Number.MAX_SAFE_INTEGER),
  };
}
