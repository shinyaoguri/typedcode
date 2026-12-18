/**
 * clang の配信物 (bundle) の形式 (#573 / ADR-0067)。ustar の読み書きの往復と決定性、長い名前の prefix への分割、
 * 壊れた tar と形の違う bundle を断ること、`@yowasp/clang` の 2 つのファイルからの組み立てと読み取りの往復を見る。
 */

import { describe, expect, it } from 'vitest';
import {
  buildClangBundle,
  CLANG_BUNDLE_LLVM_ENTRY,
  parseClangBundle,
  readTar,
  type TarEntry,
  writeTar,
} from '../clangBundle.js';

const bytes = (text: string) => new TextEncoder().encode(text);
const wasm = (body: string) => new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00, ...bytes(body)]);

const SAMPLE: TarEntry[] = [
  { name: 'a.txt', data: bytes('hello') },
  { name: 'empty', data: new Uint8Array(0) },
  { name: 'dir/exactly-one-block.bin', data: new Uint8Array(512).fill(7) },
  { name: 'dir/sub/over-a-block.bin', data: new Uint8Array(513).fill(9) },
];

const plain = (entries: TarEntry[]) => entries.map(({ name, data }) => ({ name, data: Array.from(data) }));

/** ヘッダの欄を書き換え、チェックサムを合わせ直す (typeflag を変えた tar を作る) */
function withTypeflag(tar: Uint8Array, typeflag: string): Uint8Array {
  const copy = tar.slice();
  copy[156] = typeflag.charCodeAt(0);
  copy.fill(0x20, 148, 156);
  const sum = copy.subarray(0, 512).reduce((total, byte) => total + byte, 0);
  copy.set(bytes(`${sum.toString(8).padStart(6, '0')}\0 `), 148);
  return copy;
}

describe('writeTar / readTar', () => {
  it('reads back the same file names, contents and order that were written', () => {
    expect(plain(readTar(writeTar(SAMPLE)))).toEqual(plain(SAMPLE));
  });

  it('writes byte-identical output for the same input, padded to 512-byte blocks and ended by two zero blocks', () => {
    const first = writeTar(SAMPLE);
    expect(writeTar(SAMPLE)).toEqual(first);
    // ヘッダ 4 つ + 中身 (1, 0, 1, 2 ブロック) + 終端 2 ブロック
    expect(first.length).toBe(512 * (4 + 4 + 2));
    expect(first.subarray(first.length - 1024).every((byte) => byte === 0)).toBe(true);
  });

  it('splits names longer than 100 bytes into the ustar prefix and name fields', () => {
    // 最初の `/` で切ると name が 100 バイトを超えるので、収まる最初の `/` (2 つ目) で切る
    const prefix = `${'q'.repeat(30)}/${'p'.repeat(89)}`;
    const long = `${prefix}/${'n'.repeat(90)}`;
    const tar = writeTar([{ name: long, data: bytes('x') }]);
    expect(new TextDecoder().decode(tar.subarray(0, 90))).toBe('n'.repeat(90));
    expect(new TextDecoder().decode(tar.subarray(345, 465))).toBe(prefix);
    expect(readTar(tar).map((entry) => entry.name)).toEqual([long]);
  });

  it('rejects names that fit in neither the name nor the prefix field', () => {
    expect(() => writeTar([{ name: 'n'.repeat(101), data: bytes('x') }])).toThrow(/収まらない/);
    expect(() => writeTar([{ name: `${'p'.repeat(156)}/n`, data: bytes('x') }])).toThrow(/収まらない/);
  });

  it('rejects a header whose checksum does not match its bytes', () => {
    const tar = writeTar(SAMPLE);
    tar[0] = 'b'.charCodeAt(0);
    expect(() => readTar(tar)).toThrow(/チェックサム/);
  });

  it('skips directory entries and rejects entry types other than files and directories', () => {
    const tar = writeTar([{ name: 'dir', data: new Uint8Array(0) }, ...SAMPLE]);
    expect(plain(readTar(withTypeflag(tar, '5')))).toEqual(plain(SAMPLE));
    expect(plain(readTar(withTypeflag(tar, '\0')))).toEqual(
      plain([{ name: 'dir', data: new Uint8Array(0) }, ...SAMPLE])
    );
    expect(() => readTar(withTypeflag(tar, '2'))).toThrow(/typeflag "2"/);
  });

  it('rejects a tar that ends before its terminating zero block', () => {
    const tar = writeTar(SAMPLE);
    expect(() => readTar(tar.subarray(0, tar.length - 1024))).toThrow(/切れている/);
  });
});

describe('buildClangBundle / parseClangBundle', () => {
  const resources = writeTar([
    { name: 'include/c++/v1/__config', data: bytes('#define _LIBCPP_VERSION 220106') },
    { name: 'lib/wasm32-wasip1/libc++.a', data: bytes('!<arch>\n') },
  ]);

  it('puts llvm.wasm first and the resources under usr/, and parses them back as /usr/ files', () => {
    const llvm = wasm('llvm');
    const bundle = buildClangBundle(llvm, withTypeflag(writeTar([{ name: 'include', data: new Uint8Array(0) }]), '5'));
    expect(readTar(bundle).map((entry) => entry.name)).toEqual([CLANG_BUNDLE_LLVM_ENTRY]);

    const full = buildClangBundle(llvm, resources);
    expect(readTar(full).map((entry) => entry.name)).toEqual([
      'llvm.wasm',
      'usr/include/c++/v1/__config',
      'usr/lib/wasm32-wasip1/libc++.a',
    ]);
    const parsed = parseClangBundle(full);
    expect(Array.from(parsed.llvm)).toEqual(Array.from(llvm));
    expect(Object.fromEntries(Object.entries(parsed.files).map(([name, data]) => [name, Array.from(data)]))).toEqual({
      '/usr/include/c++/v1/__config': Array.from(bytes('#define _LIBCPP_VERSION 220106')),
      '/usr/lib/wasm32-wasip1/libc++.a': Array.from(bytes('!<arch>\n')),
    });
  });

  it('rejects a bundle whose first entry is not llvm.wasm', () => {
    expect(() => parseClangBundle(writeTar([{ name: 'usr/a', data: wasm('') }]))).toThrow(/先頭が llvm\.wasm ではない/);
    expect(() => parseClangBundle(writeTar([]))).toThrow(/空の tar/);
  });

  it('rejects a bundle whose llvm.wasm does not start with the wasm magic', () => {
    expect(() => parseClangBundle(writeTar([{ name: 'llvm.wasm', data: bytes('\0webc003') }]))).toThrow(/magic/);
  });

  it('rejects a bundle with a file outside usr/', () => {
    const bundle = writeTar([
      { name: 'llvm.wasm', data: wasm('') },
      { name: 'etc/passwd', data: bytes('x') },
    ]);
    expect(() => parseClangBundle(bundle)).toThrow(/usr\/ の外のファイルがある: etc\/passwd/);
  });
});
