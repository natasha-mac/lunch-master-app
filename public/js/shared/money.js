// Money helpers shared by the browser and the Worker. All amounts are integer paise.

export const MAX_PAISE = 100_000_000_00; // ₹1,000,000,000.00 upper bound for any single amount

/**
 * Parse an amount typed by a person, e.g. "1196", "1,196.50", "2088-169-179", "3300/2".
 * Supports + - * / x and parentheses. Returns integer paise. Throws Error on anything else.
 * @param {string|number} src
 * @returns {number}
 */
export function parseAmount(src) {
  const s = String(src ?? '').replace(/[,\s₹$€£]/g, '');
  if (!s || s.length > 60) throw new Error('Enter an amount, for example 1196 or 3300/2.');
  let i = 0;
  const fail = () => { throw new Error('That amount isn’t a valid number or sum.'); };
  const atom = () => {
    if (s[i] === '(') { i++; const v = add(); if (s[i++] !== ')') fail(); return v; }
    if (s[i] === '-') { i++; return -atom(); }
    const m = /^(\d+\.?\d*|\.\d+)/.exec(s.slice(i));
    if (!m) fail();
    i += m[0].length;
    return Number(m[0]);
  };
  const mul = () => {
    let v = atom();
    while (s[i] === '*' || s[i] === '/' || s[i] === 'x') {
      const op = s[i++]; const r = atom();
      v = op === '/' ? v / r : v * r;
    }
    return v;
  };
  const add = () => {
    let v = mul();
    while (s[i] === '+' || s[i] === '-') {
      const op = s[i++]; const r = mul();
      v = op === '+' ? v + r : v - r;
    }
    return v;
  };
  const v = add();
  if (i !== s.length || !Number.isFinite(v)) fail();
  return Math.round(v * 100);
}

/** True when the value is a whole number of paise inside the allowed range and above zero. */
export function isValidPaise(p) {
  return Number.isSafeInteger(p) && p > 0 && p <= MAX_PAISE;
}

/**
 * Format paise for display: ₹4,167.14, ₹1,196 (no .00 for whole rupees). Sign is dropped.
 * @param {number} paise
 * @param {string} [currency]
 */
export function formatMoney(paise, currency = '₹') {
  const abs = Math.abs(Math.round(paise));
  const whole = abs % 100 === 0;
  return currency + (abs / 100).toLocaleString('en-IN', {
    minimumFractionDigits: whole ? 0 : 2,
    maximumFractionDigits: 2,
  });
}
