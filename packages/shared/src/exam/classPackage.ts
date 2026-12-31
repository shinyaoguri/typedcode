/**
 * class モードの平文配布パッケージ (`*.tcclass`) の codec (ADR-0014, tier ①)。
 *
 * 役割: 授業モードの**未封印・非署名**な問題配布の単一真実源。authoring (`encodeClassPackage`)
 * と editor (`parseClassPackage`) が同じ符号化を共有する。`bundle` は exam と同一の `ExamBundle`
 * (`tcexam-exam/1`) なので、構造検証は examBundle.ts の `parseExamBundle` を再利用する。
 *
 * 不変条件:
 * - **暗号コードを一切持たない** (KDF/AES/署名は exam だけの責務)。class は問題が公開前提で、
 *   真正性は tier ①「自己申告」— proof の `mode:'class'` と starter 注入の problemId に委ねる。
 * - **後方互換**: schema/構造が不正なものはすべて `null` に畳む (呼び出し側が「未対応ファイル」扱い)。
 * - **方針 (`policy`, #645) は任意の追加キー**: schema は `tcclass/1` のまま。無いファイルは従来どおり読める。
 * - **教材ファイル (ADR-0715 / #1256)**: 教材が 1 件以上あるときだけ `tcclass/2` で書き、無ければ `tcclass/1` の
 *   バイト列を変えない。読み手 `readClassPackage` は断る理由 (新しい版 / 構造の誤り / 教材の誤り) を分けて返す。
 *   `parseClassPackage` は `tcclass/1` だけを返す (教材を扱わない読み手が、教材を黙って落として開かないように)。
 *   教材の規則は実行系と同じ `checkInputFiles` (`inputFiles.ts`) に、配布物の上限を足したもの (`checkClassMaterials`)。
 * - **入力の補助の指定 (`assist`、ADR-1315 / #1315)**: 指定があるときだけ `tcclass/3` で書き、無ければバイト列を変えない。
 *   `tcclass/1`・`tcclass/2` の `assist` は構造の誤りとして断る (指定を黙って落として開かないように)。
 * - **SEB の指定 (`seb`、ADR-1051)**: 指定があるときだけ `tcclass/4` で書き、無ければバイト列を変えない。Config Key の規則は
 *   `exam-package@2` の `seb` と同じ。`tcclass/1` 〜 `tcclass/3` の `seb` は構造の誤りとして断る。
 */

import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import type {
  AnyClassPackage,
  ClassMaterial,
  ClassMaterialInput,
  ClassPackage,
  ClassPolicy,
  ClassPolicyPreset,
  ClassSebSetting,
  ExamBundle,
  TypingAssistSetting,
} from '../types/exam.js';
import { SHA256_HEX_V1 } from '../specs/typingProofV1/constants.js';
import { MAX_SEB_CONFIG_KEYS_V2 } from '../specs/typingProofV2/constants.js';
import { base64ToBytes, bytesToBase64 } from '../utils/base64.js';
import { encodeExamBundle, parseExamBundle } from './examBundle.js';
import { checkInputFiles, type InputFileIssueCode } from './inputFiles.js';

/** class 配布パッケージの schema 識別子 (ADR-0014)。 */
export const CLASS_PACKAGE_SCHEMA = 'tcclass/1' as const;

/** 教材ファイル入りの class 配布パッケージの schema 識別子 (ADR-0715)。 */
export const CLASS_PACKAGE_WITH_MATERIALS_SCHEMA = 'tcclass/2' as const;

/** 入力の補助の指定を持つ class 配布パッケージの schema 識別子 (ADR-1315)。 */
export const CLASS_PACKAGE_WITH_ASSIST_SCHEMA = 'tcclass/3' as const;

/** SEB の指定を持つ class 配布パッケージの schema 識別子 (ADR-1051)。 */
export const CLASS_PACKAGE_WITH_SEB_SCHEMA = 'tcclass/4' as const;

