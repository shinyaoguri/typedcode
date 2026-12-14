#!/usr/bin/env node
/**
 * editor の Pages プロジェクトへ出す配信物の組み立て (#807 / #857)。
 *
 * editor の Pages (editor の origin) に、author のビルドを重ねて出す。editor の dist を土台にして:
 *
 *   - `packages/author/dist`  → `author.html` と `author-assets/`
 *                                (author の `index.html` を `author.html` の名前で置く。Pages の clean URL が
 *                                 `/author` を返す。author は `build.assetsDir: 'author-assets'` で出すので、
 *                                 editor の `assets/` と名前が重ならない)
 *
 * editor と author のどちらのビルドも、実行系の runner のページ (`runner/`。#897。code-runtime の vite.ts) を同じ中身で
 * 出す。author の dist のうち、editor の配信物に**同じ中身で**既にあるものは重ねずに残す (中身が違えば止める)。
 *
 * 配信のヘッダ (COOP / COEP / CSP) は土台の editor の dist の直下の `_headers` が `/*` で掛けるので、`/author` にも
 * 同じ値が効く。author の origin の分離は #858 で行うので、ここでは分けない。
 *
 * verify は重ねない (#857)。verify は別の Pages プロジェクト・別の origin で配り、`packages/verify/dist` をそのまま
 * 送る (自分の `_headers` を持つ)。editor の origin の旧入口 `/verify` は、editor のビルドが出す `_redirects` が
 * verify の origin へ転送する。以前の重ね方の残骸 (`verify/`) が in place の dist に残っていれば消す。
 *
 * 使い方 (リポジトリのルートから):
 *   node scripts/stage-pages-dist.mjs --out ./dist   deploy.yml: editor の dist を ./dist へ写し、そこへ重ねる
 *   node scripts/stage-pages-dist.mjs                e2e (playwright.build.config.ts): editor の dist へそのまま重ねる
 * どちらも build の後に走らせる。`--out` の先は先に消す。前回の残骸が混ざらないよう、重ねる先の
 * `author.html` と `author-assets/` と、以前の重ね方の `verify/` も先に消す (書き込み先は gitignore 済みのビルド出力だけ)。
 */
import { cpSync, existsSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** author の dist の中で、`author.html` の名前で置くページ */
const AUTHOR_ENTRY = 'index.html';
/** author の `build.assetsDir` (packages/author/vite.config.ts) と同じ名前 */
export const AUTHOR_ASSETS_DIR = 'author-assets';

/** 2 つのパス (ファイルかディレクトリ) が同じ中身か (ディレクトリは同じ名前の並びで、中身もすべて同じ) */
function sameTree(a, b) {
  const sa = statSync(a);
  const sb = statSync(b);
  if (sa.isDirectory() !== sb.isDirectory()) return false;
  if (!sa.isDirectory()) return readFileSync(a).equals(readFileSync(b));
  const names = readdirSync(a).sort();
  const others = readdirSync(b).sort();
  if (names.length !== others.length || names.some((name, i) => name !== others[i])) return false;
  return names.every((name) => sameTree(resolve(a, name), resolve(b, name)));
}

/**
 * editor と author の dist を 1 つの配信物にする。
 *
 * @param {{ editorDist: string, authorDist: string, out?: string }} paths
 *   `out` を渡すとそこを作り直して editor の dist を写し、無ければ editor の dist の中へ重ねる
 * @returns {string} 配信物のディレクトリ
 */
export function stagePagesDist({ editorDist, authorDist, out }) {
  for (const [label, path] of [
    ['editor dist', editorDist],
    ['author dist', authorDist],
  ]) {
    if (!existsSync(path)) throw new Error(`${label} がありません (${path})。先に build してください`);
  }
  if (!existsSync(resolve(authorDist, AUTHOR_ENTRY))) {
    throw new Error(`author dist に ${AUTHOR_ENTRY} がありません (${authorDist})。author を build し直してください`);
  }

  let root = editorDist;
  if (out) {
    root = resolve(out);
    if (root === resolve(editorDist)) throw new Error('--out に editor の dist 自身は指せません');
    rmSync(root, { recursive: true, force: true });
    cpSync(editorDist, root, { recursive: true });
  }

  // 前回の重ね方の残骸 (in place で 2 回走らせたとき) を消してから重ねる。`verify/` は以前 (#857 より前) の重ね方の残骸
  rmSync(resolve(root, 'verify'), { recursive: true, force: true });
  rmSync(resolve(root, 'author.html'), { force: true });
  rmSync(resolve(root, AUTHOR_ASSETS_DIR), { recursive: true, force: true });

  for (const name of readdirSync(authorDist)) {
    const dest = resolve(root, name === AUTHOR_ENTRY ? 'author.html' : name);
    const src = resolve(authorDist, name);
    // editor の配信物の同名のファイルを黙って上書きしない (author は assetsDir を分けているので、通常は当たらない)。
    // 同じ中身 (両方のビルドが出す runner のページ) だけは、editor のものをそのまま使う
    if (existsSync(dest)) {
      if (sameTree(src, dest)) continue;
      throw new Error(`author dist の ${name} が editor の配信物の ${dest} と重なります`);
    }
    cpSync(src, dest, { recursive: true });
  }
  return root;
}

function main() {
  const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const outIndex = process.argv.indexOf('--out');
  const out = outIndex >= 0 ? process.argv[outIndex + 1] : undefined;
  if (outIndex >= 0 && !out) {
    console.error('[stage-pages-dist] --out にはディレクトリを指定してください');
    process.exit(1);
  }
  try {
    const root = stagePagesDist({
      editorDist: resolve(ROOT, 'packages/editor/dist'),
      authorDist: resolve(ROOT, 'packages/author/dist'),
      out: out ? resolve(process.cwd(), out) : undefined,
    });
    console.log(`[stage-pages-dist] editor + author.html -> ${root}`);
  } catch (error) {
    console.error(`[stage-pages-dist] ${error instanceof Error ? error.message : error}`);
    process.exit(1);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
