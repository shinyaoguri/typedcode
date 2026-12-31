/**
 * 授業・課題の提出 ZIP に添える、教材の一覧と生成物 (`attachments.json` と `outputs/`。ADR-0715 / #1258、system-spec §5.2.2)。
 *
 * 書き手 (`planClassAttachments`。editor の export)・読み手 (`parseClassAttachments`)・照合 (`checkClassAttachments`。
 * verify-cli の `--class-package` と検証 Web) が、この 1 つのモジュールを通る。CLI と Web が別々に照合を書き起こすと、
 * 同じ ZIP と原本に違うコードを出しうる。
 *
 * 不変条件:
 * - **証明の外の自己申告**: 一覧も生成物も proof JSON とハッシュチェーンに入らない。照合の結果は参考の表示で、proof の
 *   `valid` も CLI の終了コードも変えない。`match` は「学生が原本と同じ教材を持っていたという申告が合っている」ことだけで、
 *   どの教材で実行したかの証明ではない (ADR-0715 の「証明が保証すること・しないこと」)
 * - **一覧に載るのは教材のある問題のタブだけ**。教材のバイト列は入れない (原本は教員の手元の `.tcclass`)
 * - **生成物は ZIP 1 つで合計 `MAX_CLASS_OUTPUTS_TOTAL_BYTES` まで**。タブの順に数え、入り切らないタブの分はまとめて
 *   入れずに `omitted` とする。どの場合も書き出しは止めない
 * - **教材の無い ZIP は変わらない**: 一覧に載るタブが無ければ `planClassAttachments` は null を返し、書き手は何も足さない
 */

import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import type { ClassSebEvidence } from '../sebEvidence.js';
import { checkTypingAssist, type TypingAssistCheck } from '../typingAssist.js';
import type { AnyClassPackage } from '../types/exam.js';

/** 一覧の schema 識別子 (書き手が書く版)。生成物の `path` は、作業フォルダからの相対パス (#1306) */
export const CLASS_ATTACHMENTS_SCHEMA = 'tcclass-attachments/2' as const;

/** 前の版。生成物は `output/` の中だけで、`path` は `output/` からの相対パス。読み手は両方を読む */
export const CLASS_ATTACHMENTS_SCHEMA_V1 = 'tcclass-attachments/1' as const;

/** 一覧のファイル名 (proof と同じフォルダに置く) */
export const CLASS_ATTACHMENTS_FILENAME = 'attachments.json';

/** 生成物を入れるフォルダ (proof と同じフォルダの下。中は `<ソースの名前>/<一覧の path>`) */
export const CLASS_OUTPUTS_DIR = 'outputs';

/** 提出 ZIP 1 つに入れる生成物の合計の上限 (バイト。5 MiB)。ちょうどは入れ、1 バイトでも超えるタブの分は入れない */
export const MAX_CLASS_OUTPUTS_TOTAL_BYTES = 5 * 1024 * 1024;

/** 実行が生成物を書くフォルダ (code-runtime の `output/`)。前の版の一覧は、この接頭辞を外した名前で持つ */
const RUN_OUTPUT_PREFIX = 'output/';

/** 一覧の教材 1 件。`sha256` は中身の SHA-256 (小文字の hex 64 桁) */
export interface ClassAttachmentMaterial {
  path: string;
  /** 大きさ (バイト) */
  size: number;
  sha256: string;
}

/** 一覧の生成物 1 つ。`path` は作業フォルダからの相対パス (前の版を読んだときは `output/` からの相対パスのまま) */
export interface ClassAttachmentOutputFile {
  path: string;
  size: number;
}

/**
 * タブの生成物。`none` は実行していない・生成物が無い・再読み込みで消えた。`included` は ZIP に入れた、`omitted` は上限で
 * 入れなかった (どちらも名前と大きさは一覧に残す)。`sourceSha256` は、その実行を始めたときのソースの SHA-256 (UTF-8)
 */
export type ClassAttachmentOutputs =
  { status: 'none' } | { status: 'included' | 'omitted'; sourceSha256: string; files: ClassAttachmentOutputFile[] };

/** 一覧のタブ 1 つ。`proof` と `source` は ZIP の中の名前 (同じフォルダ) */
export interface ClassAttachmentTab {
  proof: string;
  source: string;
  classId: string;
  problemId: string;
  materials: ClassAttachmentMaterial[];
  outputs: ClassAttachmentOutputs;
}

