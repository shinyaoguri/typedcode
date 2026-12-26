/**
 * 新仕様 typing-proof@1 の正準化 C (`canonicalizeV1`。#913、system-spec §4.11)。
 *
 * 正の例・JSON で書ける拒否の例は固定ベクタ `fixtures/spec-vectors/typing-proof-1/canonical.json` (作り直さない)。
 * JSON で書けない拒否 (`undefined`・`toJSON`・非有限数・plain でない object など) と `-0` はここで作る。
 */

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { canonicalizeV1, isWellFormedStringV1 } from '../specs/typingProofV1/canonical.js';
import { SpecV1Error, type SpecV1ErrorCode } from '../specs/typingProofV1/errors.js';
import { deterministicStringify } from '../utils/hashUtils.js';

const VECTOR_DIR = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'spec-vectors', 'typing-proof-1');

interface CanonicalVector {
  cases: { name: string; input: unknown; canonical: string; utf8Sha256: string }[];
  rejects: { name: string; input: unknown; code: SpecV1ErrorCode }[];
}

const vector = JSON.parse(readFileSync(join(VECTOR_DIR, 'canonical.json'), 'utf8')) as CanonicalVector;

function rejectionCode(value: unknown): SpecV1ErrorCode | 'accepted' {
  try {
    canonicalizeV1(value);
    return 'accepted';
  } catch (error) {
    if (error instanceof SpecV1Error) return error.code;
    throw error;
  }
}

describe('canonicalizeV1 fixed vector', () => {
  it.each(vector.cases)('reproduces the canonical form of "$name"', ({ input, canonical }) => {
    expect(canonicalizeV1(input)).toBe(canonical);
  });

  it.each(vector.cases)('hashes the UTF-8 bytes of "$name" to the recorded digest', ({ canonical, utf8Sha256 }) => {
    expect(bytesToHex(sha256(utf8ToBytes(canonical)))).toBe(utf8Sha256);
  });

  it.each(vector.rejects)('rejects "$name" with its recorded code', ({ input, code }) => {
    expect(rejectionCode(input)).toBe(code);
  });
});

describe('canonicalizeV1 RFC 8785 number examples', () => {
  it('writes 1e21 in exponent form', () => {
    expect(canonicalizeV1(1e21)).toBe('1e+21');
  });

  it('writes 0.1 + 0.2 with the shortest round-trip digits', () => {
    expect(canonicalizeV1(0.1 + 0.2)).toBe('0.30000000000000004');
  });

  it('writes -0 as 0', () => {
    expect(canonicalizeV1(-0)).toBe('0');
  });

  it('writes 1e-7 in exponent form', () => {
    expect(canonicalizeV1(1e-7)).toBe('1e-7');
  });
});

describe('canonicalizeV1 rejects values JSON.stringify would drop or rewrite', () => {
  it('rejects an undefined object value', () => {
    expect(rejectionCode({ a: undefined })).toBe('undefined-value');
  });

  it('rejects an undefined array element', () => {
    expect(rejectionCode([undefined])).toBe('undefined-value');
  });

  it('rejects an array hole', () => {
    // biome-ignore lint/suspicious/noSparseArray: 穴の拒否を確かめる
    expect(rejectionCode([1, , 3])).toBe('array-hole');
  });

  it('rejects an object with a toJSON method', () => {
    expect(rejectionCode({ toJSON: () => 'x' })).toBe('to-json');
  });

  it('rejects NaN', () => {
    expect(rejectionCode({ a: Number.NaN })).toBe('non-finite-number');
  });

  it('rejects Infinity', () => {
    expect(rejectionCode([Number.POSITIVE_INFINITY])).toBe('non-finite-number');
  });

  it('rejects -Infinity', () => {
    expect(rejectionCode(Number.NEGATIVE_INFINITY)).toBe('non-finite-number');
  });

  it('rejects a Date (it carries toJSON)', () => {
    expect(rejectionCode(new Date(0))).toBe('to-json');
  });

  it('rejects a Map', () => {
    expect(rejectionCode(new Map([['a', 1]]))).toBe('non-plain-object');
  });

  it('rejects a class instance', () => {
    class Point {
      x = 1;
    }
    expect(rejectionCode(new Point())).toBe('non-plain-object');
  });

  it('rejects a boxed string', () => {
    expect(rejectionCode(Object('a'))).toBe('non-plain-object');
  });

  it('rejects a bigint', () => {
    expect(rejectionCode({ a: 1n })).toBe('unsupported-type');
  });

  it('rejects a function value', () => {
    expect(rejectionCode([() => 1])).toBe('unsupported-type');
  });

  it('rejects a symbol value', () => {
    expect(rejectionCode(Symbol('a'))).toBe('unsupported-type');
  });

  it('rejects an object with a symbol key', () => {
    expect(rejectionCode({ [Symbol('a')]: 1 })).toBe('symbol-key');
  });

  it('rejects a cyclic object', () => {
    const a: Record<string, unknown> = {};
    a.self = a;
    expect(rejectionCode(a)).toBe('cyclic');
  });

  it('accepts the same object twice as siblings (only ancestors count as cycles)', () => {
    const shared = { x: 1 };
    expect(canonicalizeV1([shared, shared])).toBe('[{"x":1},{"x":1}]');
  });

  it('rejects a cyclic array', () => {
    const a: unknown[] = [];
    a.push(a);
    expect(rejectionCode(a)).toBe('cyclic');
  });

  it('accepts the same array twice as siblings', () => {
    const shared = [1];
    expect(canonicalizeV1({ a: shared, b: shared })).toBe('{"a":[1],"b":[1]}');
  });

  it('accepts an object with a null prototype', () => {
    const value = Object.create(null) as Record<string, unknown>;
    value.b = 1;
    value.a = 2;
    expect(canonicalizeV1(value)).toBe('{"a":2,"b":1}');
  });

  it('reports the path of the rejected value', () => {
    try {
      canonicalizeV1({ a: [1, { b: undefined }] });
      expect.unreachable();
    } catch (error) {
      expect((error as SpecV1Error).path).toBe('$.a[1].b');
    }
  });

  it('rejects any value that contains undefined somewhere', async () => {
    await fc.assert(
      fc.property(fc.jsonValue(), fc.array(fc.oneof(fc.string(), fc.nat(3))), (value, route) => {
        // value の中の 1 か所 (route で辿れるところ) に undefined を埋め、外側を配列で包む
        const holder: unknown[] = [value];
        let parent: unknown = holder;
        let key: string | number = 0;
        for (const step of route) {
          const node: unknown = (parent as Record<string | number, unknown>)[key];
          if (Array.isArray(node) && node.length > 0) {
            parent = node;
            key = typeof step === 'number' ? step % node.length : 0;
          } else if (node !== null && typeof node === 'object' && Object.keys(node).length > 0) {
            const keys = Object.keys(node);
            parent = node;
            key = keys[(typeof step === 'number' ? step : step.length) % keys.length] as string;
          } else {
            break;
          }
        }
        Object.defineProperty(parent, key, { value: undefined, enumerable: true, writable: true, configurable: true });
        return rejectionCode(holder) === 'undefined-value';
      }),
      { seed: 913 }
    );
  });
});

