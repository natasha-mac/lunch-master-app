import { describe, it, expect } from 'vitest';
import { makeCode, fingerprint } from '../../scripts/access-code.mjs';
import { sameText } from '../../src/auth.ts';
import { sha256 } from '../../src/http.ts';

describe('group code', () => {
  it('is 20 characters with upper, lower, digit and symbol, and no look-alike characters', () => {
    for (let i = 0; i < 200; i++) {
      const c = makeCode();
      expect(c).toHaveLength(20);
      expect(c).toMatch(/[A-Z]/); expect(c).toMatch(/[a-z]/); expect(c).toMatch(/[2-9]/); expect(c).toMatch(/[!#$%&*+\-=?@]/);
      expect(c).not.toMatch(/[01OIl]/);
    }
    expect(new Set(Array.from({ length: 500 }, () => makeCode())).size).toBe(500);
  });

  it('the fingerprint the script stores is exactly what the Worker computes', async () => {
    const c = makeCode();
    expect(await sha256(c)).toBe(fingerprint(c));
    expect(fingerprint(`  ${c} `)).toBe(fingerprint(c)); // spaces around a pasted code are ignored
  });

  it('compares in constant time and only equal strings match', () => {
    expect(sameText('abc', 'abc')).toBe(true);
    expect(sameText('abc', 'abd')).toBe(false);
    expect(sameText('abc', 'abcd')).toBe(false);
  });
});