/** 配布物 1 つに入れられる教材の中身の合計の上限 (バイト。5 MiB)。ちょうどは通し、1 バイトでも超えたら断る */
export const MAX_CLASS_MATERIALS_TOTAL_BYTES = 5 * 1024 * 1024;

const isNonEmptyStr = (v: unknown): v is string => typeof v === 'string' && v.length > 0;
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** untrusted な `allowed.languages` を検証する。形が不正なら null。 */
function parseAllowed(input: unknown): { languages: string[] } | null {
  if (!isObj(input) || !Array.isArray(input.languages) || input.languages.length === 0) {
    return null;
  }
  const languages: string[] = [];
  for (const lang of input.languages) {
    if (!isNonEmptyStr(lang)) return null;
    languages.push(lang);
  }
  return { languages };
}

/**
 * /author が `.tcclass` に書くプリセットの方針 (#645)。「教室で実施」は editor の `/class` の、「持ち帰り」は
 * `/assignment` の能力値と同じ。値は能力から導かずここに直接書く (editor の `core/mode.ts` の能力マトリクスと
 * 一致することは editor のテスト `mode.classPolicy.test.ts` が見張る)。変えると配布物に書く値が変わる。
 */
export const CLASS_POLICY_PRESETS: Readonly<Record<ClassPolicyPreset, Readonly<ClassPolicy>>> = {
  classroom: { screenshots: true, fullscreenTracking: true, preExportBestEffort: true },
  'take-home': { screenshots: false, fullscreenTracking: false, preExportBestEffort: false },
};

/**
 * untrusted な `policy` を検証する (#645)。3 つの能力がすべて boolean のときだけ `ClassPolicy` を返し、
 * 欠けている・型が違う (文字列の `'false'`・`0`・`null` など) ときは null。**補完も型の変換もしない**
 * (教員の意図と違う能力で開くより、未対応ファイルとして断る)。知らないキーは落とす。
 */
export function parseClassPolicy(input: unknown): ClassPolicy | null {
  if (!isObj(input)) return null;
  const { screenshots, fullscreenTracking, preExportBestEffort } = input;
  if (typeof screenshots !== 'boolean') return null;
  if (typeof fullscreenTracking !== 'boolean') return null;
  if (typeof preExportBestEffort !== 'boolean') return null;
  return { screenshots, fullscreenTracking, preExportBestEffort };
}

/** untrusted な `assist` を検証する。3 項目がすべて boolean でなければ null (`parseClassPolicy` と同じく補完しない) */
function parseTypingAssist(input: unknown): TypingAssistSetting | null {
  if (!isObj(input)) return null;
  const { completion, brackets, indent } = input;
  if (typeof completion !== 'boolean' || typeof brackets !== 'boolean' || typeof indent !== 'boolean') return null;
  return { completion, brackets, indent };
}

/** untrusted な `seb` を検証する。`exam-package@2` の `seb` と同じ規則 (1〜8 個・小文字の hex 64 桁・重複なし) で、合わなければ null */
function parseClassSeb(input: unknown): ClassSebSetting | null {
  if (!isObj(input) || !Array.isArray(input.configKeys)) return null;
  const configKeys: unknown[] = input.configKeys;
  if (configKeys.length === 0 || configKeys.length > MAX_SEB_CONFIG_KEYS_V2) return null;
  const keys = configKeys.filter((key): key is string => typeof key === 'string' && SHA256_HEX_V1.test(key));
  if (keys.length !== configKeys.length || new Set(keys).size !== keys.length) return null;
  return { configKeys: keys };
}

