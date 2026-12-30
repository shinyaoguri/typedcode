import { defineConfig, loadEnv, type Plugin } from 'vite';
import { execSync } from 'node:child_process';
import { resolve } from 'node:path';
import { appRedirectLocation } from '../../scripts/dev-redirect.mjs';
import { applyAppOrigin, stableAppUrl } from '../../scripts/app-origins.mjs';
import { resolveAppVersion } from '../../scripts/app-version.mjs';
import { legacyRedirectTarget, renderPagesRedirects } from '../../scripts/pages-redirects.mjs';
import { PRODUCTION_TREESHAKE } from '../../scripts/production-treeshake.mjs';
import { versionFile } from '../../scripts/version-file.mjs';
import { WORKTREE_ID_HEADER, worktreeIdOf } from '../../scripts/worktree-id.mjs';
import {
  apiOriginOf,
  CROSS_ORIGIN_ISOLATION_HEADERS,
  deliveryHeaderRules,
  devServerCrossOriginHeaders,
  effectiveHeaders,
  type HeaderRule,
  renderHeadersFile,
} from './src/config/deliveryHeaders.js';
import { sebProbeCoepOverride } from './src/dev/sebProbeCore.js';
// 実行系 (Wasmer の worker・wisp の stub・wasm・glue のチャンク) の設定は code-runtime が持つ。
// パッケージ名ではなく相対パスで読む (設定ファイルの読み込みで外部の依存として扱われ、TypeScript のまま Node に渡るのを避ける)
import { codeRuntimeViteConfig } from '../code-runtime/vite.ts';
// アイコンの CSS のライセンスのコメントを残す補助と、外部のソフトウェアのライセンスの一覧を出す補助 (app-ui)。code-runtime と同じ理由で相対パスで読む
import { thirdPartyLicenses } from '../app-ui/vite.ts';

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
const codeRuntime = codeRuntimeViteConfig({ assetsDir: 'assets' });
const licenses = thirdPartyLicenses(codeRuntime.licenses);

// dev ランチャー (scripts/dev.mjs) が割り当てたポート。個別起動時は未設定で、
// その場合は既定 (5173/5174/5175) にフォールバックする。verifyPort / authorPort は /verify と /author の
// リダイレクト先 (下の app-dev-redirect)。
const editorPort = Number(process.env.EDITOR_PORT) || 5173;
const verifyPort = Number(process.env.VERIFY_PORT) || 5174;
const authorPort = Number(process.env.AUTHOR_PORT) || 5175;

// verify の origin (#857)。verify は別の Pages プロジェクト・別の origin で配るので、「証明を検証」のリンク (index.html の
// `%VITE_VERIFY_URL%`) と、旧入口 `/verify` の転送先 (下の verifyRedirectsFile) をビルドごとに決める。`VITE_VERIFY_URL` が
// あればそれ、無ければ dev は手元の verify の dev サーバ、build と preview は production の正規の origin
// (scripts/app-origins.mjs)。process.env に入れるので、Vite が後で集める env (HTML の置換と import.meta.env) にも同じ値が入る
const verifyOrigin = applyAppOrigin('verify', { env: process.env, dev: process.env.NODE_ENV !== 'production' });
// author の origin (#858)。author も別の Pages プロジェクト・別の origin で配るので、旧入口 `/author`・`/author.html` の転送先
// (下の legacyRedirectsFile) をビルドごとに決める。決め方は verify と同じ (`VITE_AUTHOR_URL`、無ければ dev は手元の author の
// dev サーバ、build と preview は production の正規の origin)。editor の画面には author へのリンクが無いので、使うのは転送だけ
const authorOrigin = applyAppOrigin('author', { env: process.env, dev: process.env.NODE_ENV !== 'production' });

// ランチャー (scripts/dev.mjs) がポート割当した場合、.env の VITE_API_URL が
// ローカル既定 (http://localhost:<port>) のままなら実際の workers ポートへ追従させる。
// staging 等の外部 URL を明示している場合は触らない。
// (Vite は process.env に既にある変数を .env ファイルより優先する)
const workersPort = process.env.WORKERS_PORT;
if (workersPort) {
  const fileEnv = loadEnv('development', import.meta.dirname, '');
  const current = process.env.VITE_API_URL ?? fileEnv.VITE_API_URL;
  if (!current || /^https?:\/\/(localhost|127\.0\.0\.1):\d+\/?$/.test(current)) {
    process.env.VITE_API_URL = `http://localhost:${workersPort}`;
  }
}

