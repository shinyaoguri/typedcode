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
 * a11y-axe.spec.ts も en に固定している。セレクタは title などの文言に依存させない (id か data-* で指す。#739)。
 */

export interface KnownA11yViolation {
  rule: string;
  target: string;
  screens: readonly ScreenId[];
  issue: number | null;
}

// color-contrast (WCAG 1.4.3) は #737 で文字色を直し、既知違反は無い。
// #737 の決定では、ダイアログの背後で暗くなった要素を「操作できない UI 部品」として 1.4.3 の例外にし、ここへ理由付きで
// 残すとしていた。直す前の測定でも、ダイアログを開いた画面 (class / assignment のウェルカムなど) のステータスバーは
// axe が減光されていない地 (機能色そのもの) で測っており、文字色を直したら違反が出なくなったので、例外として残す行は無い。
// ダイアログの背後の要素で color-contrast が新たに出たら、その例外 (減光は意図したもの) に当たるかを確かめてから足す。
export const KNOWN_A11Y_VIOLATIONS: readonly KnownA11yViolation[] = [
  // ターミナルのパネルを開くと、ステータスバーの実行系の表示 (not-ready の `Clang`) が color-contrast に掛かる。
  // パネルを閉じた起動直後の画面では出ない。巡回でパネルを開くのは引数のダイアログ (#712) が最初で、
  // ダイアログを開く前 (パネルを開いただけ) の画面でも同じく出るので、ダイアログの違反ではない既存の不具合 (#971 の `.runtime-state-indicator.not-ready`)
  {
    rule: 'color-contrast',
    target: '#runtime-state-indicator',
    screens: ['casual-run-args', 'casual-run-files'],
    issue: 971,
  },
  // 結果カードのバッジ (`.result-card-badge`) の文字色の、既存の不具合 (#971 の受け入れ条件にある)。カードの列までスクロールした
  // 状態でだけ axe が測るので、原本を渡すボタンを押した後の画面 (#1258) で初めて巡回に掛かった
  ...[
    '#recorded-operations-badge',
    '#typing-badge',
    '#chain-badge',
    '#posw-badge',
    '#anchoring-badge',
    '#class-materials-badge',
  ].map((target) => ({ rule: 'color-contrast', target, screens: ['verify-class-materials'] as const, issue: 971 })),
];
