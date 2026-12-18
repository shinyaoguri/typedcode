/**
 * clang の配信物 (bundle) の形式 (#573 / ADR-0066)。npm の `@yowasp/clang` の `gen/llvm.core.wasm` と
 * `gen/llvm-resources.tar` の中身を、1 つの ustar にまとめたもの。
 *
 * - 先頭のエントリは `llvm.wasm` (clang・wasm-ld などを 1 つにまとめた WASI preview1 のモジュール)
 * - 続くエントリは sysroot のファイルで、名前は `usr/<llvm-resources.tar の中の名前>`。実行器は `/usr/…` に置く
 * - ディレクトリのエントリは入れない (ファイルの名前からパッケージ側が作る)
 *
 * 書き出し (`buildClangBundle`) は `scripts/clang-asset.mjs` が、読み取り (`parseClangBundle`) は実行器が使う。
 *
 * このファイルは import を持たない: `scripts/clang-asset.mjs` が Node の型の除去でそのまま読み (相対の `./x.js` を
 * `./x.ts` に解決しない)、実行器の側では `@wasmer/sdk` を連れてこない (#617)。
 */

/** bundle の先頭のエントリの名前 (LLVM のモジュール) */
export const CLANG_BUNDLE_LLVM_ENTRY = 'llvm.wasm';

/** sysroot のファイルの名前の接頭辞。実行器はこれを `/usr/` に読み替える */
export const CLANG_BUNDLE_SYSROOT_PREFIX = 'usr/';

/** tar のファイルのエントリ */
export interface TarEntry {
  name: string;
  data: Uint8Array;
}

const BLOCK = 512;
const NAME_FIELD = 100;
const PREFIX_FIELD = 155;
/** size の欄は 11 桁の 8 進数 */
const MAX_ENTRY_SIZE = 8 ** 11 - 1;
const WASM_MAGIC = [0x00, 0x61, 0x73, 0x6d];

/** ヘッダの欄の位置と長さ (POSIX ustar) */
const FIELD = {
  name: [0, 100],
  mode: [100, 8],
  uid: [108, 8],
  gid: [116, 8],
  size: [124, 12],
  mtime: [136, 12],
  checksum: [148, 8],
  typeflag: [156, 1],
  magic: [257, 6],
  version: [263, 2],
  prefix: [345, 155],
} as const satisfies Record<string, readonly [number, number]>;

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });

function field(header: Uint8Array, [offset, length]: readonly [number, number]): Uint8Array {
  return header.subarray(offset, offset + length);
}

/** NUL までの文字列 */
function readString(bytes: Uint8Array): string {
  const end = bytes.indexOf(0);
  return decoder.decode(end >= 0 ? bytes.subarray(0, end) : bytes);
}

/** NUL・空白で終わる 8 進数 */
function readOctal(bytes: Uint8Array, what: string, offset: number): number {
  const text = String.fromCharCode(...bytes)
    .replace(/[\0 ]+$/, '')
    .replace(/^ +/, '');
  if (!/^[0-7]+$/.test(text)) throw new Error(`tar のヘッダの ${what} が 8 進数ではない (オフセット ${offset})`);
  return Number.parseInt(text, 8);
}

/** チェックサムの欄を空白とみなした、ヘッダのバイトの和 */
function headerChecksum(header: Uint8Array): number {
  const [start, length] = FIELD.checksum;
  let sum = 0;
  for (let i = 0; i < BLOCK; i++) sum += i >= start && i < start + length ? 0x20 : (header[i] as number);
  return sum;
}

function isZeroBlock(block: Uint8Array): boolean {
  return block.every((byte) => byte === 0);
}

/**
 * ustar を読み、ファイルのエントリを並び順のまま返す。ディレクトリ (typeflag `5`) は読み飛ばす。
 * `data` は `bytes` の subarray で、コピーしない。ゼロのブロックで終わる。
 * チェックサムの不一致・ファイルとディレクトリ以外の typeflag・途中で切れた tar は Error で落とす。
 */
export function readTar(bytes: Uint8Array): TarEntry[] {
  const entries: TarEntry[] = [];
  let offset = 0;
  for (;;) {
    if (offset + BLOCK > bytes.length)
      throw new Error(`tar が終端のゼロのブロックの前で切れている (オフセット ${offset})`);
    const header = bytes.subarray(offset, offset + BLOCK);
    if (isZeroBlock(header)) return entries;

    const checksum = readOctal(field(header, FIELD.checksum), 'チェックサム', offset);
    if (checksum !== headerChecksum(header))
      throw new Error(`tar のヘッダのチェックサムが合わない (オフセット ${offset})`);

    const name = readString(field(header, FIELD.name));
    const isUstar = readString(field(header, FIELD.magic)) === 'ustar';
    const prefix = isUstar ? readString(field(header, FIELD.prefix)) : '';
    const fullName = prefix ? `${prefix}/${name}` : name;
    const typeflag = header[FIELD.typeflag[0]] as number;
    const size = readOctal(field(header, FIELD.size), 'size', offset);
    const dataStart = offset + BLOCK;
    if (dataStart + size > bytes.length) throw new Error(`tar のエントリ ${fullName} の中身が途中で切れている`);

    if (typeflag === 0x30 /* '0' */ || typeflag === 0) {
      entries.push({ name: fullName, data: bytes.subarray(dataStart, dataStart + size) });
    } else if (typeflag !== 0x35 /* '5' */) {
      throw new Error(
        `tar のエントリ ${fullName} の種類 (typeflag ${JSON.stringify(String.fromCharCode(typeflag))}) は扱えない。` +
          'ファイル (0) とディレクトリ (5) だけを受け付ける'
      );
    }
    offset = dataStart + Math.ceil(size / BLOCK) * BLOCK;
  }
}