// 本番 (Cloudflare Pages) の `_headers` と `vite preview` のヘッダ (COOP / COEP / CSP) を、同じ規則から作る (#411 / #897)。
// CSP の connect-src に入る API の origin はビルドごとに違う (`VITE_API_URL`) ので、静的な `public/_headers` には
// 書かず、ビルドで dist の直下に `_headers` を出す。deploy は editor の dist をそのまま editor の Pages へ送る。verify と author は
// 別の origin で自分の `_headers` を持つ (packages/verify/vite.config.ts と packages/author/vite.config.ts。#857 / #858)。
// 規則はパスごとに違う (runner のページと Wasmer の worker は CSP を差し替える) ので、preview は要求のパスごとに
// Pages と同じ当て方 (`effectiveHeaders`) で付ける。値の正本と許可の理由は src/config/deliveryHeaders.ts。
// dev サーバには CSP を付けない (Vite の HMR の client が inline script と WebSocket を使う。runner のページだけは
// code-runtime の vite.ts が自分の CSP を付けて返す)。
function deliveryHeadersFile(): Plugin {
  let rules: HeaderRule[] = [];
  return {
    name: 'delivery-headers',
    config(_config, { mode }) {
      // loadEnv は .env より process.env (上の WORKERS_PORT の追従を含む) を優先する。ビルドと同じ値を preview も使う
      rules = deliveryHeaderRules(loadEnv(mode, import.meta.dirname, 'VITE_').VITE_API_URL);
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

// editor の origin に残る旧入口を、別の origin に分けたアプリへ 302 で転送する: 検証画面の `/verify`・`/verify/...` は verify へ (#857)、
// 作問画面の `/author`・`/author.html`・`/author/...` は author へ (#858)。本番 (Cloudflare Pages) には dist の直下の `_redirects` で、
// `vite preview` には同じ規則 (scripts/pages-redirects.mjs) の middleware で返す。転送はヘッダ付け (deliveryHeadersFile) より前に置き、
// 302 の応答には配信ヘッダを付けない。dev サーバの `/verify` と `/author` は下の app-dev-redirect がそれぞれの dev サーバへ返す
// (configurePreviewServer だけなので dev には効かない)。
function legacyRedirectsFile(): Plugin {
  const origins = { verify: verifyOrigin, author: authorOrigin };
  return {
    name: 'legacy-redirects',
    configurePreviewServer(server) {
      server.middlewares.use((req, res, next) => {
        const location = legacyRedirectTarget(req.url, origins);
        if (!location) return next();
        res.statusCode = 302;
        res.setHeader('Location', location);
        res.end();
      });
    },
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: '_redirects', source: renderPagesRedirects(origins) });
    },
  };
}

// dev サーバの文書と部品の COEP / CORP を、本番の `_headers` と同じ分け方にする (#1049。`devServerCrossOriginHeaders`):
// SEB 用の入口 (`/seb/…`) の文書と部品は `require-corp`、ほかの文書は `credentialless`。部品には Vite の内部の応答
// (`/@fs/…`・`/node_modules/.vite/deps/…`) も含む。Vite はその一部に server.headers を付けず、WebKit は COEP の無い応答を
// import した module Worker を止める。
// SEB の調査ページ (`/seb-probe.html`) は、`?coep=require-corp` で開いたときだけ文書を `require-corp` にする (#1043。
// docs/seb-probe.md)。preview と本番の配信 (deliveryHeadersFile と `_headers`) には `apply: 'serve'` で効かせない。
// Vite は server.headers を、HTML を返す直前 (indexHtmlMiddleware の send) に res.setHeader で置き、code-runtime の runner の
// ページの middleware も自分で COEP を置くので、ここで先に setHeader しても上書きされる。そこで応答の setHeader を包み、
// ここで決めたヘッダだけを差し替える。runner の middleware より先に走らせるので、plugins の先頭に置く。
function devCrossOriginHeaders(): Plugin {
  return {
    name: 'dev-cross-origin-headers',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const decided = new Map(
          Object.entries(devServerCrossOriginHeaders((req.url ?? '/').split(/[?#]/)[0] || '/')).map(([name, value]) => [
            name.toLowerCase(),
            value,
          ])
        );
        const probeCoep = sebProbeCoepOverride(req.url);
        if (probeCoep !== null) decided.set('cross-origin-embedder-policy', probeCoep);
        const setHeader = res.setHeader.bind(res);
        res.setHeader = (name, value) => setHeader(name, decided.get(name.toLowerCase()) ?? value);
        for (const [name, value] of decided) setHeader(name, value);
        next();
      });
    },
  };
}

