// Lunch Master browser app. Same screens and behaviour as the approved prototype; data now comes from
// the server API (signed-in users only) instead of encrypted browser/artifact storage.
// The server computes balances with the same shared module (js/shared/settle.js) and is the source of truth.

import { parseAmount, formatMoney } from './shared/money.js';

const $ = (s) => document.querySelector(s);
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const today = () => { const d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };
const fdate = (s) => { if (!s) return ''; const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }); };
const POLL_MS = 20_000;

// ---------------------------------------------------------------- API client

class ApiError extends Error {
  constructor(status, code, message, details) { super(message); this.status = status; this.code = code; this.details = details; }
}

async function api(method, path, body, headers = {}) {
  let res;
  try {
    res = await fetch(path, {
      method,
      credentials: 'same-origin',
      headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...headers },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new ApiError(0, 'network', 'Can’t reach Lunch Master. Check your connection and try again.');
  }
  if (res.status === 304) return { notModified: true, etag: res.headers.get('ETag') };
  if (res.status === 204) return null;
  let data = null;
  try { data = await res.json(); } catch { /* non-JSON error page */ }
  if (!res.ok) {
    const e = data?.error;
    if (res.status === 401 && e?.code === 'unauthenticated') showSignIn();
    throw new ApiError(res.status, e?.code || 'error', e?.message || `Request failed (${res.status}).`, e?.details);
  }
  if (data && typeof data === 'object') Object.defineProperty(data, '_etag', { value: res.headers.get('ETag'), enumerable: false });
  return data;
}

// ---------------------------------------------------------------- state

let me = null;          // signed-in user
let outings = [];       // [{id, name, createdAt, ...}]
let tid = null;         // current outing id
let O = null;           // current outing: {outing, members, expenses, transfers, me, summary}
let etag = null;
let pollTimer = 0;

const remember = (id) => { try { localStorage.setItem('lunchmaster.cur', id); } catch {} };
const recalled = () => { try { return localStorage.getItem('lunchmaster.cur'); } catch { return null; } };
const cur = () => O?.outing.currency || '₹';
const money = (p) => formatMoney(p, cur());
const nameOf = (id) => O?.members.find((m) => m.id === id)?.name ?? '(removed)';
// Only the payer or the receiver may mark a payment as paid or remove it (the server checks too).
const isMine = (id) => !!me && nameOf(id).toLowerCase() === me.name.toLowerCase();
const inPay = (x) => isMine(x.from) || isMine(x.to);

function setOuting(data) {
  O = data;
  etag = data?._etag ?? null;
  if (data) {
    tid = data.outing.id;
    remember(tid);
    const i = outings.findIndex((o) => o.id === tid);
    const row = { id: tid, name: data.outing.name, createdAt: data.outing.createdAt };
    if (i >= 0) outings[i] = { ...outings[i], ...row }; else outings.push(row);
  }
  render();
}

async function loadOuting(id, quiet = false) {
  try {
    const sameOuting = id === tid && O;
    const r = await api('GET', `/api/outings/${encodeURIComponent(id)}`, undefined, sameOuting && etag ? { 'If-None-Match': etag } : {});
    if (r?.notModified) return;
    setOuting(r);
  } catch (e) {
    if (e.status === 404) {
      outings = outings.filter((o) => o.id !== id);
      if (id === tid) { O = null; tid = null; await pickOuting(); }
      if (!quiet) toast('That outing is no longer available to you.');
    } else if (!quiet) toast(e.message);
  }
}

async function loadList() {
  const r = await api('GET', '/api/outings');
  outings = r.outings;
}

async function pickOuting(prefer) {
  const ids = outings.map((o) => o.id);
  const next = [prefer, tid, recalled(), ids[ids.length - 1]].find((x) => x && ids.includes(x)) || null;
  if (!next) { O = null; tid = null; render(); return; }
  if (next !== tid || !O) { tid = next; etag = null; await loadOuting(next); }
}

async function refresh() {
  if (!me || document.hidden) return;
  if (tid) await loadOuting(tid, true);
}

function startPolling() {
  clearInterval(pollTimer);
  pollTimer = setInterval(refresh, POLL_MS);
}
document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
window.addEventListener('focus', () => refresh());

/** Run a write; on success replace the outing with the server's copy. Returns the response or null. */
async function write(method, path, body) {
  const r = await api(method, path, body);
  if (r?.outing) setOuting(r.outing);
  return r;
}

// ---------------------------------------------------------------- rendering

let last = null;
function render() {
  const has = !!O;
  $('#app').classList.toggle('hide', !has);
  $('#startBox').classList.toggle('hide', has);
  $('#trip').innerHTML = [...outings].sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0))
    .map((t) => `<option value="${esc(t.id)}"${t.id === tid ? ' selected' : ''}>${esc(t.name)}</option>`).join('');
  $('#trip').classList.toggle('hide', outings.length < 2);
  for (const s of ['#addTop', '#editTrip', '#tools']) $(s).classList.toggle('hide', !has);
  $('#mode').textContent = me ? `You’re ${me.name} on this device. Only the people listed in this outing can see it; changes from others appear within about 20 seconds.` : '';
  if (!has) { $('#tname').textContent = 'Lunch Master'; $('#tmeta').textContent = 'No outings yet.'; $('#figs').innerHTML = ''; last = null; drawFlow(); return; }

  const t = O.outing, s = O.summary, M = O.members;
  const list = O.expenses;
  last = s;
  const dates = list.map((e) => e.date).filter(Boolean);
  $('#tname').textContent = t.name;
  $('#tmeta').textContent = `${M.length} people, ${list.length} expense${list.length === 1 ? '' : 's'}${dates.length ? ', ' + (dates[0] === dates[dates.length - 1] ? fdate(dates[0]) : fdate(dates[0]) + ' to ' + fdate(dates[dates.length - 1])) : ''}`;
  const left = s.settle.reduce((a, x) => a + x.amountPaise, 0);
  $('#figs').innerHTML = [
    [money(s.total), 'Total spent'],
    [money(Math.round(s.total / (M.length || 1))), 'Average share'],
    [s.settle.length ? money(left) : 'Square', s.settle.length ? 'Still to settle' : 'Nothing owed'],
  ].map(([v, l]) => `<div><b>${esc(v)}</b><span>${esc(l)}</span></div>`).join('');

  $('#rhead').textContent = s.settle.length ? `${t.name}: ${s.settle.length} payment${s.settle.length > 1 ? 's' : ''} settle everything` : t.name;
  $('#settle').innerHTML = s.settle.length
    ? s.settle.map((x, i) => `<li><span class="who">${esc(nameOf(x.from))}<i>to</i>${esc(nameOf(x.to))}</span><span class="dots"></span><span class="num">${esc(money(x.amountPaise))}</span>${inPay(x) ? `<span class="act"><button class="link" data-paid="${i}" type="button">Mark as paid</button></span>` : ''}</li>`).join('')
    : '<li><span class="who">Everyone is square.</span></li>';

  const mx = Math.max(1, ...M.map((m) => Math.abs(s.net[m.id])));
  $('#bal').innerHTML = '<div class="h">Person</div><div class="h r pc">Paid</div><div class="h r pc">Share</div><div class="h"></div><div class="h r">Net</div>' + M.map((m) => {
    const n = s.net[m.id], a = s.adj[m.id];
    return `<div class="nm">${esc(m.name)}</div><div class="r num pc">${esc(money(s.paid[m.id]))}</div><div class="r num pc">${esc(money(s.share[m.id]))}${a ? `<span class="sub">${a > 0 ? '+' : '−'}${esc(money(a))} adjustment</span>` : ''}</div><div><div class="track"><i class="${n >= 0 ? 'pos' : 'neg'}" data-w="${(Math.abs(n) / mx) * 50}"></i></div></div><div class="r num ${n > 0 ? 'gets' : n < 0 ? 'owes' : ''}">${n === 0 ? 'Square' : (n > 0 ? 'gets ' : 'owes ') + esc(money(n))}</div>`;
  }).join('');
  for (const i of document.querySelectorAll('#bal .track i')) i.style.width = i.dataset.w + '%';

  const q = $('#q').value.trim().toLowerCase();
  const inSplit = (e) => new Set(e.shares.map((x) => x.memberId));
  const splitText = (e) => {
    const S = inSplit(e), inn = M.filter((m) => S.has(m.id)), out = M.filter((m) => !S.has(m.id));
    if (!inn.length) return 'Nobody (not counted)';
    if (!out.length) return 'Everyone';
    if (out.length < inn.length && out.length <= 3) return 'All but ' + out.map((m) => m.name).join(', ');
    return inn.map((m) => m.name).join(', ');
  };
  const each = (e) => { const w = e.shares.reduce((a, x) => a + x.weight, 0); return w ? Math.round(e.amountPaise / w) : 0; };
  const rows = list.filter((e) => !q || (e.description + ' ' + nameOf(e.paidBy) + ' ' + fdate(e.date)).toLowerCase().includes(q));
  $('#exps').innerHTML = rows.length ? rows.map((e) => {
    const by = e.updatedByName && e.updatedByName !== e.createdByName ? `Added by ${e.createdByName}, edited by ${e.updatedByName}` : `Added by ${e.createdByName}`;
    const showExpr = e.expr && String(Number(e.expr)) !== e.expr;
    return `<tr data-e="${esc(e.id)}"><td data-l="Date" class="num">${esc(fdate(e.date))}</td><td data-l="What" class="what"><button type="button" class="cellbtn" data-e="${esc(e.id)}" aria-label="Edit ${esc(e.description)}">${esc(e.description)}</button><span class="sub by">${esc(by)}</span></td><td data-l="Paid by">${esc(nameOf(e.paidBy))}</td><td data-l="Amount" class="r"><span class="num">${esc(money(e.amountPaise))}</span>${showExpr ? `<span class="sub">${esc(e.expr)}</span>` : ''}</td><td data-l="Split">${esc(splitText(e))}</td><td data-l="Each" class="r num">${esc(money(each(e)))}</td></tr>`;
  }).join('') : `<tr><td colspan="6" class="note">${q ? 'No expenses match.' : 'No expenses yet. Add the first one.'}</td></tr>`;
  $('#expFoot').innerHTML = rows.length ? `<tr><td></td><td>${q ? 'Shown' : 'Total'}</td><td></td><td class="r num" data-l="${q ? 'Shown' : 'Total'}">${esc(money(rows.reduce((a, e) => a + e.amountPaise, 0)))}</td><td></td><td></td></tr>` : '';

  const opts = M.map((m) => `<option value="${esc(m.id)}">${esc(m.name)}</option>`).join('');
  for (const sel of ['#xfrom', '#xto']) { const el = $(sel), v = el.value; el.innerHTML = opts; if (M.some((m) => m.id === v)) el.value = v; }
  if ($('#xfrom').value === $('#xto').value && M[1]) $('#xto').value = M.find((m) => m.id !== $('#xfrom').value).id;
  $('#xl').innerHTML = O.transfers.length ? O.transfers.map((x) => `<li><span><b>${esc(nameOf(x.from))}</b> ${x.kind === 'owes' ? 'owes' : 'paid'} <b>${esc(nameOf(x.to))}</b> <span class="num">${esc(money(x.amountPaise))}</span>${x.note ? ` <span class="note">· ${esc(x.note)}</span>` : ''} <span class="note">· added by ${esc(x.createdByName)}</span></span>${x.kind !== 'paid' || inPay(x) ? `<button class="link" data-dx="${esc(x.id)}" type="button">Remove</button>` : ''}</li>`).join('') : '<li class="note">None yet.</li>';

  const base = `/api/outings/${encodeURIComponent(t.id)}/export?format=`;
  $('#csvLink').href = base + 'csv';
  $('#jsonLink').href = base + 'json';
  drawFlow();
}