/** `attachments.json` の中身 */
export interface ClassAttachments {
  schema: typeof CLASS_ATTACHMENTS_SCHEMA | typeof CLASS_ATTACHMENTS_SCHEMA_V1;
  tabs: ClassAttachmentTab[];
}

/** 授業の配布物から開いたタブの雛形の記録 (`templateInjection` の `templateName`)。editor が書き、照合が読む */
export function classTemplateName(classId: string, problemId: string): string {
  return `tcclass/${classId}/${problemId}`;
}

/** 文字列を UTF-8 にした SHA-256 (小文字の hex 64 桁)。生成物を作った実行のソースと、proof の `content` を同じ式で比べる */
export function sourceSha256(source: string): string {
  return bytesToHex(sha256(new TextEncoder().encode(source)));
}

// ============================================================================
// 書き手
// ============================================================================

/** `planClassAttachments` に渡すタブ 1 つ (ZIP の中の順) */
export interface ClassAttachmentTabInput {
  proof: string;
  source: string;
  classId: string;
  problemId: string;
  /** タブの問題の教材。空なら一覧に載せない */
  materials: readonly ClassAttachmentMaterial[];
  /**
   * そのタブの最後に終わった実行の生成物 (`path` は作業フォルダからの相対パス) と、その実行を始めたときのソース。実行して
   * いない・消えたなら null
   */
  run: { files: readonly { path: string; bytes: Uint8Array }[]; source: string } | null;
}

export interface ClassAttachmentsPlan {
  manifest: ClassAttachments;
  /** `attachments.json` に書く文字列 */
  json: string;
  /** ZIP に入れる生成物 (`outputs/<ソースの名前>/<作業フォルダからのパス>`。タブの順) */
  files: { path: string; bytes: Uint8Array }[];
  /** 上限で生成物を入れなかったタブのソースの名前 (タブの順) */
  omitted: string[];
}

/**
 * 提出 ZIP に足す一覧と生成物を決める。教材のある問題のタブが 1 つも無ければ null (ZIP に何も足さない)。
 *
 * 生成物はタブの順に数え、そのタブの分を足すと合計が `MAX_CLASS_OUTPUTS_TOTAL_BYTES` を超えるなら、そのタブの分はまとめて
 * 入れずに `omitted` にする (一部のファイルだけを入れない。後ろのタブの分は、入り切れば入れる)
 */
export function planClassAttachments(tabs: readonly ClassAttachmentTabInput[]): ClassAttachmentsPlan | null {
  const listed = tabs.filter((tab) => tab.materials.length > 0);
  if (listed.length === 0) return null;

  const files: ClassAttachmentsPlan['files'] = [];
  const omitted: string[] = [];
  let used = 0;
  const manifest: ClassAttachments = {
    schema: CLASS_ATTACHMENTS_SCHEMA,
    tabs: listed.map((tab): ClassAttachmentTab => {
      const base = {
        proof: tab.proof,
        source: tab.source,
        classId: tab.classId,
        problemId: tab.problemId,
        materials: tab.materials.map(({ path, size, sha256: hash }) => ({ path, size, sha256: hash })),
      };
      const run = tab.run;
      if (!run || run.files.length === 0) return { ...base, outputs: { status: 'none' } };
      const listedFiles = run.files.map(({ path, bytes }) => ({ path, size: bytes.byteLength }));
      const size = listedFiles.reduce((sum, file) => sum + file.size, 0);
      const included = used + size <= MAX_CLASS_OUTPUTS_TOTAL_BYTES;
      if (included) {
        used += size;
        for (const { path, bytes } of run.files) {
          files.push({ path: `${CLASS_OUTPUTS_DIR}/${tab.source}/${path}`, bytes });
        }
      } else {
        omitted.push(tab.source);
      }
      return {
        ...base,
        outputs: {
          status: included ? 'included' : 'omitted',
          sourceSha256: sourceSha256(run.source),
          files: listedFiles,
        },
      };
    }),
  };
  return { manifest, json: JSON.stringify(manifest, null, 2), files, omitted };
}

// ============================================================================
// 読み手
// ============================================================================

const SHA256_HEX = /^[0-9a-f]{64}$/;

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const isNonEmptyStr = (v: unknown): v is string => typeof v === 'string' && v.length > 0;
const isSize = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;

