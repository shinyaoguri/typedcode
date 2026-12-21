/**
 * 配信のチャンネルの判定 `isBetaVersion` (#1103) のテスト。
 *
 * beta の画面の印を出すかは、ビルドに渡した版の文字列だけで決まる。正式版と、タグでないビルド (版の指定なし) を
 * beta と取り違えると、安定版の画面に「試用版」と出る。
 */

import { describe, expect, it } from 'vitest';
import { isBetaVersion } from '../index.js';

describe('isBetaVersion', () => {
  it.each(['v2027.2.0-beta.13', '2027.2.0-beta.13', 'v2027.2.1-beta.1', '2028.12.3-beta.140'])(
    'treats %s as a beta build, with or without the leading v',
    (version) => {
      expect(isBetaVersion(version)).toBe(true);
    }
  );

  it.each(['v2027.2.0', '2027.2.0', 'v2027.2.1', '1.5.1'])(
    'does not treat the release %s as a beta build',
    (version) => {
      expect(isBetaVersion(version)).toBe(false);
    }
  );

  it.each(['dev+abc1234', 'dev', ''])('does not treat a build without a version (%j) as a beta build', (version) => {
    expect(isBetaVersion(version)).toBe(false);
  });

  it.each(['2027.2.0-beta', '2027.2.0-rc.1', '1.5.1-beta.1', '2027.2.0-beta.1+abc1234', 'x2027.2.0-beta.1'])(
    'does not treat %s as a beta build because it is not in the YYYY.M.P-beta.N form',
    (version) => {
      expect(isBetaVersion(version)).toBe(false);
    }
  );
});