// "Who pays whom" ribbons (unchanged drawing from the prototype; colours via classes for the CSP)
const fig = $('#flow'), svg = fig.querySelector('svg');
function drawFlow() {
  fig.querySelector('.empty')?.remove();
  if (!last) { svg.innerHTML = ''; return; }
  const S = last.settle, W = fig.clientWidth;
  if (!W) return;
  if (!S.length) { svg.innerHTML = ''; fig.insertAdjacentHTML('beforeend', '<div class="empty">Nothing to settle. Everyone is square.</div>'); return; }
  const tot = (ids, key) => ids.map((id) => ({ id, a: S.filter((s) => s[key] === id).reduce((x, s) => x + s.amountPaise, 0) })).sort((p, q) => q.a - p.a);
  const D = tot([...new Set(S.map((s) => s.from))], 'from'), C = tot([...new Set(S.map((s) => s.to))], 'to'), T = S.reduce((x, s) => x + s.amountPaise, 0);
  const minS = 44, gap = 12, pad = 18, H = Math.max(340, Math.max(D.length, C.length) * (minS + gap) + 2 * pad);
  if (Math.abs(fig.clientHeight - H) > 1) fig.style.minHeight = H + 'px';
  const lay = (col) => {
    const avail = H - 2 * pad - gap * (col.length - 1);
    let k = avail / T;
    for (let n = 0; n < 8; n++) {
      const used = col.reduce((x, p) => x + Math.max(minS, p.a * k), 0);
      if (used <= avail + 0.5) break;
      const big = col.filter((p) => p.a * k > minS), bigA = big.reduce((x, p) => x + p.a, 0);
      k = (avail - (col.length - big.length) * minS) / (bigA || 1);
    }
    const used = col.reduce((x, p) => x + Math.max(minS, p.a * k), 0) + gap * (col.length - 1);
    let y = (H - used) / 2;
    const o = {};
    col.forEach((p) => { const s = Math.max(minS, p.a * k), h = Math.max(3, p.a * k); o[p.id] = { y: y + (s - h) / 2, h, cy: y + s / 2, off: 0, a: p.a }; y += s + gap; });
    return o;
  };
  const dl = lay(D), cl = lay(C), lw = W < 520 ? 84 : 124, nw = 6, x0 = lw, x1 = W - lw - nw, mid = (x0 + nw + x1) / 2;
  let out = '';
  for (const s of S) {
    const a = dl[s.from], b = cl[s.to], ha = (s.amountPaise / a.a) * a.h, hb = (s.amountPaise / b.a) * b.h, ya = a.y + a.off, yb = b.y + b.off;
    a.off += ha; b.off += hb;
    out += `<path class="rb" d="M${x0 + nw},${ya}C${mid},${ya} ${mid},${yb} ${x1},${yb}L${x1},${yb + hb}C${mid},${yb + hb} ${mid},${ya + ha} ${x0 + nw},${ya + ha}Z"><title>${esc(nameOf(s.from))} pays ${esc(nameOf(s.to))} ${esc(money(s.amountPaise))}</title></path>`;
  }
  const short = (n) => (W < 520 && n.length > 9 ? n.slice(0, 8) + '…' : n);
  for (const p of D) { const o = dl[p.id]; out += `<rect x="${x0}" y="${o.y}" width="${nw}" height="${o.h}" rx="3" fill="var(--owes)"/><text x="${x0 - 10}" y="${o.cy - 2}" text-anchor="end">${esc(short(nameOf(p.id)))}</text><text class="a o" x="${x0 - 10}" y="${o.cy + 16}" text-anchor="end">${esc(money(p.a))}</text>`; }
  for (const p of C) { const o = cl[p.id]; out += `<rect x="${x1}" y="${o.y}" width="${nw}" height="${o.h}" rx="3" fill="var(--gets)"/><text x="${x1 + nw + 10}" y="${o.cy - 2}">${esc(short(nameOf(p.id)))}</text><text class="a g" x="${x1 + nw + 10}" y="${o.cy + 16}">${esc(money(p.a))}</text>`; }
  svg.innerHTML = out;
}
new ResizeObserver(() => drawFlow()).observe(fig);

