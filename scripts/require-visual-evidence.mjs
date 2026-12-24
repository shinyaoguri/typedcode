#!/usr/bin/env node
/**
 * 見た目の証跡ゲート (ADR-0036, #392) — 見た目に効くパスを変えた PR の本文に画像があるかを判定する。
 *
 * UI を変えた PR の本文に before/after の画像を載せる規律は、「気付いた人が貼る」運用だと抜ける
 * (直近の UI PR 9 件で画像 0 枚)。squash merge の後には証跡を足せないので、merge 前に欠落を
 * 機械で止める。require-tests (ADR-0034) と同じ形のゲートで、画像の中身の正しさは見ない
 * (人の目の仕事)。見た目が変わらない PR には逃げ道 (ラベル) を用意する。
 *
 * 判定は **PR 本文だけ** を見る。squash merge 後に残るのは本文で、PR へのコメント (bot が貼った
 * スクリーンショットを含む) は数えない。
 *
 * ルール:
 *   - 対象外 (pass): require-tests と同じ (タイトルが docs / ci / chore 型で見た目に効くパスを含まない、
 *     `(deps` を含む、author が dependabot[bot])。型の名乗りだけでは見た目の変更を免除しない (#591)
 *   - 見た目のファイル (isVisualFile): packages/(editor|verify|author)/*.html、
 *     packages/(editor|verify|author)/src/**\/*.css、packages/editor/src/ui/(components|dialogs)/**、
 *     packages/author/src/ui/** と AuthorPage.ts (作問画面 /author の画面。#807)、
 *     packages/app-ui/styles/**\/*.css と packages/app-ui/src/(modal|dialogA11y|aboutDialog|betaNotice|tabDragReorder).ts (editor・/author・検証 Web が共有する部品。#928 / #1339)、
 *     packages/verify/src/ui/*.ts (直下のみ。AppController.ts / fileInput.ts を除く)、
 *     packages/verify/src/charts/**。テスト (require-tests の isTestFile) は数えない
 *   - 見た目のファイルが無ければ pass。ラベル `no-visual-change` があれば pass
 *   - 本文 (HTML コメント・フェンス付きコードブロック・インラインコードを除く) に
 *     `![alt](url)` か `<img ... src=...>` があれば pass。無ければ fail。
 *     `!` の無いリンク `[alt](画像の URL)` は数えないが、fail の説明で名指しする (#1115。#1112 で取り違えた)
 *
 * 対象パスの選び方: 過去の PR を「絵がたいてい変わるか」で仕分けて決めた (gyazo-capture スキル D-b:
 * 対象パスは実績で決め、外れはラベルで逃がす)。
 *   - 発火して妥当: #386 #363 #318 (verify の ResultPanel など ui 直下 / editor の index.html・ui/components)
 *   - 発火するが見た目は変わらない (誤検知。ラベルで通す): #384 (ui/components の記録ロジック)、
 *     #348 (data-* の状態契約を DOM に足しただけ)
 *   - 発火しない: #367 (editor ui/tabs の復元順)、#373 (services の fetch)、
 *     #277 (verify ui/controllers の言語正規化)
 *   - 取りこぼし (承知のうえ): #369 は壊れた proof を error タブとして出す見た目の変化があったが、
 *     変更が ui/controllers・i18n・services に留まるので発火しない。ui/tabs・ui/controllers・
 *     翻訳 (src/i18n/**) は見た目に効かない変更 (状態管理・文言修正) が大半で、対象に含めると
 *     誤検知がラベル頼みになりゲートの信号が薄まるため外している
 *
 * 使い方 (CI は .github/workflows/pr-checks.yml):
 *   gh pr view N --json title,body,labels,author > pr.json
 *   git diff --name-only origin/main...HEAD | node scripts/require-visual-evidence.mjs --pr pr.json
 *   node scripts/require-visual-evidence.mjs --pr pr.json --files changed-files.txt
 *
 * 入力 (require-tests と同じ。読み方は require-tests.mjs の readPr / readFiles):
 *   PR の現在値      — `--pr <path>`: `gh pr view --json title,body,labels,author` の出力 JSON (必須)。
 *                      event payload ではなく実行時点の PR を読む (#632)
 *   変更ファイル一覧 — 1 行 1 パス。`--files <path>` (`-` または省略で stdin)
 *
 * exit 0 = pass / 1 = 画像なし / 2 = 入力エラー
 */

import { appendFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { escapeAnnotation, exemptionReason, isTestFile, readFiles, readPr } from './require-tests.mjs';

/** 逃げ道のラベル名。CONTRIBUTING.md / PR テンプレートと揃える。 */
export const NO_VISUAL_LABEL = 'no-visual-change';
/** 画像を載せる PR 本文の節 (案内のみ。判定は本文のどこにあってもよい)。PR テンプレートと揃える。 */
export const EVIDENCE_HEADING = '見た目の証跡';

const VISUAL_PATTERNS = [
  // Vite のページエントリ (editor / verify / author の index.html)
  /^packages\/(editor|verify|author)\/[^/]+\.html$/,
  /^packages\/(editor|verify|author)\/src\/.+\.css$/,
  /^packages\/editor\/src\/ui\/(components|dialogs)\//,
  // 作問画面 (/author。#807 で packages/author へ移った)。ui/ は画面の部品、AuthorPage.ts は画面の骨組みを組む
  /^packages\/author\/src\/(ui\/|AuthorPage\.ts$)/,
  // アプリが共有する CSS 部品と、画面に出る部品 (#928 / #1339。以前は editor の src/styles と ui/、検証 Web の ui/ にあった)
  /^packages\/app-ui\/styles\/.+\.css$/,
  /^packages\/app-ui\/src\/(modal|dialogA11y|aboutDialog|betaNotice|tabDragReorder)\.ts$/,
  // verify の UI 部品は ui 直下に平置き (controllers/ は状態管理なので含めない)
  /^packages\/verify\/src\/ui\/[^/]+\.ts$/,
  /^packages\/verify\/src\/charts\//,
];
/** ui 直下でも DOM を描かない配線 (起動・状態の束ね / ファイル選択)。 */
const NON_VISUAL_FILES = ['packages/verify/src/ui/AppController.ts', 'packages/verify/src/ui/fileInput.ts'];

/** 変更ファイルが見た目に効くパスか (テストは数えない)。 */
export function isVisualFile(file) {
  if (isTestFile(file) || NON_VISUAL_FILES.includes(file)) return false;
  return VISUAL_PATTERNS.some((pattern) => pattern.test(file));
}

/**
 * フェンス付きコードブロック (``` / ~~~。閉じるフェンスは同じ文字で開きと同じ長さ以上) を取り除く。
 * 閉じていないフェンスは本文の終わりまで続く (GitHub の描画と同じ)。
 */
function stripFencedCode(text) {
  const kept = [];
  let fence = null;
  for (const line of text.split('\n')) {
    if (fence) {
      const close = /^ {0,3}(`{3,}|~{3,})\s*$/.exec(line);
      if (close && close[1][0] === fence[0] && close[1].length >= fence.length) fence = null;
      continue;
    }
    const open = /^ {0,3}(`{3,}|~{3,})/.exec(line);
    if (open) {
      fence = open[1];
      continue;
    }
    kept.push(line);
  }
  return kept.join('\n');
}

/**
 * 人が読む本文だけを残す。HTML コメント・フェンス付きコードブロック・インラインコードの中は除く
 * (PR テンプレートの説明コメントや、書き方の例として置いた記法を数えないため)。
 */
function visibleBody(body) {
  const withoutComments = body.replace(/\r\n?/g, '\n').replace(/<!--[\s\S]*?(-->|$)/g, '');
  return stripFencedCode(withoutComments).replace(/(`+)[\s\S]*?\1/g, '');
}

/** PR 本文に画像があるか。数えない範囲は visibleBody。 */
export function hasImage(body = '') {
  const visible = visibleBody(body);
  return (
    /!\[[^\]]*\]\(\s*<?[^\s)>]+/.test(visible) || /<img\b[^>]*\bsrc\s*=\s*("[^"]+"|'[^']+'|[^\s"'>]+)/i.test(visible)
  );
}

/** 画像を指す URL か (画像の拡張子で終わるパス、または Gyazo の画像の配信元)。 */
function isImageUrl(url) {
  let parsed;
  try {
    parsed = new URL(url, 'https://relative.invalid/');
  } catch {
    return false;
  }
  return parsed.hostname === 'i.gyazo.com' || /\.(png|jpe?g|gif|webp|avif|svg)$/i.test(parsed.pathname);
}

/**
 * 画像記法になっていない (`!` の無い) リンクのうち、画像を指すものを本文の順に返す (#1115)。
 * 判定には使わない (リンクは画像として数えない)。失敗文で名指しして、`!` の付け忘れに気付かせるため。
 * 数えない範囲は hasImage と同じ。
 */
export function findImageLinks(body = '') {
  const links = [];
  const link = /(?<!!)\[[^\]\n]*\]\(\s*(<[^>\n]*>|[^\s)]+)(?:\s+(?:"[^"\n]*"|'[^'\n]*'))?\s*\)/g;
  for (const match of visibleBody(body).matchAll(link)) {
    if (isImageUrl(match[1].replace(/^<|>$/g, ''))) links.push(match[0]);
  }
  return links;
}

/**
 * ゲートの判定 (純関数)。
 *
 * @param {{ files: string[], title?: string, labels?: string[], body?: string, author?: string }} pr
 * @returns {{ ok: boolean, verdict: 'exempt' | 'no-visual-files' | 'waived' | 'has-image' | 'missing-image',
 *             detail: string, visualFiles: string[], imageLinks?: string[] }}
 *   imageLinks は missing-image のときだけ載る (findImageLinks。失敗文の案内に使う)
 */
export function evaluate({ files, title = '', labels = [], body = '', author = '' }) {
  const visualFiles = files.filter(isVisualFile);
  const result = (ok, verdict, detail) => ({ ok, verdict, detail, visualFiles });

  const exempt = exemptionReason({ title, author, gatedFiles: visualFiles });
  if (exempt) return result(true, 'exempt', `対象外: ${exempt}`);
  if (visualFiles.length === 0) return result(true, 'no-visual-files', '見た目に効くパスの変更なし');
  if (labels.includes(NO_VISUAL_LABEL)) return result(true, 'waived', `ラベル ${NO_VISUAL_LABEL} あり`);
  if (hasImage(body)) return result(true, 'has-image', 'PR 本文に画像あり');
  return {
    ...result(false, 'missing-image', '見た目に効くパスを変更しているが、PR 本文に画像が無い'),
    imageLinks: findImageLinks(body),
  };
}

/** 中身にバッククォートがあっても 1 つのインラインコードに収める (中の最長の連続より長いフェンスで囲む)。 */
function codeSpan(text) {
  const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length));
  const fence = '`'.repeat(longest + 1);
  return longest === 0 ? `${fence}${text}${fence}` : `${fence} ${text} ${fence}`;
}

/** 画像記法になっていない画像へのリンクの節。無ければ空 (#1115)。 */
function imageLinksSection(imageLinks = []) {
  if (imageLinks.length === 0) return [];
  return [
    '### 画像記法になっていないリンク',
    '',
    '本文に画像を指すリンクがあるが、先頭に `!` が無いので画像として数えていない:',
    '',
    ...imageLinks.map((link) => `- ${codeSpan(link)}`),
    '',
    '画像として載せるなら、それぞれの先頭に `!` を足す (`[alt](url)` → `![alt](url)`)。',
    '',
  ];
}

/** fail 時に人間へ見せる説明 (Markdown)。 */
export function formatFailure(outcome) {
  const list = outcome.visualFiles.map((f) => `- \`${f}\``).join('\n');
  return [
    '## 見た目の証跡ゲート: PR 本文に画像がありません',
    '',
    `${outcome.detail}。`,
    '',
    '見た目に効くパスに当たった変更:',
    '',
    list,
    '',
    ...imageLinksSection(outcome.imageLinks),
    '### 直し方',
    '',
    `- 見た目が変わるなら、PR 本文の「${EVIDENCE_HEADING}」節に before / after の画像を載せる`,
    '  (`![alt](url)` か `<img src="...">`)。素材は `npm run shots -w @typedcode/e2e` で撮れる。',
    '  アップロードの手順は repo-standards プラグインの gyazo-capture スキル',
    `- 見た目が変わらない変更 (ロジック・data-* の追加など) なら、PR にラベル \`${NO_VISUAL_LABEL}\` を付ける。`,
    '  ラベル・本文の編集でこのチェックは再実行される',
    '- タイトルの型 (`docs` / `ci` / `chore`) では免除されない (型の免除は見た目に効くパスを含まない PR だけ)',
    '',
    '判定は PR 本文だけを見る (コメントの画像は数えない。squash merge 後に残るのは本文)。',
    'HTML コメント・コードブロック・インラインコードの中の画像も数えない。根拠は ADR-0036',
  ].join('\n');
}

function main() {
  let outcome;
  try {
    const argv = process.argv.slice(2);
    outcome = evaluate({ ...readPr(argv), files: readFiles(argv) });
  } catch (error) {
    console.error(`require-visual-evidence: 入力エラー: ${error instanceof Error ? error.message : error}`);
    process.exitCode = 2;
    return;
  }

  if (outcome.ok) {
    console.log(`require-visual-evidence: OK (${outcome.detail})`);
    return;
  }

  const message = formatFailure(outcome);
  console.log(message);
  console.log(`::error title=PR 本文に画像がありません::${escapeAnnotation(message)}`);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${message}\n`);
  process.exitCode = 1;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main();
