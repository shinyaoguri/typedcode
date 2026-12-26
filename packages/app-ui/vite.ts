/**
 * app-ui を取り込むアプリ (editor・author・verify) の Vite 設定の補助。editor のアイコン (`styles/icons/_font-awesome.css`) の
 * ライセンスのコメント (`fontAwesomeLicense`) と、配信物に入る外部のソフトウェアのライセンスの一覧 (`thirdPartyLicenses`)。
 *
 * アプリの `vite.config.ts` は、この補助を **相対パスで** 読む (`../app-ui/vite.ts`)。理由は `../code-runtime/vite.ts` と同じ
 * (パッケージ名で読むと、設定ファイルの読み込みで外部の依存として扱われ、TypeScript のまま Node に渡るおそれがある)。
 */

import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import type { Connect, Plugin } from 'vite';
import {
  cssImports,
  packageDirOf,
  packageEntries,
  renderThirdPartyLicenses,
  type ThirdPartyEntry,
} from './src/thirdPartyLicenses.js';
import { THIRD_PARTY_LICENSES_FILE, THIRD_PARTY_LICENSES_URL } from './src/thirdPartyLicensesPath.js';

/** Font Awesome の font を宣言する CSS の見分け */
const FONT_AWESOME_FACE = /@font-face\s*\{\s*font-family:\s*["']?Font Awesome/;

/** Font Awesome の CSS の先頭にある、ライセンスのコメント (`/*!` で始まる) */
function fontAwesomeLicenseComment(): string {
  const path = createRequire(import.meta.url).resolve('@fortawesome/fontawesome-free/css/fontawesome.min.css');
  const comment = /^\/\*![\s\S]*?\*\//.exec(readFileSync(path, 'utf8'))?.[0];
  if (!comment) throw new Error(`[font-awesome-license] license comment not found in ${path}`);
  return comment;
}

/**
 * 配信する CSS に Font Awesome Free のライセンスのコメントを残す (#1413)。
 *
 * Vite の CSS の圧縮 (Lightning CSS) は、`/*!` のコメントをファイルの先頭にあるときだけ残す。アプリの CSS には、先頭のコメントと、
 * 先に並ぶ別の CSS (xterm など) があるので、Font Awesome のコメントは圧縮で消える。圧縮の後に、Font Awesome の font を宣言する
 * CSS の先頭へ付け直す。
 */
export function fontAwesomeLicense(): Plugin {
  return {
    name: 'font-awesome-license',
    apply: 'build',
    generateBundle(_options, bundle) {
      const comment = fontAwesomeLicenseComment();
      const styles = Object.values(bundle).flatMap((output) => {
        if (output.type !== 'asset' || !output.fileName.endsWith('.css')) return [];
        const css = typeof output.source === 'string' ? output.source : Buffer.from(output.source).toString('utf8');
        return FONT_AWESOME_FACE.test(css) ? [{ output, css }] : [];
      });
      // アイコンの CSS が配信物から消えた・圧縮の出力の形が変わったのを、ライセンスの無い配信物として黙って出さない
      if (styles.length === 0) this.error('no CSS asset declares the Font Awesome fonts');
      for (const { output, css } of styles) if (!css.includes(comment)) output.source = `${comment}\n${css}`;
    },
  };
}

export interface ThirdPartyLicensesOptions {
  /** モジュールとしてではなく、ファイルのまま配信物に置く npm のパッケージ (`package.json` のあるディレクトリ) */
  packageDirs?: readonly string[];
  /** npm の依存として見えないものの、出所付きの項目 */
  entries?: readonly ThirdPartyEntry[];
}

/**
 * 配信物に入る外部のソフトウェアのライセンスの一覧を、ビルドで配信物の直下 (`THIRD_PARTY_LICENSES_FILE`) に出す (#1415)。
 *
 * npm の分は、バンドルに実際に入ったモジュールから拾う (`package.json` の依存の一覧ではない)。`plugins` をアプリの `plugins` に、
 * `workerPlugins` を **`worker.plugins` に** 入れる: Worker のバンドルにはアプリの `plugins` が掛からない (`code-runtime/vite.ts` の
 * `wasmerSdkBundledWorkers` と同じ) ので、片方を忘れると Worker にだけ入るパッケージが漏れる。Worker (とその中の Worker) は
 * メインのバンドルの変換の途中で作られるので、メインの `generateBundle` の時点で全部がそろっている。
 *
 * dev サーバは束ねないので一覧を作らず、同じ URL でその旨を返す (SPA の fallback で画面の HTML を返さない)。
 */
export function thirdPartyLicenses(options: ThirdPartyLicensesOptions = {}): {
  plugins: Plugin[];
  workerPlugins: Plugin[];
} {
  const packageDirs = new Set(options.packageDirs);
  let root = '';
  const add = (moduleId: string): void => {
    const dir = packageDirOf(moduleId);
    if (dir) packageDirs.add(dir);
  };

  const collect = (name: string): Plugin => ({
    name,
    apply: 'build',
    generateBundle(_options, bundle) {
      for (const output of Object.values(bundle)) {
        // font・wasm などは、元のファイルのパス (アプリのディレクトリからの相対) が残る
        if (output.type === 'asset') for (const file of output.originalFileNames) add(resolve(root, file));
        // tree-shaking で全部落ちたモジュールは、ここに出てこない
        else for (const id of Object.keys(output.modules)) add(id);
      }
    },
  });

  // CSS の `@import` の先は、Vite が 1 つの CSS にまとめるのでモジュールとして見えない。まとめる前の CSS から辿る
  const css: Plugin = {
    name: 'third-party-licenses-css',
    apply: 'build',
    enforce: 'pre',
    configResolved(config) {
      root = config.root;
    },
    transform: {
      filter: { id: /\.css(?:$|\?)/ },
      async handler(code, id) {
        const seen = new Set<string>();
        const visit = async (source: string, file: string): Promise<void> => {
          if (seen.has(file)) return;
          seen.add(file);
          add(file);
          for (const specifier of cssImports(source)) {
            // CSS では `./` の無い相対パスも書ける
            const target = (await this.resolve(specifier, file)) ?? (await this.resolve(`./${specifier}`, file));
            if (!target) return this.error(`cannot resolve @import "${specifier}" in ${file}`);
            const path = target.id.replace(/[?#].*$/, '');
            await visit(readFileSync(path, 'utf8'), path);
          }
        };
        await visit(code, id.replace(/[?#].*$/, ''));
      },
    },
  };

  const emit: Plugin = {
    name: 'third-party-licenses',
    apply: 'build',
    // ほかのプラグインの `generateBundle` が足すものまで見てから出す
    enforce: 'post',
    generateBundle() {
      const entries = [...[...packageDirs].flatMap(packageEntries), ...(options.entries ?? [])];
      this.emitFile({ type: 'asset', fileName: THIRD_PARTY_LICENSES_FILE, source: renderThirdPartyLicenses(entries) });
    },
  };

  const serve: Plugin = {
    name: 'third-party-licenses-serve',
    configureServer(server) {
      server.middlewares.use(licensesNotBuiltMiddleware);
    },
    configurePreviewServer(server) {
      // Pages は .txt を `text/plain; charset=utf-8` で返す (wrangler が upload のときに決める)。`vite preview` は charset を
      // 付けないので、日本語と著者名が化けないように同じ値をここで付ける
      server.middlewares.use((req, res, next) => {
        if (requestsLicenses(req)) res.setHeader('Content-Type', 'text/plain; charset=utf-8');
        next();
      });
    },
  };

  return {
    plugins: [css, collect('third-party-licenses-modules'), emit, serve],
    workerPlugins: [collect('third-party-licenses-worker-modules')],
  };
}

function requestsLicenses(req: Connect.IncomingMessage): boolean {
  return (req.url ?? '').split(/[?#]/)[0] === THIRD_PARTY_LICENSES_URL;
}

/** dev サーバの応答。一覧は束ねた結果から作るので、dev には無い */
export const licensesNotBuiltMiddleware: Connect.NextHandleFunction = (req, res, next) => {
  if (!requestsLicenses(req)) return next();
  res.statusCode = 200;
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.end(
    'The list of third-party licenses is generated by the production build (npm run build). The dev server does not have it.\n' +
      'ライセンスの一覧は本番ビルド (npm run build) で作ります。dev サーバにはありません。\n'
  );
};