/** 教材を断る理由。実行系の入力ファイルの規則 (`InputFileIssueCode`) に、配布物だけの理由を足したもの */
export type ClassMaterialIssueCode =
  | InputFileIssueCode
  /** `problemId` が配布物の問題に無い */
  | 'unknown-problem'
  /** `path` が NFC で書かれていない */
  | 'path-not-normalized'
  /** 中身の合計が `MAX_CLASS_MATERIALS_TOTAL_BYTES` を超えた (`path` は最も大きい教材) */
  | 'materials-too-large'
  /** `base64` が標準の Base64 (詰めあり・改行なし) でない */
  | 'invalid-base64'
  /** `sha256` が中身と一致しない */
  | 'sha256-mismatch';

/**
 * 教材を断った理由 1 つ。`path` は対象の教材で、問題ごとの件数の超過 (`too-many-files`) では無い。
 * 名前をそのまま持つので制御文字を含みうる (画面には文字として出す)
 */
export interface ClassMaterialIssue {
  code: ClassMaterialIssueCode;
  problemId: string;
  path?: string;
}

/** 検査に渡す教材の形 (中身は要らない。書き手は読み込む前の大きさで断れる) */
export interface ClassMaterialEntry {
  problemId: string;
  path: string;
  /** 大きさ (バイト) */
  size: number;
}

/**
 * 教材の一覧を配布物の規則で検査し、見つけた問題を返す (空の配列なら配布物に入れてよい)。書き手 (`encodeClassPackage`)・
 * 読み手 (`readClassPackage`)・作問画面が同じ関数を通る (docs/system-spec.md §4.8.1)。
 *
 * 順番は合計 → 問題の有無 → 問題ごと (`problemIds` の順。中は `checkInputFiles` と同じで、通ったものだけ NFC を見る)。
 * 合計が上限を超えていたら、ほかは見ずにその 1 件だけを返す (読み手は中身を復号する前にここで止める)
 */
export function checkClassMaterials(
  entries: readonly ClassMaterialEntry[],
  problemIds: readonly string[]
): ClassMaterialIssue[] {
  let total = 0;
  let largest: ClassMaterialEntry | undefined;
  for (const entry of entries) {
    total += entry.size;
    if (!largest || entry.size > largest.size) largest = entry;
  }
  if (largest && total > MAX_CLASS_MATERIALS_TOTAL_BYTES) {
    return [{ code: 'materials-too-large', problemId: largest.problemId, path: largest.path }];
  }

  const known = new Set(problemIds);
  const issues: ClassMaterialIssue[] = entries
    .filter((entry) => !known.has(entry.problemId))
    .map(({ problemId, path }) => ({ code: 'unknown-problem', problemId, path }));
  for (const problemId of known) {
    const own = entries.filter((entry) => entry.problemId === problemId);
    const found = checkInputFiles(own).map(({ code, path }) => ({
      code,
      problemId,
      ...(path !== undefined ? { path } : {}),
    }));
    const rejected = new Set(found.map((issue) => issue.path));
    issues.push(...found);
    for (const { path } of own) {
      if (!rejected.has(path) && path !== path.normalize('NFC')) {
        issues.push({ code: 'path-not-normalized', problemId, path });
      }
    }
  }
  return issues;
}

/** 中身の SHA-256 (小文字の hex 64 桁) */
function materialSha256(bytes: Uint8Array): string {
  return bytesToHex(sha256(bytes));
}

/** 標準の Base64 の文字列から、復号した中身の大きさを求める (復号しない)。形が崩れていても近い値を返す */
function decodedSize(base64: string): number {
  const padding = base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0;
  return Math.max(0, Math.floor(base64.length / 4) * 3 - padding);
}

/** 標準の Base64 (詰めあり・改行なし) として復号する。正準な形でなければ null */
function decodeCanonicalBase64(base64: string): Uint8Array | null {
  let bytes: Uint8Array;
  try {
    bytes = base64ToBytes(base64);
  } catch {
    return null;
  }
  // atob は空白・詰めの省略・余りのビットを許すので、符号化し直して同じ文字列になるものだけを通す
  return bytesToBase64(bytes) === base64 ? bytes : null;
}

