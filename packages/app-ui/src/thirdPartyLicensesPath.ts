/**
 * 配信物に出す、外部のソフトウェアのライセンスの一覧 (#1415) の場所。画面のリンクと、ビルド (`vite.ts` の `thirdPartyLicenses`) の
 * 両方が読む。ブラウザのバンドルに入るので、重い依存を足さない。
 */

/** 配信物の直下のファイル名 */
export const THIRD_PARTY_LICENSES_FILE = 'third-party-licenses.txt';

/** 画面から開く URL (3 アプリとも base は `/`) */
export const THIRD_PARTY_LICENSES_URL = `/${THIRD_PARTY_LICENSES_FILE}`;
