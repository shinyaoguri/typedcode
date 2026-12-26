/**
 * 試験定義の「入力の条件」(ADR-1445。`workspace/definitions.ts` が読み書きする) を、`exam-package@2` の `input`
 * (#1321 / ADR-1017)・`.tcclass` の `assist` (#1315 / ADR-1315) と案内にする。DOM に触れない。
 *
 * - `input` の形と検査は shared (`specs/typingProofV2/examPackage.ts`) が正本。ここは選択を写すだけ
 * - 既定はどちらも「指定しない」で、そのときは `input: null` (今と同じ動作) になる
 */

import type { typingProofV2, TypingAssistSetting } from '@typedcode/shared';

type ExamPackageInput = typingProofV2.ExamPackageInputV2;
type Assist = typingProofV2.ExamPackageAssistV2;

/** 選んだ条件。`unspecified` は「指定しない」 */
export interface InputConditionChoice {
  readonly externalText: 'unspecified' | 'allow' | 'deny';
  /** 補助を使えるか。指定しないなら `unspecified` */
  readonly assist: 'unspecified' | Assist;
}

/** 何も指定しない */
export const UNSPECIFIED_INPUT: InputConditionChoice = { externalText: 'unspecified', assist: 'unspecified' };

export function isUnspecified({ externalText, assist }: InputConditionChoice): boolean {
  return externalText === 'unspecified' && assist === 'unspecified';
}

/** 署名の対象に入れる値。何も指定していなければ null (両方 null の組は形式が拒む) */
export function toPackageInput(choice: InputConditionChoice): ExamPackageInput | null {
  const externalText = choice.externalText === 'unspecified' ? null : choice.externalText;
  const assist = choice.assist === 'unspecified' ? null : { ...choice.assist };
  return externalText === null && assist === null ? null : { externalText, assist };
}

/**
 * 授業の配布物に入れる補助の指定。何も切らない選択では無し (指定の無い配布物と同じバイト列にして、古い editor でも開ける
 * ようにする)
 */
export function toClassAssist({ assist }: Pick<InputConditionChoice, 'assist'>): TypingAssistSetting | undefined {
  return assist !== 'unspecified' && Object.values(assist).includes(false) ? { ...assist } : undefined;
}

/** 選択に応じて出す案内 */
export interface InputConditionNotes {
  /** 貼り付けを禁じたか補助を切った: 使えない受験者には `variant` を分けた配布物を渡す (ADR-1017 の決定 6) */
  readonly accommodation: boolean;
  /**
   * 貼り付けの条件を指定していない: SEB で受ける試験でも別に指定する (決定 7)。この画面は SEB を指定したかをまだ
   * 知れない (#1051) ので、「SEB だけを指定した試験」を漏らさないように、指定していない間は常に出す
   */
  readonly sebSeparate: boolean;
}

export function inputConditionNotes(input: ExamPackageInput | null): InputConditionNotes {
  const assistOff = input?.assist ? Object.values(input.assist).includes(false) : false;
  return {
    accommodation: input?.externalText === 'deny' || assistOff,
    sebSeparate: (input?.externalText ?? null) === null,
  };
}

/** `variant` に書ける文字。作業スペースの URL と配布物のファイル名に入るので、どちらでもそのまま使えるものに絞る */
const VARIANT = /^[A-Za-z0-9_-]{1,32}$/;

/** `variant` の欄を読む。空なら null (分けない)、書けない文字があれば `invalid` */
export function parseVariant(raw: string): { ok: true; variant: string | null } | { ok: false } {
  const text = raw.trim();
  if (text === '') return { ok: true, variant: null };
  return VARIANT.test(text) ? { ok: true, variant: text } : { ok: false };
}
