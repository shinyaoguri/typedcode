import { describe, expect, it } from 'vitest';
import { MAX_RUN_ARG_LENGTH, MAX_RUN_ARGS, isValidRunArgs, validateRunArgs } from '../runArgs.js';

describe('validateRunArgs (#712)', () => {
  it('accepts up to the maximum number of arguments, each up to the maximum length, including empty strings', () => {
    const args = Array.from({ length: MAX_RUN_ARGS }, (_, i) => (i === 0 ? '' : 'x'.repeat(MAX_RUN_ARG_LENGTH)));
    expect(validateRunArgs(args)).toEqual({ ok: true });
  });

  it('rejects one argument more than the maximum count', () => {
    expect(validateRunArgs(Array.from({ length: MAX_RUN_ARGS + 1 }, () => 'x'))).toEqual({
      ok: false,
      reason: 'tooMany',
      index: MAX_RUN_ARGS,
    });
  });

  it('rejects an argument one character longer than the maximum length, at its position', () => {
    expect(validateRunArgs(['ok', 'x'.repeat(MAX_RUN_ARG_LENGTH + 1)])).toEqual({
      ok: false,
      reason: 'tooLong',
      index: 1,
    });
  });

  it('rejects an argument with a NUL character, which a C argv string cannot hold', () => {
    expect(validateRunArgs(['ok', 'ok', 'a\0b'])).toEqual({ ok: false, reason: 'nul', index: 2 });
  });
});

describe('isValidRunArgs (#712)', () => {
  it('accepts only an array of strings within the limits', () => {
    expect(isValidRunArgs(['a', ''])).toBe(true);
    expect(isValidRunArgs([])).toBe(true);
    expect(isValidRunArgs('a')).toBe(false);
    expect(isValidRunArgs(['a', 1])).toBe(false);
    expect(isValidRunArgs(['a\0'])).toBe(false);
  });
});
