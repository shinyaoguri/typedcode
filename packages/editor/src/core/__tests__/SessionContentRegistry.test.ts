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
});
