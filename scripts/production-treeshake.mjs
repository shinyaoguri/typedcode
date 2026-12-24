/**
 * 3 つのアプリの本番ビルドで、追跡用の console だけを消すための rolldown の設定 (#1337 / #1338)。
 *
 * console.log / info / debug の呼び出しを副作用の無い関数とみなし、戻り値を使わない呼び出しを消す。console.warn / error は、
 * 授業や試験の端末で起きた障害の手掛かりなので残す (minifier の `dropConsole` は warn / error まで消すので使わない)。
 * `debugger` は、既定の minifier (oxc) が消す。
 *
 * Vite は Worker のバンドルに `build.rolldownOptions` を引き継がないので、`worker.rolldownOptions` にも同じ値を渡す。
 * どちらもビルドでしか読まれず、dev サーバのログには影響しない。
 */
export const PRODUCTION_TREESHAKE = {
  manualPureFunctions: ['console.log', 'console.info', 'console.debug'],
};
