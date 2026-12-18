/**
 * 一緒にコンパイルするファイル (#713) の名前の検査で実行を断ったときの通知の文言。
 *
 * 通知 (`showNotification`) は 1 行の短い表示なので、タブの名前は長ければ切り詰める (名前は利用者が付けたもので、
 * どこまでも長くなりうる)。理由のコードごとの文言は `programSources.issues` (翻訳) が持つ。
 */

import { MAX_PROGRAM_SOURCES, type ProgramSourceIssue } from '@typedcode/code-runtime/program-sources';
import { t } from '../i18n/index.js';

/** 通知に出す名前の長さの上限 (コードポイントの数。超えたら末尾を `…` にする) */
export const MAX_NOTIFIED_NAME_LENGTH = 40;

/** 名前を通知に出せる長さに切り詰める (サロゲートペアを割らない) */
export function shortenNameForNotice(name: string): string {
  const chars = Array.from(name);
  return chars.length > MAX_NOTIFIED_NAME_LENGTH ? `${chars.slice(0, MAX_NOTIFIED_NAME_LENGTH - 1).join('')}…` : name;
}

/** 断った理由 1 つの通知の文言 */
export function programSourcesIssueMessage(issue: ProgramSourceIssue): string {
  return t(`programSources.issues.${issue.code}`, {
    name: shortenNameForNotice(issue.path ?? ''),
    max: MAX_PROGRAM_SOURCES,
  });
}
