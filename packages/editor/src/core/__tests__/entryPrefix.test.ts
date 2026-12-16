import { describe, expect, it } from 'vitest';
import { splitEntryPrefix } from '../entryPrefix.js';

/** SEB 用の入口の接頭辞 (#1049)。分けた後の解決は `mode.test.ts`、URL の組み立てとの往復は `workspace.test.ts` が見る */
describe('splitEntryPrefix', () => {
  it.each([
    ['/seb', '/'],
    ['/seb/', '/'],
    ['/seb/casual', '/casual'],
    ['/seb/w/exam/midterm/B/', '/w/exam/midterm/B/'],
  ])('separates the prefix of %s and leaves the path %s of the ordinary entry', (path, rest) => {
    expect(splitEntryPrefix(path)).toEqual({ entryPrefix: '/seb', rest });
  });

  it('takes the prefix off only once', () => {
    expect(splitEntryPrefix('/seb/seb/casual').rest).toBe('/seb/casual');
  });

  it.each(['', '/', '/casual', '/sebx', '/sebx/casual', '/seb-probe.html', '/SEB/casual', '//seb/casual', '/w/seb'])(
    'leaves %j untouched',
    (path) => {
      expect(splitEntryPrefix(path)).toEqual({ entryPrefix: '', rest: path });
    }
  );
});
