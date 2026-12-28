/**
 * 共有する部品 (`modal`・`aboutDialog`・`fileTree`) が自分で出すアイコン (#1446 / #1556)。値は `<i>` に付けるクラス。
 *
 * クラスの名前は、分けて組み立てずに完全な文字列で書く (`src/__tests__/codicons.test.ts` が実物の一覧と照合する)。
 */
const SHARED_ICONS = {
  info: 'codicon codicon-info',
  close: 'codicon codicon-close',
  github: 'codicon codicon-github',
  licenses: 'codicon codicon-law',
  /** 開いているフォルダと、閉じているフォルダの印 */
  expanded: 'codicon codicon-chevron-down',
  collapsed: 'codicon codicon-chevron-right',
} as const;

export function sharedIcon(name: keyof typeof SHARED_ICONS): string {
  return SHARED_ICONS[name];
}