/** `readClassPackage` の結果 */
export type ClassPackageReadResult =
  | { ok: true; package: AnyClassPackage }
  /** このアプリより新しい版 (`tcclass/5` 以降)。`schema` はファイルが名乗る値 */
  | { ok: false; reason: 'newer-version'; schema: string }
  /** 形が違う (schema・classId・allowed・policy・assist・seb・bundle・materials の構造) */
  | { ok: false; reason: 'invalid-structure' }
  /** 教材が規則に合わない。どの教材の何かを全部持つ (1 件以上) */
  | { ok: false; reason: 'invalid-materials'; issues: ClassMaterialIssue[] };

const CLASS_SCHEMA_VERSION = /^tcclass\/([1-9]\d*)$/;

/** untrusted な `materials` の要素の形を確かめる。中身は見ない */
function parseMaterialShape(raw: unknown): { problemId: string; path: string; base64: string; sha256: string } | null {
  if (!isObj(raw)) return null;
  const { problemId, path, base64, sha256: hash } = raw;
  if (!isNonEmptyStr(problemId) || typeof path !== 'string') return null;
  if (typeof base64 !== 'string' || typeof hash !== 'string') return null;
  return { problemId, path, base64, sha256: hash };
}

/**
 * untrusted な JSON を class 配布パッケージ (`tcclass/1` 〜 `tcclass/4`) として検証し、断るときは理由を分けて返す。
 *
 * - `tcclass/5` 以降は `newer-version`
 * - 構造 (`tcclass/1` の形・`materials` の配列と要素の形) が違えば `invalid-structure`。`materials` を持つ
 *   `tcclass/1` と、`materials` の無い・空の `tcclass/2`、`materials` が空の `tcclass/3`・`tcclass/4` もここ。`assist` は `tcclass/3` に
 *   必須・`tcclass/4` では任意で、`seb` は `tcclass/4` に必須。どちらも、ほかの版にあれば断る
 * - 教材が規則 (`checkClassMaterials`・Base64・SHA-256) に合わなければ `invalid-materials`。1 つでも当たれば全体を断り、
 *   一部だけを読み込まない。合計の大きさは復号する前に文字数から確かめる
 */
