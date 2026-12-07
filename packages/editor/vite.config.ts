import { defineConfig, loadEnv, type Plugin } from 'vite';
import { execSync } from 'node:child_process';
import { resolve } from 'node:path';
import { verifyRedirectLocation } from '../../scripts/verify-redirect.mjs';
import { resolveAppVersion } from '../../scripts/app-version.mjs';
import { WORKTREE_ID_HEADER, worktreeIdOf } from '../../scripts/worktree-id.mjs';
import { CROSS_ORIGIN_ISOLATION_HEADERS, deliveryHeaders, renderHeadersFile } from './src/config/deliveryHeaders.js';
// 実行系 (Wasmer の worker・wisp の stub・wasm・glue のチャンク) の設定は code-runtime が持つ。
// パッケージ名ではなく相対パスで読む (設定ファイルの読み込みで外部の依存として扱われ、TypeScript のまま Node に渡るのを避ける)
import { codeRuntimeViteConfig } from '../code-runtime/vite.ts';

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
const codeRuntime = codeRuntimeViteConfig();

// dev ランチャー (scripts/dev.mjs) が割り当てたポート。個別起動時は未設定で、
// その場合は既定 (5173/5174) にフォールバックする。verifyPort は /verify のリダイレクト先
// (下の verify-dev-redirect)。
const editorPort = Number(process.env.EDITOR_PORT) || 5173;
const verifyPort = Number(process.env.VERIFY_PORT) || 5174;

// ランチャー (scripts/dev.mjs) がポート割当した場合、.env の VITE_API_URL が
// ローカル既定 (http://localhost:<port>) のままなら実際の workers ポートへ追従させる。
// staging 等の外部 URL を明示している場合は触らない。
// (Vite は process.env に既にある変数を .env ファイルより優先する)
const workersPort = process.env.WORKERS_PORT;
if (workersPort) {
  const fileEnv = loadEnv('development', __dirname, '');
  const current = process.env.VITE_API_URL ?? fileEnv.VITE_API_URL;
  if (!current || /^https?:\/\/(localhost|127\.0\.0\.1):\d+\/?$/.test(current)) {
    process.env.VITE_API_URL = `http://localhost:${workersPort}`;
  }
}

// 本番 (Cloudflare Pages) の `_headers` と `vite preview` のヘッダ (COOP / COEP / CSP) を、同じ値から作る (#411)。
// CSP の connect-src に入る API の origin はビルドごとに違う (`VITE_API_URL`) ので、静的な `public/_headers` には
// 書かず、ビルドで dist の直下に `_headers` を出す。deploy は editor の dist を土台に verify を `verify/` に重ねるので、
// この `_headers` が配信物の直下になり、`/verify/*` にも掛かる。値の正本と許可の理由は src/config/deliveryHeaders.ts。
// dev サーバには CSP を付けない (Vite の HMR の client が inline script と WebSocket を使う)。
function deliveryHeadersFile(): Plugin {
  let headers: Record<string, string> = {};
  return {
    name: 'delivery-headers',
    config(_config, { mode }) {
      // loadEnv は .env より process.env (上の WORKERS_PORT の追従を含む) を優先する。ビルドと同じ値を preview も使う
      headers = deliveryHeaders(loadEnv(mode, __dirname, 'VITE_').VITE_API_URL);
      return { preview: { headers } };
    },
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: '_headers', source: renderHeadersFile(headers) });
    },
  };
}

export default defineConfig({
  plugins: [
    ...codeRuntime.plugins,
    deliveryHeadersFile(),
    // vite-plugin-top-level-await は使わない (#255)。このプラグインは
    // チャンクの全エクスポートを先頭の let へ巻き上げて本体を async IIFE で包むため、
    // 関数宣言の巻き上げに依存している monaco (vs/platform/instantiation) が壊れ、
    // 本番ビルドのエディタが起動しなくなる。build.target: 'esnext' と
    // worker.format: 'es' でネイティブ TLA が使えるので、そもそも不要。
    // dev サーバで `/verify` と `/verify/...` を verify の dev サーバへ 302 でリダイレクトする (#829)。
    // 転送 (server.proxy) にすると、verify の dev は `base: '/'` なので返る HTML の `/src/main.ts` を
    // ブラウザが editor のオリジンで解決し、editor の main.ts が verify の HTML の上で走って落ちる。
    // 本番 / preview は dist の `verify/` (verify の `base: '/verify/'`) をそのまま返すので、dev だけの処理。
    {
      name: 'verify-dev-redirect',
      configureServer(server) {
        server.middlewares.use((req, res, next) => {
          const location = verifyRedirectLocation(req.url, req.headers.host, verifyPort);
          if (!location) return next();
          res.statusCode = 302;
          res.setHeader('Location', location);
          res.end();
        });
      },
    },
    // dev サーバで `/author` (拡張子なし) を `/author.html` に解決する。
    // 本番 (Cloudflare Pages) は clean URL で `/author` → `author.html` を自動配信するため不要。
    {
      name: 'author-clean-url',
      configureServer(server) {
        server.middlewares.use((req, _res, next) => {
          if (req.url === '/author' || req.url === '/author/') {
            req.url = '/author.html';
          }
          next();
        });
      },
    },
  ],
  base: '/',
  resolve: codeRuntime.resolve,
  worker: codeRuntime.worker,
  server: {
    port: editorPort,
    // ランチャー割当時 (EDITOR_PORT あり) は strictPort で「ずれたら失敗」にする。
    // ポートがずれると /verify のリダイレクト先 (verifyPort 固定) や VITE_API_URL の配線が
    // 別プロセスを指してしまうため、黙ってずらさず即エラーにして気付かせる。
    // 手動の個別起動 (EDITOR_PORT なし) は従来どおり vite のフォールバックに任せる。
    strictPort: Boolean(process.env.EDITOR_PORT),
    headers: {
      ...CROSS_ORIGIN_ISOLATION_HEADERS,
      // この dev サーバがどの作業ツリーのものかを名乗る。e2e の globalSetup が照合し、別の worktree の
      // サーバを再利用しないようにする (#552)。dev サーバだけで、preview / 本番の配信には付けない。
      [WORKTREE_ID_HEADER]: worktreeIdOf(resolve(__dirname, '../..')),
    },
  },
  preview: {
    // preview は dist の配信なので、deploy と同じく dist の `verify/` (e2e の playwright.build.config.ts が
    // 重ねる) をそのまま返す。dev の `/verify` のリダイレクト (verify-dev-redirect) は configureServer
    // だけなので preview には効かない。preview.proxy は未指定だと server.proxy を引き継ぐので、server.proxy
    // に `/verify` を足すときはここで打ち消すこと (dev の verify サーバへ転送されて 502 になる)。
    proxy: {},
    // headers (COOP / COEP / CSP) は deliveryHeadersFile が入れる (本番の `_headers` と同じ値)
  },
  build: {
    target: 'esnext',
    minify: 'esbuild',
    rollupOptions: {
      // マルチページ: 編集アプリ (index.html) と出題者ツール (author.html) を別エントリで出力。
      // author.html は Monaco を読まない軽量ページ。
      input: {
        main: resolve(__dirname, 'index.html'),
        author: resolve(__dirname, 'author.html'),
      },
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
  },
  esbuild: {
    // 本番ビルド時のみconsole.logを削除
    drop: process.env.NODE_ENV === 'production' ? ['console', 'debugger'] : [],
  },
  optimizeDeps: codeRuntime.optimizeDeps,
});
