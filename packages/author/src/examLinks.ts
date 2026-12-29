/**
 * 書き出した試験を開くリンク (#1603 / ADR-1603)。封印されたままの試験ファイルを、エディタの `/exam` の URL の `#` の後ろに入れる。
 * 監督コードは入れない。
 */

import { encodeExamLinkHash } from '@typedcode/shared';
import type { CreatedExamPackage, CreatedExamPackageV2 } from './examPackageAuthoring.js';

/** 開く場所。`seb` は Safe Exam Browser 用の入口 (`/seb/exam`。ADR-0064) */
export type ExamLinkTarget = 'browser' | 'seb';

export type ExamLinks =
  | { readonly status: 'ready'; readonly urls: Readonly<Partial<Record<ExamLinkTarget, string>>> }
  /** 試験が大きく、リンクに入らない。ファイルで配る */
  | { readonly status: 'too-long' }
  /** エディタが `/exam` で開かない形式 (legacy) */
  | { readonly status: 'unsupported' };

/** `editorOrigin` は末尾に `/` を付けない。SEB を指定した試験には、SEB 用のリンクだけを作る */
export async function createExamLinks(
  manifest: (CreatedExamPackage | CreatedExamPackageV2)['manifest'],
  editorOrigin: string
): Promise<ExamLinks> {
  if (!('kind' in manifest)) return { status: 'unsupported' };
  const hash = await encodeExamLinkHash(JSON.stringify(manifest));
  if (hash === null) return { status: 'too-long' };
  const seb = `${editorOrigin}/seb/exam${hash}`;
  return { status: 'ready', urls: manifest.seb === null ? { browser: `${editorOrigin}/exam${hash}`, seb } : { seb } };
}
