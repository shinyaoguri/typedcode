/**
 * C のコンパイルフラグ (#710 / #1632)。授業に合わせて固定した値の正本で、学生は変えられない (設定の UI も配布物の欄も
 * 持たない)。実行ボタンの打つ `gcc` の行 (`shell/runLine.ts`) と、コマンド行を使わない実行 (`CExecutor.run`。試験と
 * `/author`) が、どちらもここから読む。`CExecutor` は最初の実行まで読み込まないので (#617)、値だけをここに置く。
 *
 * - `-Wall`: 主な警告を出す (未使用の変数・printf の書式の不一致など)。警告はエラーにしない
 * - 書かないものは clang の既定のまま: 規格は GNU 拡張のある C17 (`M_PI` なども宣言される)、最適化は `-O0`、
 *   宣言の無い関数の呼び出しはエラー。clang を上げるときは、既定が変わっていないかを見る
 *   (`packages/e2e/tests/code-execution-c-flags.spec.ts` が確かめる)
 *
 * C だけに付ける: `CppExecutor` は自分の `compileArgs` を渡し、これを使わない。
 * 値を変えたら `packages/editor/README.md` の「ブラウザ内コード実行」の記述も直す
 */
export const C_COMPILE_FLAGS: readonly string[] = ['-Wall'];
