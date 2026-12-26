import type { ScreenId } from './uiTour.js';

/**
 * axe の既知違反の基準 (#728)。`helpers/a11y.ts` がこれと突き合わせ、ここに無い違反が出たら落とす。
 *
 * - 1 行 = 「rule id + 対象 (axe が返す CSS セレクタ)」と、それが出てよい画面 (`screens`)。
 *   同じ違反でも、載せていない画面で出たら新しい違反として落ちる
 * - `issue` は直す Issue の番号。起票前のものは null (番号が決まったら埋める)。直したら行ごと消す
 *   (消し忘れても落ちず、テストの annotation `a11y-resolved` と出力で知らせる)
 * - 違反を増やして緑にするための rule の無効化・impact での足切りはしない。足すのは「既知の製品の不具合」で、
 *   Issue に紐づけられるものだけ
 * - 作り直しの手順は packages/e2e/README.md の「a11y・i18n・レイアウトの検査」
 *
 * 基準は外部への通信を止めた状態 (helpers/uiTour.ts の walkTour) と表示言語 en で取ったもの。
 * a11y-axe.spec.ts も en に固定している。明暗のテーマは分けず、どちらで出てもよい違反だけを載せる (#971)。セレクタは title などの文言に依存させない (id か data-* で指す。#739)。
 */

export interface KnownA11yViolation {
  rule: string;
  target: string;
  screens: readonly ScreenId[];
  issue: number | null;
}

// color-contrast (WCAG 1.4.3) は #737 と #971 (暗いテーマと、ターミナルを開いた画面) で文字色を直し、既知違反は無い。
// #737 の決定では、ダイアログの背後で暗くなった要素を「操作できない UI 部品」として 1.4.3 の例外にし、ここへ理由付きで
// 残すとしていた。直す前の測定でも、ダイアログを開いた画面 (class / assignment のウェルカムなど) のステータスバーは
// axe が減光されていない地 (機能色そのもの) で測っており、文字色を直したら違反が出なくなったので、例外として残す行は無い。
// ダイアログの背後の要素で color-contrast が新たに出たら、その例外 (減光は意図したもの) に当たるかを確かめてから足す。
export const KNOWN_A11Y_VIOLATIONS: readonly KnownA11yViolation[] = [
  // 作問画面のファイルのタブは、role="tab" の中に閉じるボタンを持つ (#796 から。#1444 で作問画面を巡回に足して見つかった。未起票)
  {
    rule: 'nested-interactive',
    target: '.editor-tab',
    screens: ['author-workspace', 'author-checks', 'author-findings', 'author-exam-settings', 'author-export'],
    issue: 1488,
  },
];