// ---------------------------------------------------------------- toast with undo

let toastT = 0, undoFn = null;
function toast(msg, undo) {
  $('#toastMsg').textContent = msg;
  undoFn = undo || null;
  $('#toastUndo').classList.toggle('hide', !undo);
  $('#toast').classList.add('show');
  clearTimeout(toastT);
  toastT = setTimeout(() => $('#toast').classList.remove('show'), 6000);
}
$('#toastUndo').onclick = async () => {
  $('#toast').classList.remove('show');
  const fn = undoFn; undoFn = null;
  try { await fn?.(); } catch (e) { toast('Undo failed: ' + e.message); }
};

// ---------------------------------------------------------------- group code and name

let pendingCode = '', pickedName = '', pinName = '', pinMode = '';

function showSignIn(message) {
  me = null; O = null; outings = []; tid = null; last = null;
  clearInterval(pollTimer);
  for (const d of document.querySelectorAll('dialog[open]')) d.close();
  // Remove every rendered figure so nothing private stays in the page.
  for (const s of ['#figs', '#settle', '#bal', '#exps', '#expFoot', '#xl', '#trip', '#histList']) $(s).innerHTML = '';
  svg.innerHTML = '';
  $('#appShell').classList.add('hide');
  $('#boot').classList.add('hide');
  $('#lock').classList.remove('hide');
  $('#lform').classList.remove('hide');
  $('#nform').classList.add('hide');
  $('#pform').classList.add('hide');
  $('#lpin').value = ''; $('#lpin2').value = '';
  $('#lmsg').textContent = 'Our group’s shared bills. Enter the group code.';
  $('#lerr').textContent = message || '';
  $('#lcode').focus();
}

