/**
 * 読むのをやめた仕様で記録したまま保存に残ったタブ (#1403)。
 *
 * `typing-proof@1` は beta にだけ出た仕様で、editor はもう書かず、検証器も「対応していない版」とする。続きを同じ仕様で
 * 記録することも、別の仕様の記録へ読み替えることもできないので、書いたコードだけを `unprovenContents` に残して知らせ、
 * タブは新しい記録で空から始める (`TabManager.restartRetiredTab`)。知らない仕様のタブは対象にしない: 今までどおり
 * 復元に失敗させ、保存した内容に触れない (新しい editor が書いたものを、古い editor が作り直さない)。
 */

const RETIRED_TAB_SPEC = 'typing-proof@1';

/** 保存されていたタブの記録の仕様が、読むのをやめたものか */
export function isRetiredTabSpec(savedSpec: string | undefined): boolean {
  return savedSpec === RETIRED_TAB_SPEC;
}
