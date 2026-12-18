/**
 * C / C++ の実行器のテストが共有する材料: 実物の clang 22 (`@yowasp/clang`) の `-###` の出力と、形の正しい小さな bundle。
 *
 * `fixtures/*-driver-output.txt` は、実行器と同じ引数で採った `clang -###` の出力そのまま (#573 / ADR-0066)。
 * - `c-driver-output.txt` / `cpp-driver-output.txt`: C (`clang`) と C++ (`clang++`) で成功したもの
 * - `c-driver-output-bad-flag.txt`: 不明な引数で失敗したもの (ジョブの行が無く、`clang: error:` だけ)
 * - `c-driver-output-missing-input.txt`: 入力が無くて失敗したもの (診断とリンクのジョブが混ざる。終了コードは 1)
 * clang の版を上げたら、新しい出力で取り直す
 */

import { readFileSync } from 'node:fs';
import { writeTar } from '../clangBundle.js';

function fixture(name: string): string {
  return readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
}

export const C_DRIVER_OUTPUT = fixture('c-driver-output.txt');
export const CPP_DRIVER_OUTPUT = fixture('cpp-driver-output.txt');
export const BAD_FLAG_DRIVER_OUTPUT = fixture('c-driver-output-bad-flag.txt');
export const MISSING_INPUT_DRIVER_OUTPUT = fixture('c-driver-output-missing-input.txt');

/** 形の正しい bundle: wasm の magic で始まる `llvm.wasm` と、sysroot のファイル 2 つ (`Response` の本文にそのまま渡せる) */
export function fakeClangBundle(): Uint8Array<ArrayBuffer> {
  const text = (value: string) => new TextEncoder().encode(value);
  return writeTar([
    { name: 'llvm.wasm', data: new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]) },
    { name: 'usr/include/stdio.h', data: text('/* stdio */\n') },
    { name: 'usr/lib/wasm32-wasip1/libc.a', data: text('!<arch>\n') },
  ]).slice();
}
