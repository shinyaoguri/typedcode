/**
 * 試験定義の変換結果から配布物 (`.tcexam` / `.tcclass`) の 1 ファイルを作る (#797 / ADR-0051)。DOM に触れない。
 *
 * 種類 (`kind`) で生成器を選ぶだけで、生成器 (`createExamBundlePackage` / `buildClassPackage`) は変えない。
 * - `exam`: 署名鍵と監督コードで封印・署名した `.tcexam`。鍵と監督コードは呼び出し側 (配布のビューの入力欄) から
 *   受け取り、ここでもどこにも保存しない (ADR-0051 D7)。どの形式で書くかは `format` が決める (`CREATE_EXAM_PACKAGE`。
 *   省略は legacy。新仕様 = `exam-package@2` (#1144) は公開鍵を同梱しない)
 * - `class`: 封印も署名もしない `.tcclass` (examId を classId に使う)。方針 (#645) は試験定義で選んだプリセット
 *   (「教室で実施」/「持ち帰り」) を `CLASS_POLICY_PRESETS` の値で書く。選んでいなければ書き出さない (黙って既定を当てない)。
 *   入力の条件・実施のしかた・区分は、試験定義に書かれたものを `exportConditions` が読む (ADR-1445)
 *   SEB の指定 (#1051) があれば `tcclass/4`、無くて教材 (#1256) があれば `tcclass/2`、どれも無ければ今までどおりの `tcclass/1`
 * - 教材は `exam` には入れない: 渡されたら書き出さずに throw する (黙って落とした `.tcexam` を作らない。画面は先に
 *   `materials-in-exam` で止める)
 */

import {
  CLASS_POLICY_PRESETS,
  type ClassMaterialInput,
  type ClassPolicyPreset,
  type TypingAssistSetting,
  type ExamBundleProblem,
  type ExamPackageSigner,
  type typingProofV2,
} from '@typedcode/shared';
import { buildClassPackage } from './classPackageAuthoring.js';
import {
  CAN_EMBED_PUBLIC_KEY,
  CAN_SET_INPUT_CONDITIONS,
  LEGACY_PACKAGE_FORMAT,
  type ExamPackageFormat,
} from './config/packageSpec.js';
import {
  type CreatedExamPackage,
  type CreatedExamPackageV2,
  type CreateExamBundleParams,
  createExamBundlePackage,
  createExamBundlePackageV2,
  importAuthoritySigner,
} from './examPackageAuthoring.js';
import { parseVariant, toClassAssist, toPackageInput, UNSPECIFIED_INPUT } from './inputConditions.js';
import type { ExamDefinition } from './workspace/definitions.js';

/**
 * オープンな締切 (ADR-0013: スケジュールは Moodle 管理)。manifest 仕様上 deadline は必須。
 * `packages/workers/scripts/make-exam-package.mjs` の `OPEN_DEADLINE` (既定 deadline) と同値に保つこと。
 */
export const OPEN_DEADLINE = '2999-12-31T23:59:59.999Z';

/** `.tcexam` を作るのに要る秘密 (保存しない)。 */
export interface ExamSecrets {
  readonly keyId: string;
  /** 出題者の私的 JWK (JSON 文字列) */
  readonly jwk: string;
  /** legacy の `.tcexam` だけに効く。新仕様は公開鍵を同梱しない (`CAN_EMBED_PUBLIC_KEY`) ので無視する */
  readonly embedPublicKey: boolean;
  /** 監督コードの欄の値。監督コードを省く試験 (`omitsProctorCode`) では使わない */
  readonly proctorToken: string;
}

/** 試験の配布物の条件 (#1321) */
export interface ExamConditions {
  readonly input: typingProofV2.ExamPackageInputV2 | null;
  /** 同じ examId で配布物を分けるときの名前。分けないなら null */
  readonly variant: string | null;
}

/** `createDistribution` に渡す、試験定義から決まる分 */
export interface ExportConditions {
  /** 授業の実施のしかた (#645) */
  readonly classPolicy?: ClassPolicyPreset;
  /** 入力の補助の指定 (#1315)。授業の配布物にだけ入れる (試験は `conditions` で渡す) */
  readonly classAssist?: TypingAssistSetting;
  /** 入力条件と `variant` (#1321)。`exam-package@2` の試験にだけ入れる */
  readonly conditions?: ExamConditions;
}

/** 試験定義の条件のせいで書き出せない理由。`no-policy` = 授業の実施のしかたを選んでいない、`invalid-variant` = 使えない区分 */
export type ConditionProblem = 'no-policy' | 'invalid-variant';

/**
 * 試験定義に書かれた条件 (ADR-1445) を、種類と形式に合わせて `createDistribution` の引数にする。種類に合わない条件
 * (授業の貼り付けの条件・区分、試験の実施のしかた) と、条件を持てない形式 (legacy) の試験の条件は使わない
 */
