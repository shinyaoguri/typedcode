/**
 * C / C++ の実行系のエラー型。
 *
 * `CExecutor.ts` は `@wasmer/sdk` を静的に import するので、エラーの判定 (`instanceof`) のためだけに
 * それを import すると、C / C++ を使わない起動でも Wasmer の SDK が読まれる (#617)。判定する側
 * (`CodeExecutionController`) はこのファイルから import する
 */

/**
 * Error class for unrecoverable Wasmer SDK corruption
 * When this error is thrown, user must reload the page
 */
export class WasmerSdkCorruptedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'WasmerSdkCorruptedError';
  }
}

/**
 * 初期化 (Worker の起動・Wasmer の初期化・clang の取得) を停止で打ち切った (#711)。
 * 停止は C / C++ の実行系の Worker を terminate するので、待っていた initialize はこれで reject する。
 * 次の initialize は新しい Worker で初めからやり直す
 */
export class ClangInitializationStoppedError extends Error {
  constructor() {
    super('The C/C++ runtime initialization was stopped.');
    this.name = 'ClangInitializationStoppedError';
  }
}