describe('canonicalizeV1 and the legacy deterministicStringify', () => {
  /** 整数の形のキー (JS の列挙順が UTF-16 順と食い違う) を含まない JSON 値 */
  const jsonWithoutIndexKeys = fc.jsonValue().filter(function noIndexKey(value: unknown): boolean {
    if (Array.isArray(value)) return value.every(noIndexKey);
    if (value !== null && typeof value === 'object') {
      return Object.entries(value).every(([k, v]) => !/^(0|[1-9][0-9]*)$/.test(k) && noIndexKey(v));
    }
    return true;
  });

  it('produces the same string as deterministicStringify for JSON values without integer-like keys', async () => {
    await fc.assert(
      fc.property(jsonWithoutIndexKeys, (value) => canonicalizeV1(value) === deterministicStringify(value)),
      { seed: 913 }
    );
  });

  it('orders integer-like keys by UTF-16 code units where deterministicStringify uses enumeration order', () => {
    const value = { '2': 'b', '10': 'a' };
    expect([canonicalizeV1(value), deterministicStringify(value)]).toEqual([
      '{"10":"a","2":"b"}',
      '{"2":"b","10":"a"}',
    ]);
  });
});

describe('isWellFormedStringV1', () => {
  it('accepts a surrogate pair', () => {
    expect(isWellFormedStringV1('a😀b')).toBe(true);
  });

  it('rejects a high surrogate at the end of the string', () => {
    expect(isWellFormedStringV1('a\ud83d')).toBe(false);
  });

  it('rejects a high surrogate followed by a non-surrogate', () => {
    expect(isWellFormedStringV1('\ud83da')).toBe(false);
  });

  it('accepts the surrogate pairs at both ends of the low surrogate range', () => {
    expect([isWellFormedStringV1('🐀'), isWellFormedStringV1('􏿿')]).toEqual([true, true]);
  });

  it('rejects a high surrogate followed by a code unit just past the low surrogate range', () => {
    expect(isWellFormedStringV1('\ud83d')).toBe(false);
  });

  it('rejects a lone 0xdfff', () => {
    expect(isWellFormedStringV1('a\udfff')).toBe(false);
  });

  it('rejects a lone low surrogate', () => {
    expect(isWellFormedStringV1('a\ude00')).toBe(false);
  });

  it('agrees with String.prototype.isWellFormed on arbitrary UTF-16 strings', async () => {
    const isWellFormed = (String.prototype as { isWellFormed?: () => boolean }).isWellFormed;
    if (isWellFormed === undefined) return;
    await fc.assert(
      fc.property(
        fc.string({ unit: 'binary' }),
        fc.string({ unit: fc.integer({ min: 0xd7fe, max: 0xe001 }).map((c) => String.fromCharCode(c)) }),
        (a, b) => {
          const s = a + b;
          return isWellFormedStringV1(s) === isWellFormed.call(s);
        }
      ),
      { seed: 913 }
    );
  });
});

describe('SpecV1Error', () => {
  it('names the error SpecV1Error', () => {
    expect(new SpecV1Error('cyclic').name).toBe('SpecV1Error');
  });

  it('states the code in the message when there is no path', () => {
    expect(new SpecV1Error('cyclic').message).toBe('typing-proof: cyclic');
  });

  it('states the code and the path in the message', () => {
    expect(new SpecV1Error('field-invalid', 'anchor.nonce').message).toBe(
      'typing-proof: field-invalid at anchor.nonce'
    );
  });
});
