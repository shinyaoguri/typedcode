import { defineConfig, type Plugin } from 'vite';
import { execSync } from 'node:child_process';
import { resolve } from 'node:path';
import { applyAppOrigin, stableAppUrl } from '../../scripts/app-origins.mjs';
import { resolveAppVersion } from '../../scripts/app-version.mjs';
import { effectiveHeaders, renderHeadersFile } from '../../scripts/pages-headers.mjs';
import { resolveTrustBetaKeys, resolveTrustStagingKeys } from '../../scripts/checkpoint-key-trust.mjs';
import { PRODUCTION_TREESHAKE } from '../../scripts/production-treeshake.mjs';
import { resolveStatusPage } from '../../scripts/status-page.mjs';
import { versionFile } from '../../scripts/version-file.mjs';
import { WORKTREE_ID_HEADER, worktreeIdOf } from '../../scripts/worktree-id.mjs';
// 外部のソフトウェアのライセンスの一覧を出す補助 (app-ui)。パッケージ名ではなく相対パスで読む (理由はそのファイルの doc)
import { thirdPartyLicenses } from '../app-ui/vite.ts';
import { deliveryHeaderRules } from './src/config/deliveryHeaders.js';

const isDev = process.env.NODE_ENV !== 'production';

// editor の origin (#857)。verify は editor と別の Pages プロジェクト・別の origin で配るので、「エディタを開く」のリンク
// (index.html の `%VITE_EDITOR_URL%`) をビルドごとに決める。`VITE_EDITOR_URL` があればそれ、無ければ dev は手元の editor の
// dev サーバ (EDITOR_PORT)、build と preview は production の正規の origin (scripts/app-origins.mjs)。process.env に入れるので、
// Vite が後で集める env (HTML の置換と import.meta.env) にも同じ値が入る
const editorOrigin = applyAppOrigin('editor', { env: process.env, dev: isDev });
// author の origin。検証画面は使わず、下の状況ページだけが読む (#1506)
const authorOrigin = applyAppOrigin('author', { env: process.env, dev: isDev });

// 開発者向けの状況ページ (`/status/`。#1506) をビルドに含めるか。publish-app.yml の開発版 (dev) のビルドだけが true を渡す
const includeStatusPage = resolveStatusPage(process.env.TYPEDCODE_STATUS_PAGE);

// ビルド情報を取得。版はビルドに渡したタグ名 (TYPEDCODE_VERSION) から決め、リポジトリのファイルからは読まない。
// 渡されなければ dev+<コミット>、形に合わない値ならビルドを止める (#842 / ADR-0055)
function getBuildInfo() {
  let gitCommit = 'unknown';
  let gitCommitDate = '';
  try {
    gitCommit = execSync('git rev-parse --short HEAD', { encoding: 'utf-8' }).trim();
    gitCommitDate = execSync('git log -1 --format=%cI', { encoding: 'utf-8' }).trim();
  } catch {
    // Git not available
  }
  return {
    appVersion: resolveAppVersion({ version: process.env.TYPEDCODE_VERSION, commit: gitCommit }),
    gitCommit,
    gitCommitDate,
    buildDate: new Date().toISOString(),
  };
}

const buildInfo = getBuildInfo();
const licenses = thirdPartyLicenses();

// dev ランチャー (scripts/dev.mjs) が割り当てたポート。個別起動時は未設定で既定
// (5174) にフォールバックする。
const verifyPort = Number(process.env.VERIFY_PORT) || 5174;

