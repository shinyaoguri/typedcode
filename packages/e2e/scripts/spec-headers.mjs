/**
 * spec の先頭の doc コメントの判定 (#1118)。spec ごとの説明 (何を確かめるか・Issue 番号) は docs/layout.md の一覧ではなく
 * spec の先頭の doc コメント (`/**` で始まるブロックコメント) に置くので、それが書いてあることを確かめる。副作用の無い
 * 関数だけを置き、`tests/` 以下の全 spec に当てるテストは spec-headers.test.mjs (node --test) が持つ。
 *
 * 「先頭」は、import 文 (と空行・`//` の行コメント) の次。import より前に置いた doc コメントも先頭とみなす。最初の
 * `test(` / `test.describe(` より前にあるだけでは足りず、次のどちらも落とす (定数や関数の説明を、ファイルの説明と
 * 取り違えないため):
 *
 * - doc コメントより前に `const` や関数などの文がある
 * - 先頭の doc コメントが、空行を挟まずに宣言 (`const` / `function` / `type` / `class` など) に付いている。ファイルの
 *   説明の後に定数を置くときは、間に空行を入れる。`test(` / `test.describe(` などに直に付いているのは、その test の
 *   説明が spec の説明を兼ねているとみなして通す
 */

/** import 文の終わり (`from '...'`)。複数行の import は、この形を含む行で終わる。 */
const IMPORT_FROM = /\bfrom\s*['"][^'"]*['"]/;
/** 副作用だけの import (`import './x.js';`) */
const SIDE_EFFECT_IMPORT = /^import\s*['"]/;
/** 宣言の始まり。doc コメントが空行を挟まずにこれに続くと、その宣言の説明になる。 */
const DECLARATION =
  /^(?:export\s+)?(?:default\s+)?(?:declare\s+)?(?:abstract\s+)?(?:async\s+)?(?:const|let|var|function\b|class|type|interface|enum|namespace)\b/;

/**
 * spec のソースが、import 文の次に中身のある doc コメント (`/**`) をファイルの説明として持つかを判定する。
 * @param {string} source spec のソース
 * @returns {string | null} 持たなければその理由、持てば null
 */
export function specHeaderProblem(source) {
  const lines = source.replace(/^\uFEFF/, '').split(/\r?\n/);
  let inImport = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (inImport) {
      if (IMPORT_FROM.test(line)) inImport = false;
      continue;
    }
    if (line === '' || line.startsWith('//')) continue;
    if (/^import[\s{*'"]/.test(line)) {
      inImport = !IMPORT_FROM.test(line) && !SIDE_EFFECT_IMPORT.test(line);
      continue;
    }
    if (line.startsWith('/**') && !line.startsWith('/**/')) return docCommentProblem(lines, i);
    if (line.startsWith('/*')) return `${i + 1} 行目のコメントが doc コメント (\`/**\`) でない`;
    return `import の次に doc コメントが無い (${i + 1} 行目が \`${line.slice(0, 60)}\`)`;
  }
  return inImport ? 'import 文が閉じていない' : 'doc コメントが無い';
}

/**
 * `lines[start]` から始まる doc コメントが、中身を持ち、宣言に直に付いていないかを見る。
 * @param {readonly string[]} lines
 * @param {number} start
 * @returns {string | null}
 */
function docCommentProblem(lines, start) {
  const parts = [];
  for (let i = start; i < lines.length; i++) {
    const text = i === start ? lines[i].trim().slice(3) : lines[i];
    const end = text.indexOf('*/');
    const inside = end === -1 ? text : text.slice(0, end);
    parts.push(inside.replace(/^\s*\*?/, '').trim());
    if (end === -1) continue;
    if (parts.join('').trim() === '') return `${start + 1} 行目の doc コメントが空`;
    // 閉じた行の残り、無ければ次の行が、この doc コメントの付く先
    const rest = text.slice(end + 2).trim();
    const next = rest !== '' ? rest : (lines[i + 1] ?? '').trim();
    if (DECLARATION.test(next)) {
      return `${start + 1} 行目の doc コメントが宣言 \`${next.slice(0, 60)}\` に付いている (ファイルの説明なら、間に空行を入れる)`;
    }
    return null;
  }
  return `${start + 1} 行目の doc コメントが閉じていない`;
}