function parseMaterials(raw: unknown): ClassAttachmentMaterial[] | null {
  if (!Array.isArray(raw)) return null;
  const materials: ClassAttachmentMaterial[] = [];
  const paths = new Set<string>();
  for (const item of raw) {
    if (!isObj(item)) return null;
    const { path, size, sha256: hash } = item;
    if (typeof path !== 'string' || !isSize(size) || typeof hash !== 'string' || !SHA256_HEX.test(hash)) return null;
    if (paths.has(path)) return null;
    paths.add(path);
    materials.push({ path, size, sha256: hash });
  }
  return materials;
}

function parseOutputs(raw: unknown): ClassAttachmentOutputs | null {
  if (!isObj(raw)) return null;
  if (raw.status === 'none') return { status: 'none' };
  if (raw.status !== 'included' && raw.status !== 'omitted') return null;
  if (typeof raw.sourceSha256 !== 'string' || !SHA256_HEX.test(raw.sourceSha256) || !Array.isArray(raw.files)) {
    return null;
  }
  const files: ClassAttachmentOutputFile[] = [];
  for (const item of raw.files) {
    if (!isObj(item) || typeof item.path !== 'string' || !isSize(item.size)) return null;
    files.push({ path: item.path, size: item.size });
  }
  return { status: raw.status, sourceSha256: raw.sourceSha256, files };
}

/**
 * untrusted な JSON を一覧として読む。形が違うものが 1 つでもあれば null (一部のタブだけを信じない)。同じ proof を挙げる
 * タブが 2 つある・同じタブに同じ名前の教材が 2 つある一覧も null。知らないキーは落とす。前の版 (`/1`) も読み、版はそのまま
 * 返す (生成物の `path` の起点が違うため)
 */
export function parseClassAttachments(input: unknown): ClassAttachments | null {
  if (!isObj(input) || !Array.isArray(input.tabs)) return null;
  const { schema } = input;
  if (schema !== CLASS_ATTACHMENTS_SCHEMA && schema !== CLASS_ATTACHMENTS_SCHEMA_V1) return null;
  const tabs: ClassAttachmentTab[] = [];
  const proofs = new Set<string>();
  for (const raw of input.tabs) {
    if (!isObj(raw)) return null;
    const { proof, source, classId, problemId } = raw;
    if (!isNonEmptyStr(proof) || !isNonEmptyStr(source) || !isNonEmptyStr(classId) || !isNonEmptyStr(problemId)) {
      return null;
    }
    if (proofs.has(proof)) return null;
    proofs.add(proof);
    const materials = parseMaterials(raw.materials);
    const outputs = parseOutputs(raw.outputs);
    if (!materials || !outputs) return null;
    tabs.push({ proof, source, classId, problemId, materials, outputs });
  }
  return { schema, tabs };
}

// ============================================================================
// 照合
// ============================================================================

/**
 * 照合の結果のコード (system-spec §5.2.2 の表。上から順に見て、最初に当たったもの)。
 * - `unidentified`: 一覧にも、proof の雛形の記録にも、問題 ID が無い
 * - `problem-mismatch`: 一覧の問題が雛形の記録と食い違う、またはその組が原本に無い
 * - `not-applicable`: 原本のその問題に教材が無く、一覧にも無い
 * - `unlisted`: 原本のその問題に教材があるのに、一覧にこの proof が無い (一覧が無い・読めないときを含む)
 * - `mismatch`: 教材の名前・大きさ・SHA-256 のどれかが原本と違う
 * - `match`: 教材がすべて原本と一致する
 */
export type ClassAttachmentCode =
  'unidentified' | 'problem-mismatch' | 'not-applicable' | 'unlisted' | 'mismatch' | 'match';

/**
 * proof と一覧の関係。`listed` は一覧にこの proof のタブがある、`not-listed` は一覧はあるが載っていない、`no-list` は
 * proof と同じフォルダに一覧が無い、`invalid-list` は一覧が読めない・形が違う
 */
export type ClassAttachmentListing = 'listed' | 'not-listed' | 'no-list' | 'invalid-list';

/** 照合する proof 1 件。`path` は提出物の中のパスで、proof の JSON 単体には無い */
export interface ClassAttachmentProofInput {
  path?: string;
  /** JSON.parse した proof (検証前の値) */
  proof: unknown;
}