$('#lshow').onclick = () => {
  const i = $('#lcode');
  i.type = i.type === 'password' ? 'text' : 'password';
  $('#lshow').textContent = i.type === 'password' ? 'Show' : 'Hide';
};

$('#lform').onsubmit = async (ev) => {
  ev.preventDefault();
  const code = $('#lcode').value.trim();
  if (!code) return;
  busy($('#lbtn'), true, 'Checking…');
  $('#lerr').textContent = '';
  try {
    const r = await api('POST', '/auth/code', { code });
    pendingCode = code;
    $('#lcode').value = '';
    pickedName = '';
    $('#lnames').innerHTML = r.names.map((n) => `<button type="button" class="chip" data-n="${esc(n)}" aria-pressed="false">${esc(n)}</button>`).join('');
    $('#lnew').placeholder = r.names.length ? 'Or type your name' : 'Your name';
    $('#lform').classList.add('hide');
    $('#nform').classList.remove('hide');
    $('#lmsg').textContent = 'Code accepted.';
    (r.names.length ? $('#lnames button') : $('#lnew')).focus();
  } catch (e) {
    $('#lerr').textContent = e.message;
    $('#lcode').select();
  } finally { busy($('#lbtn'), false, 'Checking…'); }
};

$('#lnames').onclick = (ev) => {
  const b = ev.target.closest('[data-n]');
  if (!b) return;
  pickedName = b.dataset.n;
  for (const x of $('#lnames').children) x.setAttribute('aria-pressed', x === b);
  $('#lnew').value = '';
};
$('#lnew').oninput = () => { if ($('#lnew').value.trim()) { pickedName = ''; for (const x of $('#lnames').children) x.setAttribute('aria-pressed', 'false'); } };

$('#nform').onsubmit = async (ev) => {
  ev.preventDefault();
  const name = $('#lnew').value.trim() || pickedName;
  if (!name) { $('#lerr').textContent = 'Pick your name or type it.'; return; }
  busy($('#nbtn'), true, 'Opening…');
  $('#lerr').textContent = '';
  try {
    const r = await api('POST', '/auth/code', { code: pendingCode, name });
    showPin(r.name || name, r.needPin);
  } catch (e) {
    $('#lerr').textContent = e.message;
    if (e.code === 'wrong_code') showSignIn('The group code was changed. Enter the new one.');
  } finally { busy($('#nbtn'), false, 'Opening…'); }
};