/** 名前を name と prefix の欄に分ける。100 バイトを超えるときは、最初に収まる `/` で切る */
function splitName(name: string): { name: Uint8Array; prefix: Uint8Array } {
  const bytes = encoder.encode(name);
  if (bytes.length === 0) throw new Error('tar のエントリの名前が空');
  if (bytes.includes(0)) throw new Error(`tar のエントリの名前に NUL がある: ${JSON.stringify(name)}`);
  if (bytes.length <= NAME_FIELD) return { name: bytes, prefix: new Uint8Array(0) };
  for (let i = bytes.indexOf(0x2f); i >= 0; i = bytes.indexOf(0x2f, i + 1)) {
    if (i > PREFIX_FIELD) break;
    const rest = bytes.length - i - 1;
    if (i > 0 && rest > 0 && rest <= NAME_FIELD) return { name: bytes.subarray(i + 1), prefix: bytes.subarray(0, i) };
  }
  throw new Error(`tar のエントリの名前が ustar の name (100 バイト) と prefix (155 バイト) に収まらない: ${name}`);
}

function writeOctal(header: Uint8Array, [offset, length]: readonly [number, number], value: number): void {
  // 末尾の 1 バイトは NUL。桁は欄いっぱいに 0 で埋める
  header.set(encoder.encode(value.toString(8).padStart(length - 1, '0')), offset);
}

function writeHeader(header: Uint8Array, entry: TarEntry): void {
  const { name, prefix } = splitName(entry.name);
  if (entry.data.length > MAX_ENTRY_SIZE) throw new Error(`tar のエントリ ${entry.name} が大きすぎる`);
  header.set(name, FIELD.name[0]);
  writeOctal(header, FIELD.mode, 0o644);
  writeOctal(header, FIELD.uid, 0);
  writeOctal(header, FIELD.gid, 0);
  writeOctal(header, FIELD.size, entry.data.length);
  writeOctal(header, FIELD.mtime, 0);
  header[FIELD.typeflag[0]] = 0x30;
  header.set(encoder.encode('ustar\0'), FIELD.magic[0]);
  header.set(encoder.encode('00'), FIELD.version[0]);
  header.set(prefix, FIELD.prefix[0]);
  // チェックサムは 6 桁の 8 進数 + NUL + 空白 (欄を空白とみなした和)
  header.set(encoder.encode(`${headerChecksum(header).toString(8).padStart(6, '0')}\0 `), FIELD.checksum[0]);
}

/**
 * ファイルのエントリを ustar に書く。同じ入力からは常に同じバイト列になる (配信物の URL が中身のハッシュで決まるため):
 * mode 0644・uid / gid 0・mtime 0・uname / gname は空。終端は 2 ブロックのゼロ
 */
export function writeTar(entries: readonly TarEntry[]): Uint8Array {
  const total = entries.reduce((sum, entry) => sum + BLOCK + Math.ceil(entry.data.length / BLOCK) * BLOCK, 2 * BLOCK);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const entry of entries) {
    writeHeader(out.subarray(offset, offset + BLOCK), entry);
    out.set(entry.data, offset + BLOCK);
    offset += BLOCK + Math.ceil(entry.data.length / BLOCK) * BLOCK;
  }
  return out;
}

/**
 * npm の `@yowasp/clang` の `llvm.core.wasm` と `llvm-resources.tar` から bundle を作る。先頭を `llvm.wasm`、続けて
 * resources のファイルを `usr/<元の名前>` で、resources の順のまま並べる
 */
export function buildClangBundle(llvmWasm: Uint8Array, resourcesTar: Uint8Array): Uint8Array {
  return writeTar([
    { name: CLANG_BUNDLE_LLVM_ENTRY, data: llvmWasm },
    ...readTar(resourcesTar).map((entry) => ({
      name: `${CLANG_BUNDLE_SYSROOT_PREFIX}${entry.name}`,
      data: entry.data,
    })),
  ]);
}

/** 実行器がパッケージにする形: LLVM のモジュールと、`/usr/…` を鍵にした sysroot のファイル */
export interface ClangBundle {
  llvm: Uint8Array;
  files: Record<string, Uint8Array>;
}

/**
 * bundle を読む。先頭が `llvm.wasm` で wasm の magic で始まること、残りが `usr/` の下のファイルであることを確かめ、
 * 形が違えば何が違うかを書いた Error で落とす。中身はコピーしない (`bytes` の subarray)
 */
export function parseClangBundle(bytes: Uint8Array): ClangBundle {
  const [first, ...rest] = readTar(bytes);
  if (first?.name !== CLANG_BUNDLE_LLVM_ENTRY) {
    throw new Error(
      `clang の bundle の先頭が ${CLANG_BUNDLE_LLVM_ENTRY} ではない (${first ? JSON.stringify(first.name) : '空の tar'})`
    );
  }
  if (!WASM_MAGIC.every((byte, i) => first.data[i] === byte)) {
    throw new Error(
      `clang の bundle の ${CLANG_BUNDLE_LLVM_ENTRY} が wasm のモジュールではない (magic が \\0asm ではない)`
    );
  }
  const files: Record<string, Uint8Array> = {};
  for (const entry of rest) {
    if (!entry.name.startsWith(CLANG_BUNDLE_SYSROOT_PREFIX)) {
      throw new Error(`clang の bundle に ${CLANG_BUNDLE_SYSROOT_PREFIX} の外のファイルがある: ${entry.name}`);
    }
    files[`/${entry.name}`] = entry.data;
  }
  return { llvm: first.data, files };
}
