/**
 * プログラムの引数 (#712) の上限と検査 (純粋関数)。
 *
 * 引数は文字列の配列で、シェルの解釈はしない (空白・引用符・日本語を含む文字列も 1 つの引数、空文字列も 1 つの引数)。
 * `argv[1]` 以降にそのまま渡り、`argv[0]` は実行系の `main` のまま。実行の入力 (stdin と同じ扱い) で、
 * ソースへの打鍵ではないので proof には記録しない。渡せるのは C / C++ だけ (`supportsProgramArgs`)。
 *
 * 上限を超えた引数は保存しない (ダイアログが理由を出す)。保存済みの値が上限を超えている・壊れているときは
 * 「引数なし」として扱う (`RunArgsStore.get`)。
 */

/** 引数の数の上限 */
export const MAX_RUN_ARGS = 32;

/** 1 つの引数の長さの上限 (JavaScript の文字列の長さ = UTF-16 のコード単位) */
export const MAX_RUN_ARG_LENGTH = 1024;

/** 検査で引っかかった理由。`tooMany` = 数の超過、`tooLong` = 長さの超過、`nul` = NUL 文字 (C の argv に入らない) */
export type RunArgsErrorReason = 'tooMany' | 'tooLong' | 'nul';

export type RunArgsValidation =
  | { ok: true }
  /** `index` は 0 始まりの引数の位置 (`tooMany` では上限を超えた最初の位置 = `MAX_RUN_ARGS`) */
  | { ok: false; reason: RunArgsErrorReason; index: number };

/** 引数の並びが上限の内側か。最初に見つけた違反を返す */
export function validateRunArgs(args: readonly string[]): RunArgsValidation {
  if (args.length > MAX_RUN_ARGS) return { ok: false, reason: 'tooMany', index: MAX_RUN_ARGS };
  for (let index = 0; index < args.length; index++) {
    const arg = args[index]!;
    if (arg.length > MAX_RUN_ARG_LENGTH) return { ok: false, reason: 'tooLong', index };
    if (arg.includes('\0')) return { ok: false, reason: 'nul', index };
  }
  return { ok: true };
}

/** 保存から読んだ値を引数の並びとして受け取れるか (文字列の配列で、上限の内側) */
export function isValidRunArgs(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((arg) => typeof arg === 'string') && validateRunArgs(value).ok;
}
