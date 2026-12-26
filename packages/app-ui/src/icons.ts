/**
 * 共有する部品 (`modal`・`aboutDialog`・`fileTree`) が自分で出すアイコンの組 (#1446)。
 *
 * 既定は Font Awesome (editor)。作問画面と検証 Web は、起動時に一度だけ `useCodicons()` を呼んで VS Code の Codicons に替える。
 * どちらの組も、アプリの CSS が読むもの (`styles/icons/_font-awesome.css` / `_codicons.css`) とそろえる。
 *
 * クラスの名前は、分けて組み立てずに完全な文字列で書く (`src/__tests__/codicons.test.ts` が実物の一覧と照合する)。
 */

/** 部品が自分で選ぶアイコン。値は `<i>` に付けるクラス */
interface SharedIcons {
  info: string;
  close: string;
  github: string;
  licenses: string;
  /** 開いているフォルダと、閉じているフォルダの印 */
  expanded: string;
  collapsed: string;
}

const FONT_AWESOME: SharedIcons = {
  info: 'fas fa-info-circle',
  close: 'fas fa-times',
  github: 'fab fa-github',
  licenses: 'fas fa-scale-balanced',
  expanded: 'fas fa-chevron-down',
  collapsed: 'fas fa-chevron-right',
};

const CODICONS: SharedIcons = {
  info: 'codicon codicon-info',
  close: 'codicon codicon-close',
  github: 'codicon codicon-github',
  licenses: 'codicon codicon-law',
  expanded: 'codicon codicon-chevron-down',
  collapsed: 'codicon codicon-chevron-right',
};

let icons = FONT_AWESOME;

/** 共有する部品のアイコンを Codicons にする。画面を描く前に呼ぶ */
export function useCodicons(): void {
  icons = CODICONS;
}

export function sharedIcon(name: keyof SharedIcons): string {
  return icons[name];
}

/** 呼び出し側が渡すアイコン。`fa-` で始まる名前は Font Awesome の solid (editor)、ほかはクラスをそのまま使う */
export function iconClass(icon: string): string {
  return icon.startsWith('fa-') ? `fas ${icon}` : icon;
}