// Personal PIN: chosen the first time a name is used, entered on every new device after that.
function showPin(name, mode) {
  pinName = name; pinMode = mode === 'set' ? 'set' : 'enter';
  const set = pinMode === 'set';
  $('#nform').classList.add('hide');
  $('#pform').classList.remove('hide');
  $('#ptitle').textContent = set ? `Choose a PIN, ${name}` : `Enter your PIN, ${name}`;
  $('#pnote').textContent = set
    ? '4 to 6 digits. You’ll need it with the group code on each new device, and it stops others from using your name.'
    : 'The PIN you chose the first time you used this name.';
  $('#lpin').autocomplete = set ? 'new-password' : 'current-password';
  $('#lpin2').classList.toggle('hide', !set);
  $('#lpin').value = ''; $('#lpin2').value = '';
  $('#lmsg').textContent = 'Code accepted.';
  $('#lpin').focus();
}

$('#pback').onclick = () => {
  $('#pform').classList.add('hide');
  $('#nform').classList.remove('hide');
  $('#lerr').textContent = '';
  $('#lnew').focus();
};

$('#pform').onsubmit = async (ev) => {
  ev.preventDefault();
  const pin = $('#lpin').value.trim();
  if (!/^[0-9]{4,6}$/.test(pin)) { $('#lerr').textContent = 'A PIN is 4 to 6 digits.'; $('#lpin').focus(); return; }
  if (pinMode === 'set' && $('#lpin2').value.trim() !== pin) { $('#lerr').textContent = 'The two PINs don’t match.'; $('#lpin2').select(); return; }
  busy($('#pbtn'), true, 'Opening…');
  $('#lerr').textContent = '';
  try {
    await api('POST', '/auth/code', { code: pendingCode, name: pinName, pin });
    pendingCode = '';
    $('#lpin').value = ''; $('#lpin2').value = '';
    await boot();
  } catch (e) {
    $('#lerr').textContent = e.message;
    if (e.code === 'wrong_code') showSignIn('The group code was changed. Enter the new one.');
    else if (e.code === 'pin_taken') showPin(pinName, 'enter');
    else $('#lpin').select();
  } finally { busy($('#pbtn'), false, 'Opening…'); }
};

$('#lockBtn').onclick = async () => {
  try { await api('POST', '/auth/logout'); } catch {}
  location.replace('/');
};

// ---------------------------------------------------------------- expense dialog

const dExp = $('#dExp');
let draft = null;
const open = (d) => d.showModal();
const close = (d) => d.close();
function busy(btn, on, label) { btn.disabled = on; if (label) btn.textContent = on ? label : btn.dataset.label || btn.textContent; }
for (const b of document.querySelectorAll('button[type=submit]')) b.dataset.label = b.textContent;

function chips() {
  $('#eSplit').innerHTML = O.members.map((m) => `<button type="button" class="chip" data-m="${esc(m.id)}" aria-pressed="${draft.split.has(m.id)}">${esc(m.name)}</button>`).join('');
}
function editExp(id) {
  if (!O) return;
  const e = id ? O.expenses.find((x) => x.id === id) : null;
  if (id && !e) { toast('That expense was deleted by someone else.'); return; }
  draft = e
    ? { id: e.id, version: e.version, split: new Set(e.shares.map((s) => s.memberId)), oid: tid }
    : { id: null, version: null, split: new Set(O.members.map((m) => m.id)), oid: tid };
  $('#eTitle').textContent = e ? 'Edit expense' : 'Add expense';
  $('#eDel').classList.toggle('hide', !e);
  $('#eErr').textContent = '';
  $('#eWho').textContent = e ? (e.updatedByName && e.updatedByName !== e.createdByName ? `Added by ${e.createdByName}, last edited by ${e.updatedByName}.` : `Added by ${e.createdByName}.`) : '';
  $('#eBy').innerHTML = O.members.map((m) => `<option value="${esc(m.id)}">${esc(m.name)}</option>`).join('');
  $('#eBy').value = e ? e.paidBy : O.members[0]?.id;
  $('#eDate').value = e ? e.date : today();
  $('#eDesc').value = e ? e.description : '';
  $('#eAmt').value = e ? (e.expr || String(e.amountPaise / 100)) : '';
  calcNote(); chips(); open(dExp);
  if (!e) $('#eDesc').focus();
}
function calcNote() {
  const v = $('#eAmt').value.trim();
  let s = '';
  if (v) {
    try {
      const p = parseAmount(v);
      if (p <= 0) s = 'Amount must be more than zero';
      else s = String(p / 100) !== v.replace(/[,\s]/g, '') ? '= ' + money(p) : '';
    } catch { s = 'Not a number yet'; }
  }
  $('#eCalc').textContent = s;
}
$('#eAmt').oninput = calcNote;
// + − × ÷ keys for phones, whose number pad has no signs. Pressing one keeps the keyboard open.
$('#eOps').addEventListener('pointerdown', (ev) => { if (ev.target.closest('[data-op]')) ev.preventDefault(); });
$('#eOps').onclick = (ev) => {
  const b = ev.target.closest('[data-op]'); if (!b) return;
  const i = $('#eAmt'), at = i.selectionStart ?? i.value.length, to = i.selectionEnd ?? at;
  i.value = i.value.slice(0, at) + b.dataset.op + i.value.slice(to);
  i.focus(); i.setSelectionRange(at + 1, at + 1);
  calcNote();
};
$('#eSplit').onclick = (ev) => {
  const b = ev.target.closest('[data-m]'); if (!b) return;
  const id = b.dataset.m;
  if (draft.split.has(id)) draft.split.delete(id); else draft.split.add(id);
  b.setAttribute('aria-pressed', draft.split.has(id));
};
$('#eAll').onclick = () => { O.members.forEach((m) => draft.split.add(m.id)); chips(); };
$('#eNone').onclick = () => { draft.split.clear(); chips(); };
$('#eCancel').onclick = () => close(dExp);