/** 提出物の中の一覧 1 つ。`manifest` は JSON.parse した値で、JSON として読めなければ null */
export interface ClassAttachmentsFileInput {
  path: string;
  manifest: unknown;
}

export interface ClassAttachmentsCheckInput {
  proofs: readonly ClassAttachmentProofInput[];
  attachments: readonly ClassAttachmentsFileInput[];
  /** 教員の手元の原本 (`readClassPackage` で読めたもの) */
  classPackage: AnyClassPackage;
}

/** `mismatch` の内訳 (名前の UTF-16 コード単位の昇順) */
export interface ClassAttachmentDifferences {
  /** 原本にあって一覧に無い */
  missing: string[];
  /** 一覧にあって原本に無い */
  extra: string[];
  /** 名前は同じだが、大きさか SHA-256 が違う */
  changed: string[];
}

/** 一覧に載っていた生成物 */
export interface ClassAttachmentOutputsCheck {
  status: ClassAttachmentOutputs['status'];
  /** `path` は作業フォルダからの相対パス (前の版の一覧でも、`output/` を付けてそろえる) */
  files: ClassAttachmentOutputFile[];
  /**
   * 生成物を作った実行のソースと、proof の `content` の比べ。`other` は「提出したソースとは別の版の生成物」。生成物が
   * 無い (`none`) か、proof に `content` が無いときは `not-checked`
   */
  source: 'same' | 'other' | 'not-checked';
}

export interface ClassAttachmentCheck {
  /** 入力の proof のパス (JSON 単体には無い) */
  proofPath?: string;
  code: ClassAttachmentCode;
  listing: ClassAttachmentListing;
  /** 照合に使った問題 (一覧か、雛形の記録から分かったときだけ。値は未信頼) */
  classId?: string;
  problemId?: string;
  /** `mismatch` のときだけ */
  differences?: ClassAttachmentDifferences;
  /** 一覧にこの proof のタブがあるときだけ */
  outputs?: ClassAttachmentOutputsCheck;
  /**
   * 入力の補助の指定と、proof の宣言の照合 (#1315)。別の配布物の答案と分かった (`problem-mismatch`) proof には無い。
   * 問題を決められない (`unidentified`) proof には付ける: 教材も初期コードも無い問題の答案は、どれもこれになる
   */
  assist?: TypingAssistCheck;
  /**
   * SEB の記録と配布物の Config Key の照合 (#1639)。検証を通った記録が要るので `checkClassAttachments` は付けず、検証の後に
   * `withClassSebEvidence` (`sebEvidence.ts`) が添える。整合性が通らなかった proof と、検査を実施していない proof には無い
   */
  seb?: ClassSebEvidence;
}

function splitPath(path: string): { dir: string; file: string } {
  const slash = path.lastIndexOf('/');
  return { dir: path.slice(0, slash + 1), file: path.slice(slash + 1) };
}

/** 検証前の proof のイベント。配列でなければ空 */
function eventsOf(proof: unknown): unknown[] {
  const events = isObj(proof) && isObj(proof.proof) ? proof.proof.events : undefined;
  return Array.isArray(events) ? events : [];
}

/** proof の雛形の記録のうち、授業の配布物から開いたもの (最初の 1 つ)。無ければ null */
function classTemplateNameOf(proof: unknown): string | null {
  for (const event of eventsOf(proof)) {
    if (!isObj(event) || event.type !== 'templateInjection' || !isObj(event.data)) continue;
    const name = event.data.templateName;
    if (typeof name === 'string' && name.startsWith('tcclass/')) return name;
  }
  return null;
}

const byCodeUnit = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function compareMaterials(
  original: readonly ClassAttachmentMaterial[],
  listed: readonly ClassAttachmentMaterial[]
): ClassAttachmentDifferences {
  const listedByPath = new Map(listed.map((material) => [material.path, material]));
  const originalPaths = new Set(original.map((material) => material.path));
  const missing: string[] = [];
  const changed: string[] = [];
  for (const material of original) {
    const claim = listedByPath.get(material.path);
    if (!claim) missing.push(material.path);
    else if (claim.size !== material.size || claim.sha256 !== material.sha256) changed.push(material.path);
  }
  const extra = listed.map((material) => material.path).filter((path) => !originalPaths.has(path));
  return { missing: missing.sort(byCodeUnit), extra: extra.sort(byCodeUnit), changed: changed.sort(byCodeUnit) };
}

