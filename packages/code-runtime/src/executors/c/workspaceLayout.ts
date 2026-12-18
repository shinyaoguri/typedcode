/**
 * C / C++ の実行ごとの sandbox の中の配置 (`/workspace/`)。実行系が自分で置く・作るファイルの名前の正本。
 *
 * 利用者の入力ファイル (#992) がこれらの名前と衝突しないかの検査 (`files/executionFiles.ts`) はメイン側の画面からも
 * 使うので、名前は `@wasmer/sdk` を import する `CExecutor.ts` / `CppExecutor.ts` ではなくここに置く (#617。
 * このファイルは SDK を連れてこない)。
 *
 * 診断の読み取り (`clangDiagnostics.ts`) もここの名前を読むので、このファイルは何も import しない
 * (`clangDiagnostics.ts` を読むと循環し、下の `INTERNAL_WORKSPACE_FILES` を作るときに未初期化の定数を読んで落ちる)
 */

/** stdout を非バッファにする支援コード (#709) のファイル名 (拡張子を除く)。利用者のソースの隣に置く */
export const STDOUT_SUPPORT_BASENAME = '__typedcode_stdout';

/** ソースとコンパイル結果を置くゲストのディレクトリ。プログラムの作業ディレクトリでもある */
export const WORKSPACE_DIR = '/workspace';

/**
 * 利用者の C のソース。複数のソースの run (#713) では使わず、入口を自分の名前で置く
 * (`files/programSources.ts`。診断に実際のファイル名が出るようにする)
 */
export const C_SOURCE_FILE = 'main.c';

/** 利用者の C++ のソース */
export const CPP_SOURCE_FILE = 'main.cpp';

/** コンパイル結果 */
export const PROGRAM_WASM_FILE = 'main.wasm';

/**
 * clang のドライバの子プロセス (cc1 と wasm-ld) が中間ファイルを受け渡すフォルダ (#573 / ADR-0067)。
 * ドライバは `/tmp/` を指すが、Wasmer ではプロセスごとの `/tmp` が共有されないので、`/workspace` の下のこの名前へ移す
 * (`clangDriver.ts` の `relocateTempPaths`)。コンパイルのたびに作る
 */
export const CLANG_TEMP_DIR = '.typedcode-clang';

/** 生成物を回収するフォルダ (#992)。ファイルを渡した run だけ、先に空で作る */
export const OUTPUT_DIR = 'output';

/** stdout の支援コード (#709) のファイル名。利用者のソースと同じ拡張子にして、clang に同じ言語として扱わせる */
export function stdoutSupportFileName(sourceFile: string): string {
  const dot = sourceFile.lastIndexOf('.');
  return `${STDOUT_SUPPORT_BASENAME}${dot >= 0 ? sourceFile.slice(dot) : '.c'}`;
}

/**
 * 実行系が `/workspace/` の直下に置く・作るファイルの全部 (C と C++ の和)。利用者の入力ファイルはこの名前を使えない。
 * 言語で分けないのは、同じ入力の一覧を C でも C++ でも使えるようにするため
 */
export const INTERNAL_WORKSPACE_FILES: readonly string[] = [
  C_SOURCE_FILE,
  CPP_SOURCE_FILE,
  stdoutSupportFileName(C_SOURCE_FILE),
  stdoutSupportFileName(CPP_SOURCE_FILE),
  PROGRAM_WASM_FILE,
  CLANG_TEMP_DIR,
];
