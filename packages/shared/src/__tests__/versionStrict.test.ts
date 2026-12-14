/**
 * `parseVersionStrict` のテスト (#223)。
 *
 * proof の自己申告 `version` は、仕様別の入口の識別 (`specs/identify.ts`) がこの関数で数字に組み直してから
 * registry と完全一致で照合する (ADR-0053)。不正形式を NaN で素通しせず `null` にすることを固定する。
 * 版のゲートそのもの (unsupported / malformed) は `specDispatch.test.ts` が固定する (古いゲートは #1034 で撤去)。
 */

import { describe, expect, it } from 'vitest';
import { parseVersionStrict } from '../version.js';

describe('parseVersionStrict', () => {
  it('parses a MAJOR.MINOR.PATCH string into numbers', () => {
    expect(parseVersionStrict('1.2.0')).toEqual({ major: 1, minor: 2, patch: 0 });
  });

  it('rejects strings that are not MAJOR.MINOR.PATCH instead of letting NaN through', () => {
    const bads = [
      'abc',
      '1',
      '1.2',
      '1.2.0-beta',
      '1.2.0.4',
      '',
      ' 1.2.0',
      '1.2.0 ',
      'v1.2.0',
      '1.a.0',
      '01.2.0',
      '-1.0.0',
    ];
    for (const bad of bads) {
      expect(parseVersionStrict(bad), JSON.stringify(bad)).toBeNull();
    }
  });

  it('rejects non-string values', () => {
    for (const bad of [undefined, null, 1, 1.2, {}, ['1', '2', '0']]) {
      expect(parseVersionStrict(bad)).toBeNull();
    }
  });

  it('rejects components too large to compare safely', () => {
    expect(parseVersionStrict('99999999999999999999.0.0')).toBeNull();
  });
});
