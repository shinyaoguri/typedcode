/**
 * 申告サイズを偽った ZIP を作るテスト用の部品。何も import しないので、verify の happy-dom 環境のテストも使う (#1265)。
 */

/**
 * `name` のエントリの申告サイズ (ローカルヘッダと中央ディレクトリの `uncompressedSize`) を `declared` に書き換える。
 * 申告値の検査を通り、展開して初めて大きさの分かる ZIP になる (#234)。
 */
export function forgeDeclaredSize(zip: Uint8Array, name: string, declared: number): Uint8Array {
  const bytes = zip.slice();
  const view = new DataView(bytes.buffer);
  // コメントの無い ZIP なので、終端レコードは末尾の 22 バイト
  const end = bytes.length - 22;
  if (view.getUint32(end, true) !== 0x06054b50) throw new Error('end of central directory not found');
  let record = view.getUint32(end + 16, true);
  while (view.getUint32(record, true) === 0x02014b50) {
    const nameLength = view.getUint16(record + 28, true);
    if (new TextDecoder().decode(bytes.subarray(record + 46, record + 46 + nameLength)) === name) {
      view.setUint32(record + 24, declared, true);
      view.setUint32(view.getUint32(record + 42, true) + 22, declared, true);
      return bytes;
    }
    record += 46 + nameLength + view.getUint16(record + 30, true) + view.getUint16(record + 32, true);
  }
  throw new Error(`entry not found: ${name}`);
}