const expenseBody = (d) => ({
  date: $('#eDate').value || today(),
  description: $('#eDesc').value.trim(),
  paidBy: $('#eBy').value,
  amount: $('#eAmt').value.trim(),
  split: O.members.filter((m) => d.split.has(m.id)).map((m) => ({ memberId: m.id, weight: 1 })),
});

$('#fExp').onsubmit = async (ev) => {
  ev.preventDefault();
  let p;
  try { p = parseAmount($('#eAmt').value); } catch { $('#eErr').textContent = 'Enter an amount, for example 1196 or 3300/2.'; return; }
  if (p <= 0) { $('#eErr').textContent = 'Enter an amount above zero.'; return; }
  if (!$('#eDesc').value.trim()) { $('#eErr').textContent = 'Add a description.'; return; }
  if (!draft.split.size) { $('#eErr').textContent = 'Pick at least one person to split with.'; return; }
  if (draft.oid !== tid) { $('#eErr').textContent = 'You switched outings. Close this and start again.'; return; }
  const body = expenseBody(draft);
  $('#eErr').textContent = '';
  busy($('#eSave'), true, 'Saving…');
  try {
    if (draft.id) await write('PUT', `/api/outings/${tid}/expenses/${draft.id}`, { ...body, version: draft.version });
    else await write('POST', `/api/outings/${tid}/expenses`, body);
    close(dExp); // only after the server confirmed the save
  } catch (e) {
    if (e.code === 'conflict') {
      await loadOuting(tid, true);
      const fresh = O?.expenses.find((x) => x.id === draft.id);
      if (fresh) {
        draft.version = fresh.version;
        $('#eErr').textContent = `${fresh.updatedByName || 'Someone'} changed this expense just now. Their version is in the list behind this window. Save again to replace it with yours, or Cancel to keep theirs.`;
      } else $('#eErr').textContent = 'Someone deleted this expense just now.';
    } else if (e.status === 404 && draft.id) {
      $('#eErr').textContent = 'Someone deleted this expense just now.';
      await loadOuting(tid, true);
    } else {
      $('#eErr').textContent = e.message;
    }
  } finally {
    busy($('#eSave'), false, 'Saving…');
  }
};

$('#eDel').onclick = async () => {
  const e = O.expenses.find((x) => x.id === draft.id);
  if (!e) return;
  const oid = tid;
  busy($('#eDel'), true);
  try {
    await write('DELETE', `/api/outings/${oid}/expenses/${e.id}?version=${draft.version}`);
    close(dExp);
    const again = { date: e.date, description: e.description, paidBy: e.paidBy, amount: e.expr || String(e.amountPaise / 100), split: e.shares };
    toast(`Deleted “${e.description}”`, async () => {
      await write('POST', `/api/outings/${oid}/expenses`, again);
      if (oid !== tid) await loadOuting(tid, true);
      toast(`Restored “${e.description}”`);
    });
  } catch (err) {
    $('#eErr').textContent = err.code === 'conflict' ? 'Someone changed this expense just now. Check the list and try again.' : err.message;
    if (err.code === 'conflict') await loadOuting(tid, true);
  } finally { busy($('#eDel'), false); }
};

$('#exps').onclick = (ev) => { const r = ev.target.closest('[data-e]'); if (r) editExp(r.dataset.e); };
$('#addExp').onclick = $('#addTop').onclick = () => editExp(null);
$('#q').oninput = render;

// ---------------------------------------------------------------- outing dialog

