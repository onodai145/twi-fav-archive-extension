import { describe, it, expect } from 'vitest';

describe('toolchain', () => {
  it('runs vitest with ES2022 features', () => {
    expect([1, 2, 3].at(-1)).toBe(3);
    expect(new URL('https://x.com/a?b=1').searchParams.get('b')).toBe('1');
  });
});
