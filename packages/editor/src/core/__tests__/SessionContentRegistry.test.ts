import { describe, expect, it } from 'vitest';
import { SessionContentRegistry } from '../SessionContentRegistry.js';

describe('SessionContentRegistry', () => {
  // 本文が LF でも、Windows のクリップボードからは CRLF で読める (#1210)
  it.each([
    ['copied', '\n', '\r\n'],
    ['copied', '\r\n', '\n'],
    ['still in a tab', '\n', '\r\n'],
    ['still in a tab', '\r\n', '\n'],
  ])('finds text %s whose line breaks changed on the clipboard (%j to %j)', (where, written, pasted) => {
    const registry = new SessionContentRegistry();
    const text = `int a;${written}int b;`;
    if (where === 'copied') registry.registerCopiedContent(text);
    else registry.setGetAllContentsCallback(() => ['', `${text}${written}`]);

    expect(registry.isInternalContent(`int a;${pasted}int b;`)).toBe(true);
    expect(registry.isInternalContent('int a; int b;')).toBe(false);
  });

  // #1322: 切り取ってから読み込み直した自分のコードは、本文にもメモリにも無く、証明の記録にだけある
  it('remembers the text copied or cut in a restored recording, and nothing else of it', () => {
    const registry = new SessionContentRegistry();
    registry.restoreCopiedContent([
      { type: 'contentChange', data: 'TYPED_THEN_DELETED' },
      { type: 'externalInput', data: 'PASTED_FROM_OUTSIDE' },
      { type: 'copyOperation', data: 'int mine;\r\nint yours;' },
      { type: 'copyOperation', data: null },
    ]);

    expect(registry.isInternalContent('int mine;\nint yours;')).toBe(true);
    expect(registry.isInternalContent('TYPED_THEN_DELETED')).toBe(false);
    expect(registry.isInternalContent('PASTED_FROM_OUTSIDE')).toBe(false);
  });
});