export default defineConfig({
  plugins: [
    devCrossOriginHeaders(),
    ...codeRuntime.plugins,
    legacyRedirectsFile(),
    deliveryHeadersFile(),
    // API の origin は、CSP の connect-src (deliveryHeadersFile) と同じ値
    versionFile({
      app: 'editor',
      buildInfo,
      apiOrigin: (mode) => apiOriginOf(loadEnv(mode, import.meta.dirname, 'VITE_').VITE_API_URL),
    }),
    ...licenses.plugins,
    // vite-plugin-top-level-await は使わない (#255)。このプラグインは
    // チャンクの全エクスポートを先頭の let へ巻き上げて本体を async IIFE で包むため、
    // 関数宣言の巻き上げに依存している monaco (vs/platform/instantiation) が壊れ、
    // 本番ビルドのエディタが起動しなくなる。build.target: 'esnext' と
    // worker.format: 'es' でネイティブ TLA が使えるので、そもそも不要。
    // dev サーバで `/verify` と `/author` (と、その配下) を、verify / author の dev サーバへ 302 でリダイレクトする (#829 / #807)。
    // 転送 (server.proxy) にすると、どちらの dev も `base: '/'` なので返る HTML の `/src/main.ts` を
    // ブラウザが editor のオリジンで解決し、editor の main.ts が別アプリの HTML の上で走って落ちる。
    // 本番 / preview の `/verify` と `/author` は、それぞれの正規の origin へ転送する (legacyRedirectsFile。#857 / #858) ので、
    // これは dev だけの処理。
    {
      name: 'app-dev-redirect',
      configureServer(server) {
        server.middlewares.use((req, res, next) => {
          const location = appRedirectLocation(req.url, req.headers.host, { verify: verifyPort, author: authorPort });
          if (!location) return next();
          res.statusCode = 302;
          res.setHeader('Location', location);
          res.end();
        });
      },
    },
  ],
  base: '/',
  resolve: codeRuntime.resolve,
  worker: {
    ...codeRuntime.worker,
    plugins: () => [...codeRuntime.worker.plugins(), ...licenses.workerPlugins],
    // Worker のバンドルには build.rolldownOptions が掛からない
    rolldownOptions: { ...codeRuntime.worker.rolldownOptions, treeshake: PRODUCTION_TREESHAKE },
  },
  server: {
    port: editorPort,
    // ランチャー割当時 (EDITOR_PORT あり) は strictPort で「ずれたら失敗」にする。
    // ポートがずれると /verify と /author のリダイレクト先 (verifyPort / authorPort 固定) や VITE_API_URL の配線が
    // 別プロセスを指してしまうため、黙ってずらさず即エラーにして気付かせる。
    // 手動の個別起動 (EDITOR_PORT なし) は従来どおり vite のフォールバックに任せる。
    strictPort: Boolean(process.env.EDITOR_PORT),
    headers: {
      ...CROSS_ORIGIN_ISOLATION_HEADERS,
      // この dev サーバがどの作業ツリーのものかを名乗る。e2e の globalSetup が照合し、別の worktree の
      // サーバを再利用しないようにする (#552)。dev サーバだけで、preview / 本番の配信には付けない。
      [WORKTREE_ID_HEADER]: worktreeIdOf(resolve(import.meta.dirname, '../..')),
    },
  },
  preview: {
    // preview は dist の配信なので、deploy と同じく `/verify` と `/author` をそれぞれの origin へ 302 で返す (legacyRedirectsFile の
    // middleware。e2e の playwright.build.config.ts は verify と author を別の preview で立て、その origin を VITE_VERIFY_URL /
    // VITE_AUTHOR_URL で渡す)。dev の `/verify` と `/author` のリダイレクト (app-dev-redirect) は configureServer だけなので preview には効かない。
    // preview.proxy は未指定だと server.proxy を引き継ぐので、server.proxy に `/verify` を足すときはここで打ち消すこと
    // (転送より先に dev の verify サーバへの proxy が当たり、preview では 502 になる)。
    proxy: {},
    // headers (COOP / COEP / CSP) は deliveryHeadersFile が要求のパスごとに入れる (本番の `_headers` と同じ規則)
  },
  build: {
    target: 'esnext',
    // minify は既定 (oxc)。console の扱いは scripts/production-treeshake.mjs
    rolldownOptions: {
      input: {
        index: resolve(import.meta.dirname, 'index.html'),
        // 使い方のページ (`/help/`)。エディタ本体とは別の入口
        help: resolve(import.meta.dirname, 'help/index.html'),
      },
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
    __GIT_COMMIT__: JSON.stringify(buildInfo.gitCommit),
    __GIT_COMMIT_DATE__: JSON.stringify(buildInfo.gitCommitDate),
    __BUILD_DATE__: JSON.stringify(buildInfo.buildDate),
    // beta のビルドの画面が出す、安定版へのリンクの先 (#1103)
    __STABLE_APP_URL__: JSON.stringify(stableAppUrl('editor')),
  },
  optimizeDeps: codeRuntime.optimizeDeps,
});
