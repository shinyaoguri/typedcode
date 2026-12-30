/** 使い方のページ (`/help/`) の節と、そこへのリンク。エディタ本体も読むので、文 (`content/`) はここから読まない */

/** 節の id (URL の `#` の後ろ)。教材などから直接リンクされるので、名前を変えない */
export const HELP_SECTIONS = ['run', 'files', 'save', 'submit'] as const;
export type HelpSection = (typeof HELP_SECTIONS)[number];

/** 末尾の `/` は要る (dev サーバは `/help` をエディタの未知のパスとして扱う) */
export const HELP_PATH = '/help/';

export function helpHref(section?: HelpSection): string {
  return section ? `${HELP_PATH}#${section}` : HELP_PATH;
}