export function readClassPackage(input: unknown): ClassPackageReadResult {
  const invalid = { ok: false, reason: 'invalid-structure' } as const;
  if (!isObj(input) || typeof input.schema !== 'string') return invalid;
  const version = CLASS_SCHEMA_VERSION.exec(input.schema);
  if (!version) return invalid;
  if (Number(version[1]) > 4) return { ok: false, reason: 'newer-version', schema: input.schema };
  const withSeb = input.schema === CLASS_PACKAGE_WITH_SEB_SCHEMA;
  const withAssist = input.schema === CLASS_PACKAGE_WITH_ASSIST_SCHEMA || (withSeb && 'assist' in input);
  const withMaterials =
    input.schema === CLASS_PACKAGE_WITH_MATERIALS_SCHEMA || ((withSeb || withAssist) && 'materials' in input);
  if (!withMaterials && 'materials' in input) return invalid;
  if (!withAssist && 'assist' in input) return invalid;
  if (!withSeb && 'seb' in input) return invalid;

  if (!isNonEmptyStr(input.classId)) return invalid;
  const allowed = parseAllowed(input.allowed);
  if (!allowed) return invalid;
  let policy: ClassPolicy | null = null;
  if ('policy' in input) {
    policy = parseClassPolicy(input.policy);
    if (!policy) return invalid;
  }
  const assist = withAssist ? parseTypingAssist(input.assist) : null;
  if (withAssist && !assist) return invalid;
  const seb = withSeb ? parseClassSeb(input.seb) : null;
  if (withSeb && !seb) return invalid;
  const bundle = parseExamBundle(input.bundle);
  if (!bundle) return invalid;
  const base = { classId: input.classId, allowed, ...(policy ? { policy } : {}), bundle };
  if (!withMaterials) {
    if (seb) {
      return {
        ok: true,
        package: { schema: CLASS_PACKAGE_WITH_SEB_SCHEMA, ...base, seb, ...(assist ? { assist } : {}) },
      };
    }
    return {
      ok: true,
      package: assist
        ? { schema: CLASS_PACKAGE_WITH_ASSIST_SCHEMA, ...base, assist }
        : { schema: CLASS_PACKAGE_SCHEMA, ...base },
    };
  }

  if (!Array.isArray(input.materials) || input.materials.length === 0) return invalid;
  const shapes = [];
  for (const raw of input.materials) {
    const shape = parseMaterialShape(raw);
    if (!shape) return invalid;
    shapes.push(shape);
  }
  const ruleIssues = checkClassMaterials(
    shapes.map(({ problemId, path, base64 }) => ({ problemId, path, size: decodedSize(base64) })),
    bundle.problems.map((problem) => problem.problemId)
  );
  if (ruleIssues.length > 0) return { ok: false, reason: 'invalid-materials', issues: ruleIssues };

  const materials: ClassMaterial[] = [];
  const issues: ClassMaterialIssue[] = [];
  for (const { problemId, path, base64, sha256: hash } of shapes) {
    const bytes = decodeCanonicalBase64(base64);
    if (!bytes) issues.push({ code: 'invalid-base64', problemId, path });
    else if (materialSha256(bytes) !== hash) issues.push({ code: 'sha256-mismatch', problemId, path });
    else materials.push({ problemId, path, bytes, sha256: hash });
  }
  if (issues.length > 0) return { ok: false, reason: 'invalid-materials', issues };
  if (seb) {
    return {
      ok: true,
      package: { schema: CLASS_PACKAGE_WITH_SEB_SCHEMA, ...base, seb, ...(assist ? { assist } : {}), materials },
    };
  }
  return {
    ok: true,
    package: assist
      ? { schema: CLASS_PACKAGE_WITH_ASSIST_SCHEMA, ...base, assist, materials }
      : { schema: CLASS_PACKAGE_WITH_MATERIALS_SCHEMA, ...base, materials },
  };
}

/**
 * untrusted な JSON を教材の無い `ClassPackage` (`tcclass/1`) として構造検証する。形が不正なら null。
 * `bundle` の検証は examBundle.ts の `parseExamBundle` を再利用する (exam と共通の平文構造)。
 * `policy` (#645) は任意。キーが無ければ方針なし (入口の能力のまま) で、あれば `parseClassPolicy` に通らないと全体を拒否する。
 *
 * `readClassPackage` の薄い入口で、`tcclass/2` (教材入り)・`tcclass/3` (補助の指定)・`tcclass/4` (SEB の指定) も null に畳む: 教材や指定を扱わない
 * 読み手は、黙って落として開かずに「未対応のファイル」として断る (ADR-0715)。理由を出し分けたい読み手は `readClassPackage` を使う
 */
export function parseClassPackage(input: unknown): ClassPackage | null {
  const result = readClassPackage(input);
  return result.ok && result.package.schema === CLASS_PACKAGE_SCHEMA ? result.package : null;
}

/**
 * `encodeClassPackage` の入力。`seb` があれば `tcclass/4`、無くて `assist` があれば `tcclass/3`、無くて `materials` が 1 件以上なら
 * `tcclass/2`、どれも無ければ `tcclass/1` で書く
 */
export interface ClassPackageInput extends Omit<ClassPackage, 'schema'> {
  seb?: ClassSebSetting;
  assist?: TypingAssistSetting;
  materials?: readonly ClassMaterialInput[];
}

/** 教材を検査で断ったときの例外。`issues` は `checkClassMaterials` の結果 */
export class ClassMaterialsError extends Error {
  constructor(readonly issues: readonly ClassMaterialIssue[]) {
    super(`Class materials were rejected (${issues.map((issue) => issue.code).join(', ')})`);
    this.name = 'ClassMaterialsError';
  }
}

