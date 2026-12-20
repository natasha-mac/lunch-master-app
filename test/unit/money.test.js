import { describe, it, expect } from 'vitest';
import { parseAmount, formatMoney, isValidPaise } from '../../public/js/shared/money.js';

describe('parseAmount', () => {
  it.each([
    ['1196', 119600],
    ['1,196.50', 119650],
    ['₹ 2,300', 230000],
    ['2088-169-179', 174000],
    ['742-390', 35200],
    ['3300/2', 165000],
    ['(100+50)*2', 30000],
    ['3x250', 75000],
    ['0.1+0.2', 30],
    ['.5', 50],
    ['10/3', 333],
  ])('%s → %i paise', (input, paise) => {
    expect(parseAmount(input)).toBe(paise);
  });

  it.each(['', 'abc', '1+', '(1+2', '1/0', '2**3', 'alert(1)', '1e5', '1'.repeat(61)])('rejects %j', (input) => {
    expect(() => parseAmount(input)).toThrow();
  });

  it('can produce negative or zero values, which callers must reject', () => {
    expect(parseAmount('-500')).toBe(-50000);
    expect(isValidPaise(parseAmount('-500'))).toBe(false);
    expect(isValidPaise(parseAmount('5-5'))).toBe(false);
  });
});

describe('isValidPaise', () => {
  it('accepts positive whole paise within range only', () => {
    expect(isValidPaise(1)).toBe(true);
    expect(isValidPaise(0)).toBe(false);
    expect(isValidPaise(1.5)).toBe(false);
    expect(isValidPaise(100_000_000_01)).toBe(false);
  });
});

describe('formatMoney', () => {
  it('formats Indian grouping and drops .00', () => {
    expect(formatMoney(416714)).toBe('₹4,167.14');
    expect(formatMoney(3599800)).toBe('₹35,998');
    expect(formatMoney(1234567800)).toBe('₹1,23,45,678');
    expect(formatMoney(-50050, '$')).toBe('$500.50');
  });
});
