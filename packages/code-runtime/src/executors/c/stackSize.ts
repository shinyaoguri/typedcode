/**
 * C / C++ のプログラムのスタックの大きさ (#1462)。macOS と Linux の既定の 8 MiB にそろえる。
 *
 * 指定しないと `wasm-ld` の既定の 64 KiB になり、`double m[100][100]` を関数の中に置いただけの正しいプログラムが落ちる。
 * 広げても、ブラウザの側の呼び出しの深さの上限 (単純な関数で 1 万段ほど。ページからは変えられない) は残る
 */
export const STACK_SIZE_MIB = 8;

/** リンカに渡す引数 */
export const STACK_LINK_ARG = `-Wl,-z,stack-size=${STACK_SIZE_MIB * 1024 * 1024}`;
