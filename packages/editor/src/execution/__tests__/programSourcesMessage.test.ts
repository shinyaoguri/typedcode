/**
 * 一緒にコンパイルするファイル (#713) の名前で実行を断ったときの通知の文言のテスト。
 * 理由のコードごとに文言があり、名前と上限が埋まり、長い名前は切り詰めること。
 */

import { afterEach, describe, expect, it } from 'vitest';
import { MAX_PROGRAM_SOURCES, PROGRAM_SOURCE_ISSUE_CODES } from '@typedcode/code-runtime/program-sources';
import { getI18n } from '../../i18n/index.js';
import {
  MAX_NOTIFIED_NAME_LENGTH,
  programSourcesIssueMessage,
  shortenNameForNotice,
} from '../programSourcesMessage.js';

describe('programSourcesIssueMessage (#713)', () => {
  afterEach(() => {
    getI18n().setLocale('ja');
  });

  it.each(['ja', 'en'] as const)('has a translated message for every issue code in %s', (locale) => {
    getI18n().setLocale(locale);
    for (const code of PROGRAM_SOURCE_ISSUE_CODES) {
      const message = programSourcesIssueMessage({ code, path: 'add.c' });
      expect(message, code).not.toContain('programSources.issues');
      expect(message, code).not.toContain('${');
    }
  });

  it('names the file that was refused', () => {
    expect(programSourcesIssueMessage({ code: 'input-conflict', path: 'data.c' })).toContain('data.c');
  });

  it('tells the limit including the entry file when there are too many files', () => {
    expect(programSourcesIssueMessage({ code: 'too-many-files' })).toContain(String(MAX_PROGRAM_SOURCES));
  });

  it('shortens a long name without splitting a surrogate pair', () => {
    const long = '😀'.repeat(MAX_NOTIFIED_NAME_LENGTH + 5);
    const short = shortenNameForNotice(long);
    expect(Array.from(short)).toHaveLength(MAX_NOTIFIED_NAME_LENGTH);
    expect(short.endsWith('…')).toBe(true);
    expect(short.startsWith('😀'.repeat(MAX_NOTIFIED_NAME_LENGTH - 1))).toBe(true);
    expect(shortenNameForNotice('a'.repeat(MAX_NOTIFIED_NAME_LENGTH))).toBe('a'.repeat(MAX_NOTIFIED_NAME_LENGTH));
  });
});