export function exportConditions(
  { kind, input = UNSPECIFIED_INPUT, classPolicy, variant = '' }: ExamDefinition,
  format: ExamPackageFormat
):
  | { readonly ok: true; readonly options: ExportConditions }
  | { readonly ok: false; readonly reason: ConditionProblem } {
  if (kind === 'class') {
    if (!classPolicy) return { ok: false, reason: 'no-policy' };
    const classAssist = toClassAssist(input);
    return { ok: true, options: { classPolicy, ...(classAssist ? { classAssist } : {}) } };
  }
  if (!CAN_SET_INPUT_CONDITIONS[format]) return { ok: true, options: {} };
  const parsed = parseVariant(variant);
  if (!parsed.ok) return { ok: false, reason: 'invalid-variant' };
  return { ok: true, options: { conditions: { input: toPackageInput(input), variant: parsed.variant } } };
}

/** 監督コードを省いて書き出すか (ADR-1624)。監督コードなしを持てない形式 (legacy) では、試験定義の指定を使わずにコードを求める */
export function omitsProctorCode({ kind, proctorCode }: ExamDefinition, format: ExamPackageFormat): boolean {
  return kind === 'exam' && CAN_SET_INPUT_CONDITIONS[format] && proctorCode === false;
}

type CreatedPackage = CreatedExamPackage | CreatedExamPackageV2;

/** 形式ごとの生成器 (形式を足して書き忘れると型検査で落ちる) */
const CREATE_EXAM_PACKAGE: Readonly<
  Record<ExamPackageFormat, (params: CreateExamBundleParams, signer: ExamPackageSigner) => Promise<CreatedPackage>>
> = {
  legacy: createExamBundlePackage,
  'exam-package@2': createExamBundlePackageV2,
};

export type Distribution =
  | {
      readonly kind: 'exam';
      readonly filename: string;
      readonly content: string;
      readonly created: CreatedPackage;
    }
  | { readonly kind: 'class'; readonly filename: string; readonly content: string };

/**
 * 配布物を作る。`exam` は `secrets` が、`class` は `classPolicy` が要る (無ければ throw)。`now` は releaseTime に使う。
 * @throws 鍵・方針が無い・鍵が読めない・`exam` に教材がある・試験定義が `.seb` を指すのに Config Key が無い・条件を持てない形式に条件を渡した・生成器の検証に通らないとき (生成器の例外をそのまま投げる)
 */
export async function createDistribution(
  exam: ExamDefinition,
  problems: ExamBundleProblem[],
  options: ExportConditions & {
    secrets?: ExamSecrets;
    now: Date;
    format?: ExamPackageFormat;
    /** 教材 (#1256)。授業の配布物にだけ入れる */
    materials?: readonly ClassMaterialInput[];
    /** 試験定義の `seb` が指す `.seb` の Config Key (#1605)。`exam-package@2` の試験と、授業の配布物 (#1051) に入れる */
    sebConfigKey?: string | null;
  }
): Promise<Distribution> {
  const materials = options.materials ?? [];
  // SEB を持てない形式 (legacy の試験) では、入力の条件と同じく試験定義の指定を使わない
  const format = options.format ?? LEGACY_PACKAGE_FORMAT;
  const carriesSeb = exam.kind === 'class' || CAN_SET_INPUT_CONDITIONS[format];
  const sebConfigKey = carriesSeb ? (options.sebConfigKey ?? null) : null;
  if (carriesSeb && exam.seb !== undefined && sebConfigKey === null) {
    throw new Error('The Config Key of the SEB settings file is required for this distribution');
  }
  const seb = sebConfigKey === null ? null : { configKeys: [sebConfigKey] };
  if (exam.kind === 'class') {
    const preset = options.classPolicy;
    if (!preset) throw new Error('A policy (classroom or take-home) is required for a class package');
    const policy = CLASS_POLICY_PRESETS[preset];
    const content = buildClassPackage({
      classId: exam.examId,
      problems,
      languages: exam.languages,
      policy,
      ...(options.classAssist ? { assist: options.classAssist } : {}),
      ...(seb ? { seb } : {}),
      ...(materials.length > 0 ? { materials } : {}),
    });
    return { kind: 'class', filename: `${exam.examId}.tcclass`, content: `${content}\n` };
  }
  if (materials.length > 0) throw new Error('An exam package (.tcexam) cannot carry materials');
  const secrets = options.secrets;
  if (!secrets) throw new Error('A signing key and a proctor code are required for an exam package');
  const { input, variant } = options.conditions ?? { input: null, variant: null };
  if ((input || variant !== null) && !CAN_SET_INPUT_CONDITIONS[format]) {
    throw new Error(`${format} cannot carry input conditions or a variant`);
  }
  const signer = await importAuthoritySigner(secrets.jwk, secrets.keyId, {
    embedPublicKey: CAN_EMBED_PUBLIC_KEY[format] && secrets.embedPublicKey,
  });
  const params = {
    examId: exam.examId,
    problems,
    languages: exam.languages,
    releaseTime: options.now.toISOString(),
    deadline: OPEN_DEADLINE,
    proctorToken: omitsProctorCode(exam, format) ? null : secrets.proctorToken,
    input,
    variant,
    seb,
  };
  const created = await CREATE_EXAM_PACKAGE[format](params, signer);
  return {
    kind: 'exam',
    // variant を分けた配布物は、受験者に渡すファイルを取り違えないように名前も分ける
    filename: `${exam.examId}${variant === null ? '' : `-${variant}`}.tcexam`,
    content: `${JSON.stringify(created.manifest, null, 2)}\n`,
    created,
  };
}
