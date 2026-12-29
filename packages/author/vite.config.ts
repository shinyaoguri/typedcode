import { defineConfig, type Plugin } from 'vite';
import { execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { applyAppOrigin, stableAppUrl } from '../../scripts/app-origins.mjs';
import { resolveAppVersion } from '../../scripts/app-version.mjs';
import { effectiveHeaders, renderHeadersFile } from '../../scripts/pages-headers.mjs';
import { PRODUCTION_TREESHAKE } from '../../scripts/production-treeshake.mjs';
import { versionFile } from '../../scripts/version-file.mjs';
import { WORKTREE_ID_HEADER, worktreeIdOf } from '../../scripts/worktree-id.mjs';
// 実行系 (Wasmer の worker・wisp の stub・wasm・glue のチャンク) の設定は code-runtime が持つ。
// パッケージ名ではなく相対パスで読む (設定ファイルの読み込みで外部の依存として扱われ、TypeScript のまま Node に渡るのを避ける)
import { codeRuntimeViteConfig } from '../code-runtime/vite.ts';
// 外部のソフトウェアのライセンスの一覧を出す補助 (app-ui)。code-runtime と同じ理由で相対パスで読む
import { thirdPartyLicenses } from '../app-ui/vite.ts';
import {
  AUTHOR_ASSETS_DIR,
  CROSS_ORIGIN_ISOLATION_HEADERS,
  deliveryHeaderRules,
} from './src/config/deliveryHeaders.js';

// assetsDir は Vite の既定 (`assets`)。Wasmer の worker は `assets/wasm-runtime/` に出て、`_headers` がそこにだけ
// `'unsafe-eval'` を足す (src/config/deliveryHeaders.ts。#897 / #858)
const codeRuntime = codeRuntimeViteConfig({ assetsDir: AUTHOR_ASSETS_DIR });
const licenses = thirdPartyLicenses(codeRuntime.licenses);

/** favicon の置き場。dev は editor の public をそのまま借り、build は favicon だけを自分の dist に入れる (下の authorFavicon) */
const EDITOR_PUBLIC_DIR = resolve(import.meta.dirname, '../editor/public');

// dev ランチャー (scripts/dev.mjs) が割り当てたポート。個別起動時は未設定で、既定 (5175) にフォールバックする。
// editor の dev サーバは `/author` をこのポートへ 302 で返す (scripts/dev-redirect.mjs。editor の vite.config.ts)
const authorPort = Number(process.env.AUTHOR_PORT) || 5175;

// 版はビルドに渡したタグ名 (TYPEDCODE_VERSION) から、editor・verify と同じ規則で決める (#1103)。渡されなければ dev+<コミット>、
// 形に合わない値ならビルドを止める。作問画面に About は無く、使うのは beta のビルドかの判定 (shared の isBetaVersion) と
// version.json (#1506) だけ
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

// verify の origin (#857)。verify は別の Pages プロジェクト・別の origin で配るので、「証明を検証」のリンク
// (`import.meta.env.VITE_VERIFY_URL`。AuthorPage.ts) をビルドごとに決める。editor と同じ規則 (scripts/app-origins.mjs):
// `VITE_VERIFY_URL` があればそれ、無ければ dev は手元の verify の dev サーバ、build と preview は production の正規の origin
applyAppOrigin('verify', { env: process.env, dev: process.env.NODE_ENV !== 'production' });
// editor の origin (#1603)。書き出した試験を開くリンク (`import.meta.env.VITE_EDITOR_URL`。ui/ExportCenter.ts) に同じ規則で使う
applyAppOrigin('editor', { env: process.env, dev: process.env.NODE_ENV !== 'production' });

// 本番 (Cloudflare Pages) では、このアプリの dist をそのまま author 用の Pages プロジェクト・自分の origin で配る (#858 /
// ADR-0052。production は https://author.typedcode.dev)。以前は editor の dist に `author.html` と `author-assets/` として
// 重ねていた。editor の origin の旧入口 `/author`・`/author.html` は editor の `_redirects` がここへ 302 で転送する。
//
// 本番の `_headers` と `vite preview` のヘッダ (COOP / COEP / CSP) を、同じ規則から作る (#858)。author は editor の CSP を借りずに
// 自分の規則 (src/config/deliveryHeaders.ts) を持つ。ビルドで dist の直下に `_headers` を出し、preview は要求のパスごとに
// Pages と同じ当て方 (`effectiveHeaders`) で付ける (editor と verify の vite.config.ts の deliveryHeadersFile と同じ形)。
// dev サーバには CSP を付けず、実行系のために cross-origin isolation のヘッダだけ付ける (Vite の HMR の client が inline script と
// WebSocket を使う。runner のページだけは code-runtime の vite.ts が自分の CSP を付けて返す)。
function deliveryHeadersFile(): Plugin {
  const rules = deliveryHeaderRules();
  return {
    name: 'delivery-headers',
    config() {
      // preview.headers は未指定だと server.headers (作業ツリーの識別子を含む) を引き継ぐので、空にして打ち消す。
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

// favicon (`index.html` の `/favicon.ico`) を build の dist に入れる。自分の origin で配るので editor の配信物からは借りられない。
// editor の public には OGP の画像やアイコンもあるが、author が読むのは favicon だけなので、public ごとは入れない
function authorFavicon(): Plugin {
  return {
    name: 'author-favicon',
    apply: 'build',
    generateBundle() {
      this.emitFile({
        type: 'asset',
        fileName: 'favicon.ico',
        source: readFileSync(resolve(EDITOR_PUBLIC_DIR, 'favicon.ico')),
      });
    },
  };
}

export default defineConfig(({ command }) => ({
  plugins: [
    ...codeRuntime.plugins,
    deliveryHeadersFile(),
    versionFile({ app: 'author', buildInfo }),
    authorFavicon(),
    ...licenses.plugins,
  ],
  base: '/',
  resolve: codeRuntime.resolve,
  worker: {
    ...codeRuntime.worker,
    plugins: () => [...codeRuntime.worker.plugins(), ...licenses.workerPlugins],
    // Worker のバンドルには build.rolldownOptions が掛からない
    rolldownOptions: { ...codeRuntime.worker.rolldownOptions, treeshake: PRODUCTION_TREESHAKE },
  },
  // dev は editor の public (favicon) をそのまま借りる。build は favicon だけを authorFavicon が入れる
  publicDir: command === 'build' ? false : EDITOR_PUBLIC_DIR,
  server: {
    port: authorPort,
    // ランチャー割当時 (AUTHOR_PORT あり) は strictPort で「ずれたら失敗」にする。editor の `/author` のリダイレクト先が
    // このポート固定で追従するため、黙ってずらさず即エラーにして気付かせる。手動の個別起動はフォールバックに任せる
    strictPort: Boolean(process.env.AUTHOR_PORT),
    headers: {
      ...CROSS_ORIGIN_ISOLATION_HEADERS,
      // この dev サーバがどの作業ツリーのものかを名乗る。e2e の globalSetup が照合し、別の worktree の
      // サーバを再利用しないようにする (#552)。dev サーバだけで、preview / 本番の配信には付けない。
      [WORKTREE_ID_HEADER]: worktreeIdOf(resolve(import.meta.dirname, '../..')),
    },
  },
  // preview のヘッダ (COOP / COEP / CSP) は deliveryHeadersFile が要求のパスごとに入れる (本番の `_headers` と同じ規則)
  build: {
    target: 'esnext',
    // 自分の origin で配るので、editor と名前を分ける必要は無い (以前の `author-assets` は editor の dist に重ねるための分離。#858)
    assetsDir: AUTHOR_ASSETS_DIR,
    // minify は既定 (oxc)。console の扱いは scripts/production-treeshake.mjs
    rolldownOptions: {
      treeshake: PRODUCTION_TREESHAKE,
      output: {
        codeSplitting: {
          // Wasmer の glue を独立のチャンクにする理由は code-runtime/vite.ts
          groups: codeRuntime.codeSplittingGroups,
        },
      },
    },
  },
  define: {
    __APP_VERSION__: JSON.stringify(buildInfo.appVersion),
    // beta のビルドの画面が出す、安定版へのリンクの先 (#1103)
    __STABLE_APP_URL__: JSON.stringify(stableAppUrl('author')),
  },
  optimizeDeps: codeRuntime.optimizeDeps,
}));