const dTrip = $('#dTrip');
let tdraft = null, delArm = false, selfArm = false;
const isMe = (n) => !!me && n.trim().toLowerCase() === me.name.toLowerCase();
async function loadPeople() {
  try {
    const r = await api('GET', '/api/people');
    $('#peopleList').innerHTML = r.names.map((n) => `<option value="${esc(n)}"></option>`).join('');
  } catch { /* suggestions only */ }
}
const used = (id) => O && (O.expenses.some((e) => e.paidBy === id || e.shares.some((s) => s.memberId === id)) || O.transfers.some((x) => x.from === id || x.to === id));
function memRows() {
  $('#tMem').innerHTML = tdraft.members.map((m, i) => {
    const u = !tdraft.isNew && m.id && used(m.id);
    return `<div class="mem"><input data-i="${i}" value="${esc(m.name)}" aria-label="Name" maxlength="40" list="peopleList"><button type="button" class="g" data-rm="${i}" ${u ? 'disabled title="Used in expenses or adjustments"' : ''}>Remove</button></div>`;
  }).join('') || '<p class="note">No people yet.</p>';
}
function editTrip(isNew) {
  tdraft = isNew || !O
    ? { name: '', currency: '₹', members: me ? [{ name: me.name }] : [], isNew: true }
    : { id: O.outing.id, version: O.outing.version, name: O.outing.name, currency: O.outing.currency, members: O.members.map((m) => ({ ...m })) };
  delArm = false; selfArm = false;
  loadPeople();
  $('#tTitle').textContent = tdraft.isNew ? 'New outing' : 'Edit outing';
  $('#tDel').classList.toggle('hide', !!tdraft.isNew);
  $('#tDel').textContent = 'Delete outing';
  $('#tName').value = tdraft.name; $('#tCur').value = tdraft.currency; $('#tAdd').value = ''; $('#tErr').textContent = '';
  memRows(); open(dTrip);
  if (tdraft.isNew) $('#tName').focus();
}
$('#tMem').oninput = (ev) => { const i = ev.target.dataset.i; if (i != null) { tdraft.members[i].name = ev.target.value; selfArm = false; } };
$('#tMem').onclick = (ev) => { const i = ev.target.dataset.rm; if (i != null && !ev.target.disabled) { tdraft.members.splice(i, 1); selfArm = false; memRows(); } };
const addMem = () => { const n = $('#tAdd').value.trim(); if (!n) return; tdraft.members.push({ name: n }); $('#tAdd').value = ''; memRows(); $('#tAdd').focus(); };
$('#tAddBtn').onclick = addMem;
$('#tAdd').onkeydown = (ev) => { if (ev.key === 'Enter') { ev.preventDefault(); addMem(); } };
$('#tCancel').onclick = () => close(dTrip);
$('#fTrip').onsubmit = async (ev) => {
  ev.preventDefault();
  if ($('#tAdd').value.trim()) addMem();
  const ms = tdraft.members.map((m) => ({ ...m, name: m.name.trim() })).filter((m) => m.name);
  if (!$('#tName').value.trim()) { $('#tErr').textContent = 'Name the outing.'; return; }
  if (ms.length < 2) { $('#tErr').textContent = 'Add at least two people.'; return; }
  if (new Set(ms.map((m) => m.name.toLowerCase())).size < ms.length) { $('#tErr').textContent = 'Two people have the same name.'; return; }
  const leaving = !ms.some((m) => isMe(m.name));
  if (leaving && !selfArm) {
    selfArm = true;
    $('#tErr').textContent = `You (${me?.name}) aren’t in the list, so you won’t see this outing after saving. Save again to confirm, or add yourself.`;
    return;
  }
  const body = { name: $('#tName').value.trim(), currency: $('#tCur').value.trim() || '₹', members: ms.map((m) => (m.id ? { id: m.id, name: m.name } : { name: m.name })) };
  busy($('#tSave'), true, 'Saving…');
  try {
    if (tdraft.isNew) {
      const r = await api('POST', '/api/outings', body);
      if (leaving) toast('Outing created. It isn’t shared with you, so it’s not in your list.');
      else setOuting(r.outing);
    } else {
      await write('PATCH', `/api/outings/${tdraft.id}`, { ...body, version: tdraft.version });
      if (leaving) {
        outings = outings.filter((o) => o.id !== tdraft.id);
        O = null; tid = null;
        await pickOuting();
        toast('Saved. You’re no longer in that outing.');
      }
    }
    close(dTrip);
  } catch (e) {
    if (e.code === 'conflict') {
      await loadOuting(tid, true);
      tdraft.version = O.outing.version;
      $('#tErr').textContent = 'Someone else edited this outing just now. Save again to replace their changes with yours, or Cancel to keep theirs.';
    } else $('#tErr').textContent = e.message;
  } finally { busy($('#tSave'), false); }
};
$('#tDel').onclick = async () => {
  if (!delArm) { delArm = true; $('#tDel').textContent = 'Click again to delete everything'; return; }
  const id = tdraft.id;
  busy($('#tDel'), true);
  try {
    await api('DELETE', `/api/outings/${id}`);
    close(dTrip);
    outings = outings.filter((o) => o.id !== id);
    O = null; tid = null;
    await pickOuting();
    toast('Outing deleted');
  } catch (e) { $('#tErr').textContent = e.message; } finally { busy($('#tDel'), false); }
};
$('#editTrip').onclick = () => editTrip(false);
$('#newTrip').onclick = () => editTrip(true);
$('#startBtn').onclick = () => editTrip(true);
$('#trip').onchange = async (ev) => { tid = null; O = null; await pickOuting(ev.target.value); };

// ---------------------------------------------------------------- settle-up actions and adjustments

$('#settle').onclick = async (ev) => {
  const btn = ev.target.closest('[data-paid]');
  if (!btn || !O) return;
  const s = O.summary.settle[Number(btn.dataset.paid)];
  if (!s) return;
  const oid = tid;
  btn.disabled = true;
  try {
    const r = await write('POST', `/api/outings/${oid}/settle`, { from: s.from, to: s.to, amountPaise: s.amountPaise, rev: O.outing.rev });
    const who = `${nameOf(s.from)} paid ${nameOf(s.to)} ${money(s.amountPaise)}`;
    toast(who, async () => { await write('DELETE', `/api/outings/${oid}/transfers/${r.id}`); if (oid !== tid) await loadOuting(tid, true); toast('Payment removed'); });
  } catch (e) {
    toast(e.message);
    if (e.code === 'conflict') await loadOuting(tid, true);
    btn.disabled = false;
  }
};