// 本番 (Cloudflare Pages) の `_headers` と `vite preview` のヘッダ (COOP / COEP / CSP) を、同じ規則から作る (#857)。
// verify は editor と別の origin で配るので、editor の CSP を借りずに自分の規則 (src/config/deliveryHeaders.ts) を持つ。
// ビルドで dist の直下に `_headers` を出し、preview は要求のパスごとに Pages と同じ当て方 (`effectiveHeaders`) で付ける
// (editor の vite.config.ts の deliveryHeadersFile と同じ形)。dev サーバには CSP を付けない (Vite の HMR の client が
// inline script と WebSocket を使う)。
function deliveryHeadersFile(): Plugin {
  const rules = deliveryHeaderRules({
    statusPage: includeStatusPage ? { editor: editorOrigin, author: authorOrigin } : null,
  });
  return {
    name: 'delivery-headers',
    config() {
      // preview.headers は未指定だと server.headers (作業ツリーの識別子) を引き継ぐので、空にして打ち消す。
      // 配信のヘッダは下の middleware が全部付ける
      return { preview: { headers: {} } };
    },
    configurePreviewServer(server) {
      // 戻り値を返さないので、Vite の静的配信より前に走る (応答のヘッダを先に置く)
      server.middlewares.use((req, res, next) => {
        const pathname = (req.url ?? '/').split(/[?#]/)[0] || '/';
        for (const [name, value] of Object.entries(effectiveHeaders(rules, pathname))) res.setHeader(name, value);
        next();
      });
    },
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: '_headers', source: renderHeadersFile(rules) });
    },
  };
}

export default defineConfig({
  plugins: [deliveryHeadersFile(), versionFile({ app: 'verify', buildInfo }), ...licenses.plugins],
  // 自分の origin の直下で配る (#857。以前は editor の dist の `verify/` に重ねるため、build だけ `/verify/` だった)
  base: '/',
  server: {
    port: verifyPort,
    // ランチャー割当時 (VERIFY_PORT あり) は strictPort。editor の /verify のリダイレクト先が
    // このポート固定で追従するため、ずれると配線が壊れる。黙ってずらさず失敗させる。
    // 手動の個別起動 (VERIFY_PORT なし) は従来どおりフォールバック可。
    strictPort: Boolean(process.env.VERIFY_PORT),
    // この dev サーバがどの作業ツリーのものかを名乗る。e2e の globalSetup が照合し、別の worktree の
    // サーバを再利用しないようにする (#552)。dev サーバだけで、本番の配信には付けない。
    headers: {
      [WORKTREE_ID_HEADER]: worktreeIdOf(resolve(import.meta.dirname, '../..')),
    },
  },
  build: {
    target: 'esnext',
    // minify は既定 (oxc)。console の扱いは scripts/production-treeshake.mjs
    rolldownOptions: {
      treeshake: PRODUCTION_TREESHAKE,
      // 既定の入口は index.html だけ。状況ページは、含めるビルドでだけ 2 つ目の入口にする
      ...(includeStatusPage
        ? {
            input: {
              index: resolve(import.meta.dirname, 'index.html'),
              status: resolve(import.meta.dirname, 'status/index.html'),
            },
          }
        : {}),
    },
  },
  // 検証の Worker のバンドルには build.rolldownOptions が掛からない
  worker: { plugins: () => licenses.workerPlugins, rolldownOptions: { treeshake: PRODUCTION_TREESHAKE } },
  define: {
    __APP_VERSION__: JSON.stringify(buildInfo.appVersion),
    __GIT_COMMIT__: JSON.stringify(buildInfo.gitCommit),
    __GIT_COMMIT_DATE__: JSON.stringify(buildInfo.gitCommitDate),
    __BUILD_DATE__: JSON.stringify(buildInfo.buildDate),
    // beta のビルドの画面が出す、安定版へのリンクの先 (#1103)
    __STABLE_APP_URL__: JSON.stringify(stableAppUrl('verify')),
    // staging の checkpoint 鍵を時刻証拠に数えるビルドか (#321)。deploy.yml が staging と PR プレビューの
    // ビルドにだけ TYPEDCODE_TRUST_STAGING_KEYS=true を渡す。未指定 (production・CI の検査・手元) は false
    __TYPEDCODE_TRUST_STAGING_KEYS__: JSON.stringify(resolveTrustStagingKeys(process.env.TYPEDCODE_TRUST_STAGING_KEYS)),
    // beta の checkpoint 鍵を時刻証拠に数えるビルドか (#845)。publish-app.yml が beta のビルドにだけ
    // TYPEDCODE_TRUST_BETA_KEYS=true を渡す。未指定 (production・staging・CI の検査・手元) は false
    __TYPEDCODE_TRUST_BETA_KEYS__: JSON.stringify(resolveTrustBetaKeys(process.env.TYPEDCODE_TRUST_BETA_KEYS)),
  },
});
