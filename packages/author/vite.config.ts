import { defineConfig } from 'vite';
import { resolve } from 'node:path';
import { applyAppOrigin } from '../../scripts/app-origins.mjs';
import { WORKTREE_ID_HEADER, worktreeIdOf } from '../../scripts/worktree-id.mjs';
// 実行系 (Wasmer の worker・wisp の stub・wasm・glue のチャンク) の設定は code-runtime が持つ。
// パッケージ名ではなく相対パスで読む (設定ファイルの読み込みで外部の依存として扱われ、TypeScript のまま Node に渡るのを避ける)
import { codeRuntimeViteConfig } from '../code-runtime/vite.ts';
import { CROSS_ORIGIN_ISOLATION_HEADERS } from '../code-runtime/src/origins.ts';

// assetsDir は下の build.assetsDir と同じ値 (Wasmer の worker を `author-assets/wasm-runtime/` に出す。#897)
const AUTHOR_ASSETS_DIR = 'author-assets';
const codeRuntime = codeRuntimeViteConfig({ assetsDir: AUTHOR_ASSETS_DIR });

// dev ランチャー (scripts/dev.mjs) が割り当てたポート。個別起動時は未設定で、既定 (5175) にフォールバックする。
// editor の dev サーバは `/author` をこのポートへ 302 で返す (scripts/dev-redirect.mjs。editor の vite.config.ts)
const authorPort = Number(process.env.AUTHOR_PORT) || 5175;

// verify の origin (#857)。verify は別の Pages プロジェクト・別の origin で配るので、「証明を検証」のリンク
// (`import.meta.env.VITE_VERIFY_URL`。AuthorPage.ts) をビルドごとに決める。editor と同じ規則 (scripts/app-origins.mjs):
// `VITE_VERIFY_URL` があればそれ、無ければ dev は手元の verify の dev サーバ、build と preview は production の正規の origin
applyAppOrigin('verify', { env: process.env, dev: process.env.NODE_ENV !== 'production' });

// 本番 (Cloudflare Pages) では、このアプリの dist を `scripts/stage-pages-dist.mjs` が editor の dist へ
// `author.html` と `author-assets/` として重ねる (同一 origin。origin の分離は #858)。配信のヘッダ (COOP / COEP / CSP) は
// editor の dist の `_headers` が掛ける (`/author-assets/wasm-runtime/*` の規則も editor の `config/deliveryHeaders.ts` が持つ) ので、
// ここでは作らない。runner のページ (`runner/`。#897) は editor と同じ中身を出し、重ねるときに同じものとして扱われる。dev と `vite preview` には、実行系のために
// cross-origin isolation のヘッダだけ付ける (CSP は付けない。Vite の HMR の client が inline script と WebSocket を使う)。
export default defineConfig(({ command }) => ({
  plugins: [...codeRuntime.plugins],
  base: '/',
  resolve: codeRuntime.resolve,
  worker: codeRuntime.worker,
  // favicon を editor の public から借りるのは dev だけ。本番は editor の dist に favicon があるので、
  // author の dist には public を入れない (重ねるときに editor の同名のファイルを上書きしない)
  publicDir: command === 'build' ? false : resolve(__dirname, '../editor/public'),
  server: {
    port: authorPort,
    // ランチャー割当時 (AUTHOR_PORT あり) は strictPort で「ずれたら失敗」にする。editor の `/author` のリダイレクト先が
    // このポート固定で追従するため、黙ってずらさず即エラーにして気付かせる。手動の個別起動はフォールバックに任せる
    strictPort: Boolean(process.env.AUTHOR_PORT),
    headers: {
      ...CROSS_ORIGIN_ISOLATION_HEADERS,
      // この dev サーバがどの作業ツリーのものかを名乗る。e2e の globalSetup が照合し、別の worktree の
      // サーバを再利用しないようにする (#552)。dev サーバだけで、preview / 本番の配信には付けない。
      [WORKTREE_ID_HEADER]: worktreeIdOf(resolve(__dirname, '../..')),
    },
  },
  preview: {
    headers: { ...CROSS_ORIGIN_ISOLATION_HEADERS },
  },
  build: {
    target: 'esnext',
    minify: 'esbuild',
    // editor の dist の `assets/` と同名・別内容のファイルが衝突しないよう、別のディレクトリへ出す
    // (重ねる処理は scripts/stage-pages-dist.mjs)
    assetsDir: AUTHOR_ASSETS_DIR,
    rollupOptions: {
      output: {
        codeSplitting: {
          // Wasmer の glue を独立のチャンクにする理由は code-runtime/vite.ts
          groups: codeRuntime.codeSplittingGroups,
        },
      },
    },
  },
  esbuild: {
    // 本番ビルド時のみconsole.logを削除
    drop: process.env.NODE_ENV === 'production' ? ['console', 'debugger'] : [],
  },
  optimizeDeps: codeRuntime.optimizeDeps,
}));
