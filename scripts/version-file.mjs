/**
 * 配信中の版を外から読めるようにする `version.json` を、ビルドで dist の直下に出す Vite のプラグイン (#1506)。
 *
 * editor・verify・author の vite.config.ts が使う。値は About と同じ `buildInfo` から作るので、画面の版と食い違わない。
 * 読むのは staging の検証アプリの状況ページ (`packages/verify/src/status/`) で、別の origin から読む。配信ヘッダの規則は
 * `scripts/pages-headers.mjs` の `versionFileHeaderRule`。
 *
 * 中身: `{ app, version, gitCommit, gitCommitDate, buildDate }`。editor だけは `apiOrigin` (そのビルドが使う API の origin。
 * 無ければ null) も持つ。API の origin は配信中のバンドルと CSP に既に入っている公開値で、Worker の `/health` を探すのに使う。
 */

/** dist の直下に出すファイルの名前 */
export const VERSION_FILE_NAME = 'version.json';

/**
 * @typedef {{ appVersion: string, gitCommit: string, gitCommitDate: string, buildDate: string }} BuildInfo
 */

/**
 * `version.json` の本文を作る (純関数)
 *
 * @param {{ app: 'editor' | 'verify' | 'author', buildInfo: BuildInfo, apiOrigin?: string | null }} input
 *   `apiOrigin` は、渡したとき (null を含む) だけ項目を出す
 * @returns {string}
 */
export function renderVersionFile({ app, buildInfo, apiOrigin }) {
  const content = {
    app,
    version: buildInfo.appVersion,
    gitCommit: buildInfo.gitCommit,
    gitCommitDate: buildInfo.gitCommitDate,
    buildDate: buildInfo.buildDate,
    ...(apiOrigin === undefined ? {} : { apiOrigin }),
  };
  return `${JSON.stringify(content, null, 2)}\n`;
}

/**
 * @param {{ app: 'editor' | 'verify' | 'author', buildInfo: BuildInfo, apiOrigin?: (mode: string) => string | null }} options
 *   `apiOrigin` は Vite の mode を受けて API の origin を返す (`.env` の値は mode で変わる)。editor だけが渡す
 * @returns {import('vite').Plugin}
 */
export function versionFile({ app, buildInfo, apiOrigin }) {
  let mode = 'production';
  return {
    name: 'version-file',
    configResolved(config) {
      mode = config.mode;
    },
    generateBundle() {
      const source = renderVersionFile({ app, buildInfo, apiOrigin: apiOrigin?.(mode) });
      this.emitFile({ type: 'asset', fileName: VERSION_FILE_NAME, source });
    },
  };
}
