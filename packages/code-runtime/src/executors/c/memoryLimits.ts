/**
 * C / C++ のプログラムが使えるメモリの大きさ。値の正本はこのファイルで、リンカの引数と利用者に見せる文言が読む。
 * 変えたら `docs/c-class-guide.md` の「プログラムの限度」と `docs/c-native-environment.md` も直す。
 */

/**
 * スタックの大きさ (#1462)。macOS と Linux の既定の 8 MiB にそろえる。
 *
 * 指定しないと `wasm-ld` の既定の 64 KiB になり、`double m[100][100]` を関数の中に置いただけの正しいプログラムが落ちる。
 * 広げても、ブラウザの側の呼び出しの深さの上限 (単純な関数で 1 万段ほど。ページからは変えられない) は残る
 */
export const STACK_SIZE_MIB = 8;

/**
 * プログラム全体 (大域の配列・スタック・`malloc` の合計) の上限 (#1479)。超える確保は `NULL` を返す。
 *
 * 上限が無いと、`free` を忘れて確保し続けるプログラムが約 4.3 GB まで取り、ブラウザのタブは約 5.3 GB を使う。
 * 1 GiB なら約 2.1 GB で収まる (どれも本番ビルドの Chromium での実測)
 */
export const MAX_MEMORY_MIB = 1024;

const MIB = 1024 * 1024;

/** 確保に失敗したことを知らせるために、支援コード (`CExecutor.ts` の `STDOUT_SUPPORT_SOURCE`) が包む関数 */
const WRAPPED_ALLOCATORS = ['malloc', 'calloc', 'realloc'];

/** リンカに渡す引数 */
export const MEMORY_LINK_ARG = [
  '-Wl',
  '-z',
  `stack-size=${STACK_SIZE_MIB * MIB}`,
  `--max-memory=${MAX_MEMORY_MIB * MIB}`,
  ...WRAPPED_ALLOCATORS.map((name) => `--wrap=${name}`),
].join(',');

/**
 * 確保に失敗したときに、実行ごとに 1 回だけターミナル (stderr) に出す 1 行 (#1479)。
 *
 * wasm では `NULL` への読み書きが止まらない (`runtimeErrorMessage.ts`) ので、戻り値を確かめていないプログラムは、
 * 上限に達しても黙って走り続ける。理由が分かるように、`NULL` を返す時点で知らせる
 */
export const ALLOCATION_FAILED_NOTICE = `TypedCode: out of memory, so malloc returned NULL. A program can use up to ${MAX_MEMORY_MIB} MiB in total. Check for a missing free() or an endless loop.`;