/** 指定の有無から、書く版を決める (`ClassPackageInput`) */
function classPackageSchemaFor(pkg: ClassPackageInput): AnyClassPackage['schema'] {
  if (pkg.seb) return CLASS_PACKAGE_WITH_SEB_SCHEMA;
  if (pkg.assist) return CLASS_PACKAGE_WITH_ASSIST_SCHEMA;
  return pkg.materials?.length ? CLASS_PACKAGE_WITH_MATERIALS_SCHEMA : CLASS_PACKAGE_SCHEMA;
}

/**
 * class 配布パッケージを決定的に符号化する (authoring 用)。`bundle` は `encodeExamBundle` で
 * 正準化 (改行正規化・キー決定化) してから埋め込むので、同一内容は常に同一文字列になる。
 *
 * 補助の指定 (`assist`) があれば `tcclass/3` で、`policy` の次にキーの順を固定して書く。SEB の指定 (`seb`) があれば
 * `tcclass/4` で、`assist` の次に書く (`configKeys` の順は渡されたまま)。
 * 教材 (`materials`) が 1 件以上なら (指定が無いとき) `tcclass/2` で、`bundle` の問題の順・同じ問題の中では `path` の UTF-16 コード単位の
 * 昇順に並べ、中身を Base64 と SHA-256 にして書く。無ければ `tcclass/1` で、教材より前と 1 バイトも変わらない。
 * @throws Error SEB の指定が規則に合わないとき (読み手が断る配布物を作らない)
 * @throws ClassMaterialsError 教材が `checkClassMaterials` に通らないとき (黙って落とした配布物を作らない)
 */
export function encodeClassPackage(pkg: ClassPackageInput): string {
  const canonicalBundle = JSON.parse(encodeExamBundle(pkg.bundle)) as ExamBundle;
  const materials = pkg.materials ?? [];
  const seb = pkg.seb ? parseClassSeb(pkg.seb) : null;
  if (pkg.seb && !seb) throw new Error('Invalid SEB config keys for a class package');
  const head = {
    schema: classPackageSchemaFor(pkg),
    classId: pkg.classId,
    allowed: { languages: [...pkg.allowed.languages] },
    // 方針 (#645) は持つときだけ書く (方針の無いファイルは #645 より前と同じバイト列)。キーの順は固定する
    ...(pkg.policy
      ? {
          policy: {
            screenshots: pkg.policy.screenshots,
            fullscreenTracking: pkg.policy.fullscreenTracking,
            preExportBestEffort: pkg.policy.preExportBestEffort,
          },
        }
      : {}),
    ...(pkg.assist
      ? {
          assist: {
            completion: pkg.assist.completion,
            brackets: pkg.assist.brackets,
            indent: pkg.assist.indent,
          },
        }
      : {}),
    ...(seb ? { seb } : {}),
    bundle: canonicalBundle,
  };
  if (materials.length === 0) return JSON.stringify(head, null, 2);

  const problemIds = canonicalBundle.problems.map((problem) => problem.problemId);
  const issues = checkClassMaterials(
    materials.map(({ problemId, path, bytes }) => ({ problemId, path, size: bytes.byteLength })),
    problemIds
  );
  if (issues.length > 0) throw new ClassMaterialsError(issues);
  const order = new Map(problemIds.map((id, index) => [id, index]));
  const sorted = [...materials].sort(
    (a, b) =>
      (order.get(a.problemId) as number) - (order.get(b.problemId) as number) ||
      (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)
  );
  return JSON.stringify(
    {
      ...head,
      materials: sorted.map(({ problemId, path, bytes }) => ({
        problemId,
        path,
        base64: bytesToBase64(bytes),
        sha256: materialSha256(bytes),
      })),
    },
    null,
    2
  );
}
