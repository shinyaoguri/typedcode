import type { WorkspaceReader } from '../reader.js';

/**
 * テスト用のメモリ上の教材フォルダ。`unreadable` に入れたパスは exists が true で readText / readBytes が reject する。
 * 中身はテキストかバイト列で渡す (テキストは UTF-8 のバイト列として読める)
 */
export function memoryReader(
  files: Record<string, string | Uint8Array>,
  unreadable: readonly string[] = []
): WorkspaceReader {
  const map = new Map(Object.entries(files));
  const read = (path: string): string | Uint8Array => {
    if (unreadable.includes(path)) throw new Error(`cannot read ${path}`);
    const content = map.get(path);
    if (content === undefined) throw new Error(`no such file: ${path}`);
    return content;
  };
  return {
    async readText(path) {
      const content = read(path);
      return typeof content === 'string' ? content : new TextDecoder().decode(content);
    },
    async readBytes(path) {
      const content = read(path);
      return typeof content === 'string' ? new TextEncoder().encode(content) : content;
    },
    async exists(path) {
      return map.has(path) || unreadable.includes(path);
    },
  };
}