$('#xl').onclick = async (ev) => {
  const id = ev.target.dataset.dx;
  if (!id) return;
  const x = O.transfers.find((t) => t.id === id);
  if (!x) return;
  const oid = tid;
  ev.target.disabled = true;
  try {
    await write('DELETE', `/api/outings/${oid}/transfers/${id}`);
    const again = { from: x.from, to: x.to, kind: x.kind, amount: String(x.amountPaise / 100), note: x.note, date: x.date };
    toast('Removed', async () => { await write('POST', `/api/outings/${oid}/transfers`, again); if (oid !== tid) await loadOuting(tid, true); toast('Restored'); });
  } catch (e) { toast(e.message); ev.target.disabled = false; }
};

$('#xform').onsubmit = async (ev) => {
  ev.preventDefault();
  let p;
  try { p = parseAmount($('#xamt').value); } catch { $('#xerr').textContent = 'Enter an amount.'; return; }
  if (p <= 0) { $('#xerr').textContent = 'Enter an amount above zero.'; return; }
  if ($('#xfrom').value === $('#xto').value) { $('#xerr').textContent = 'Pick two different people.'; return; }
  if ($('#xkind').value === 'paid' && !inPay({ from: $('#xfrom').value, to: $('#xto').value })) {
    $('#xerr').textContent = 'You can only record a payment you made or received.'; return;
  }
  $('#xerr').textContent = '';
  busy($('#xadd'), true);
  try {
    await write('POST', `/api/outings/${tid}/transfers`, { from: $('#xfrom').value, to: $('#xto').value, kind: $('#xkind').value, amount: $('#xamt').value.trim(), note: $('#xnote').value.trim(), date: today() });
    $('#xamt').value = ''; $('#xnote').value = '';
  } catch (e) { $('#xerr').textContent = e.message; } finally { busy($('#xadd'), false); }
};

$('#copy').onclick = async () => {
  if (!O) return;
  const s = O.summary.settle;
  const txt = `${O.outing.name}: settle up\n` + (s.length ? s.map((x) => `${nameOf(x.from)} → ${nameOf(x.to)}: ${money(x.amountPaise)}`).join('\n') : 'Everyone is square.');
  try { await navigator.clipboard.writeText(txt); toast('Copied. Paste it in the group chat.'); }
  catch { const b = $('#copyBox'); b.value = txt; b.classList.remove('hide'); b.select(); }
};

// ---------------------------------------------------------------- recent changes

const ENTITY = { expense: 'expense', transfer: 'adjustment', outing: 'outing' };
function describe(a) {
  const d = a.detail || {};
  const amt = d.amountPaise ? ' ' + money(d.amountPaise) : '';
  if (a.action === 'import') return 'moved this outing from the old app';
  if (a.entity === 'transfer') return `${a.action === 'delete' ? 'removed' : 'added'} ${d.kind === 'paid' ? 'a payment' : 'an adjustment'}${amt}${d.from ? ` (${nameOf(d.from)} → ${nameOf(d.to)})` : ''}`;
  const verb = { create: 'added', update: 'edited', delete: 'deleted' }[a.action] || a.action;
  return `${verb} ${ENTITY[a.entity] || a.entity}${d.description ? ` “${d.description}”` : d.name ? ` “${d.name}”` : ''}${amt}`;
}
$('#histBtn').onclick = async () => {
  try {
    const r = await api('GET', `/api/outings/${tid}/activity`);
    $('#histList').innerHTML = r.activity.length ? r.activity.map((a) => `<li><span><b>${esc(a.userName || 'Someone')}</b> ${esc(describe(a))}</span><span class="note">${esc(new Date(a.at).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }))}</span></li>`).join('') : '<li class="note">Nothing yet.</li>';
    open($('#dHist'));
  } catch (e) { toast(e.message); }
};

// ---------------------------------------------------------------- home screen

// Offered only in a browser tab, not once it already runs from the home screen. On Android/Chrome the
// browser's own install prompt is used when it is available; otherwise the dialog explains the steps.
let installPrompt = null;
const standalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
$('#installWrap').classList.toggle('hide', standalone());
addEventListener('beforeinstallprompt', (ev) => { ev.preventDefault(); installPrompt = ev; });
addEventListener('appinstalled', () => { installPrompt = null; $('#installWrap').classList.add('hide'); });
$('#installBtn').onclick = async () => {
  if (installPrompt) { const p = installPrompt; installPrompt = null; await p.prompt(); return; }
  open($('#dInstall'));
};

// ---------------------------------------------------------------- boot

async function boot() {
  try {
    const r = await api('GET', '/api/me');
    me = r.user;
  } catch (e) {
    if (e.status !== 401) { $('#boot').textContent = e.message; return; }
    return; // showSignIn already ran
  }
  $('#lock').classList.add('hide');
  $('#boot').classList.add('hide');
  $('#appShell').classList.remove('hide');
  try { await loadList(); } catch (e) { toast(e.message); }
  await pickOuting();
  render();
  startPolling();
}

boot();
