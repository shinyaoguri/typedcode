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

/**
 * clang の bundle の取得の失敗の種類 (#1069)。
 * - `http`: 配信元が 2xx 以外を返した (`status` に HTTP の状態コード)
 * - `network`: 応答を受け取れなかった (オフライン・名前解決・接続の失敗など。fetch が reject した)
 * - `interrupted`: 本文を読み取る途中で切れた (途中までのデータは使わない)
 */
export type ClangFetchFailureKind = 'http' | 'network' | 'interrupted';

export const CLANG_FETCH_FAILURE_KINDS: readonly ClangFetchFailureKind[] = ['http', 'network', 'interrupted'];

/** 取得の失敗の中身。画面が「再試行 / 編集に戻る」の案内に使う */
export interface ClangFetchFailure {
  kind: ClangFetchFailureKind;
  /** `http` のときの HTTP の状態コード */
  status?: number;
}

/**
 * clang の bundle を取れなかった (#1069)。初期化の失敗のうち、利用者がその場で再試行できるものだけをこれにする。
 * Worker の起動・Wasmer の起動・bundle の展開とパッケージの作成 (`packages.create`)・SDK の破損 (`WasmerSdkCorruptedError`)・
 * 停止 (`ClangInitializationStoppedError`) はこれにしない (取り直しても直らないか、利用者が自分で止めたもの)
 */
export class ClangFetchError extends Error {
  constructor(
    readonly failure: ClangFetchFailure,
    message: string
  ) {
    super(message);
    this.name = 'ClangFetchError';
  }
}
