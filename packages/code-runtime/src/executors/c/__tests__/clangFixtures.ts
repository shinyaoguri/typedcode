/**
 * C / C++ の実行器のテストが共有する材料: 実物の clang 22 (`@yowasp/clang`) の `-###` の出力と、形の正しい小さな bundle。
 *
 * `fixtures/*-driver-output.txt` は、実行器と同じ引数で採った `clang -###` の出力そのまま (#573 / ADR-0067)。
 * - `c-driver-output.txt` / `cpp-driver-output.txt`: C (`clang`) と C++ (`clang++`) で成功したもの
 * - `c-driver-output-bad-flag.txt`: 不明な引数で失敗したもの (ジョブの行が無く、`clang: error:` だけ)
 * - `c-driver-output-missing-input.txt`: 入力が無くて失敗したもの (診断とリンクのジョブが混ざる。終了コードは 1)
 * - `c-driver-output-several-sources.txt`: 複数のソース (#713) の `main.c add.c sub.c` を渡したときの形。これだけは
 *   実物の出力ではなく、`c-driver-output.txt` の `main.c` の cc1 の行を `add.c` / `sub.c` へ写して手で作った
 *   (cc1 の行が入力の順に 1 つずつ並び、wasm-ld がその順にオブジェクトを受け取る。実物の clang 22 での確かめは
 *   e2e の `program-sources.spec.ts` を nightly で回す)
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
export const SEVERAL_SOURCES_DRIVER_OUTPUT = fixture('c-driver-output-several-sources.txt');

/** 形の正しい bundle: wasm の magic で始まる `llvm.wasm` と、sysroot のファイル 2 つ (`Response` の本文にそのまま渡せる) */
export function fakeClangBundle(): Uint8Array<ArrayBuffer> {
  const text = (value: string) => new TextEncoder().encode(value);
  return writeTar([
    { name: 'llvm.wasm', data: new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]) },
    { name: 'usr/include/stdio.h', data: text('/* stdio */\n') },
    { name: 'usr/lib/wasm32-wasip1/libc.a', data: text('!<arch>\n') },
  ]).slice();
}
