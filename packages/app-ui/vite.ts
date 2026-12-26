/**
 * app-ui のアイコン (`styles/icons/_font-awesome.css`) を取り込むアプリ (editor・author・verify) の Vite 設定の補助。
 *
 * アプリの `vite.config.ts` は、この補助を **相対パスで** 読む (`../app-ui/vite.ts`)。理由は `../code-runtime/vite.ts` と同じ
 * (パッケージ名で読むと、設定ファイルの読み込みで外部の依存として扱われ、TypeScript のまま Node に渡るおそれがある)。
 */

import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import type { Plugin } from 'vite';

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