function outputsCheck(
  { outputs }: ClassAttachmentTab,
  schema: ClassAttachments['schema'],
  proof: unknown
): ClassAttachmentOutputsCheck {
  if (outputs.status === 'none') return { status: 'none', files: [], source: 'not-checked' };
  const content = isObj(proof) ? proof.content : undefined;
  const source =
    typeof content !== 'string' ? 'not-checked' : sourceSha256(content) === outputs.sourceSha256 ? 'same' : 'other';
  const prefix = schema === CLASS_ATTACHMENTS_SCHEMA_V1 ? RUN_OUTPUT_PREFIX : '';
  const files = outputs.files.map(({ path, size }) => ({ path: `${prefix}${path}`, size }));
  return { status: outputs.status, files, source };
}

/**
 * 提出物の proof ごとに、一覧を `.tcclass` の原本と照合する (system-spec §5.2.2)。結果は入力の `proofs` の順。
 *
 * 一覧は proof と同じフォルダの `attachments.json` で、proof の名前 (フォルダを除いたもの) で引く。どの結果も参考の表示で、
 * proof の検証の結論は変えない。生成物は照合のコードに入れず、`outputs` に添える
 */
export function checkClassAttachments(input: ClassAttachmentsCheckInput): ClassAttachmentCheck[] {
  const pkg = input.classPackage;
  const problemIds = new Set(pkg.bundle.problems.map((problem) => problem.problemId));
  const originalOf = (problemId: string): ClassAttachmentMaterial[] =>
    ('materials' in pkg ? (pkg.materials ?? []) : [])
      .filter((material) => material.problemId === problemId)
      .map(({ path, bytes, sha256: hash }) => ({ path, size: bytes.byteLength, sha256: hash }));
  const manifests = new Map<string, ClassAttachments | null>();
  for (const { path, manifest } of input.attachments) {
    const { dir, file } = splitPath(path);
    if (file === CLASS_ATTACHMENTS_FILENAME) manifests.set(dir, parseClassAttachments(manifest));
  }

  return input.proofs.map(({ path, proof }): ClassAttachmentCheck => {
    const { dir, file } = path === undefined ? { dir: '', file: undefined } : splitPath(path);
    const manifest = manifests.get(dir);
    const tab =
      manifest && file !== undefined ? manifest.tabs.find((candidate) => candidate.proof === file) : undefined;
    const listing: ClassAttachmentListing =
      manifest === undefined ? 'no-list' : manifest === null ? 'invalid-list' : tab ? 'listed' : 'not-listed';
    const head = {
      ...(path !== undefined ? { proofPath: path } : {}),
      listing,
      ...(manifest && tab ? { outputs: outputsCheck(tab, manifest.schema, proof) } : {}),
    };

    const templateName = classTemplateNameOf(proof);
    const assist = checkTypingAssist('assist' in pkg ? pkg.assist : null, eventsOf(proof));
    if (!tab && templateName === null) return { ...head, code: 'unidentified', assist };
    let classId: string;
    let problemId: string;
    if (tab) {
      ({ classId, problemId } = tab);
      const ids = { classId, problemId };
      if (templateName !== null && templateName !== classTemplateName(classId, problemId)) {
        return { ...head, ...ids, code: 'problem-mismatch' };
      }
      if (classId !== pkg.classId || !problemIds.has(problemId)) return { ...head, ...ids, code: 'problem-mismatch' };
    } else {
      const found = [...problemIds].find((id) => classTemplateName(pkg.classId, id) === templateName);
      if (found === undefined) return { ...head, code: 'problem-mismatch' };
      classId = pkg.classId;
      problemId = found;
    }

    const ids = { classId, problemId, assist };
    const original = originalOf(problemId);
    const listed = tab?.materials ?? [];
    if (original.length === 0 && listed.length === 0) return { ...head, ...ids, code: 'not-applicable' };
    if (!tab) return { ...head, ...ids, code: 'unlisted' };
    const differences = compareMaterials(original, listed);
    const same = differences.missing.length + differences.extra.length + differences.changed.length === 0;
    return same ? { ...head, ...ids, code: 'match' } : { ...head, ...ids, code: 'mismatch', differences };
  });
}
