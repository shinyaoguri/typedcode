/** テスト用の `.seb` (圧縮していない XML) を作る。数は `<integer>`、配列とオブジェクトは入れ子にする */
export type SebInput = boolean | number | string | readonly SebInput[] | { readonly [key: string]: SebInput };

function node(value: SebInput): string {
  if (typeof value === 'boolean') return value ? '<true/>' : '<false/>';
  if (typeof value === 'number') return `<integer>${value}</integer>`;
  if (typeof value === 'string') return `<string>${value.replaceAll('&', '&amp;').replaceAll('<', '&lt;')}</string>`;
  if (Array.isArray(value)) return `<array>${value.map(node).join('')}</array>`;
  const entries = Object.entries(value).map(([key, item]) => `<key>${key}</key>${node(item)}`);
  return `<dict>${entries.join('')}</dict>`;
}

export function sebText(settings: { readonly [key: string]: SebInput }): string {
  return `<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0">${node(settings)}</plist>\n`;
}

/** Moodle の小テストから配られる形 (#1070): 開始 URL は Moodle で、`sendBrowserExamKey` は true になる */
export const MOODLE_SETTINGS = {
  startURL: 'https://moodle.example.ac.jp/mod/quiz/view.php?id=1',
  sendBrowserExamKey: true,
  browserWindowWebView: 3,
  allowUploads: true,
} as const;
