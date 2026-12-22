/**
 * 提出物 (ZIP) の対応規則と照合 (#293)
 *
 * export ZIP には、タブごとに「ソース」と「proof JSON (`content` = 検証済みの本文)」が同梱される。
 * proof を検証しても、同梱ソースが `proof.content` と同じである保証にはならない — ZIP からソースを取り出して
 * 採点する運用では、**検証したものと採点するものがずれる**。この層が両者を対にして、バイト単位で照合する。
 * verify-cli と verify (web) は同じこの関数を通る (片方だけが落ちる乖離を作らない)。
 *
 * ## 対応規則
 *
 * proof 1 件につき「期待されるソースの名前」を**1 つだけ**作る。名前の推測 (ベース名の一致など) は使わない。
 *
 * 1. proof の自己申告 `filename` と `language` から、editor と同じ手順 (`exportNaming.ts`) でソース名を作る
 * 2. 同じ名前のタブが複数あるときは、proof の名前の順 (`compareProofNames`。同じ base の中では `_proof` / `_proof_1` /
 *    `_proof_2`… = タブの順) に、ソース名へ空いている番号を割り当てる。別のタブの実名と重なる番号を飛ばすこと (#1180) も、
 *    ソースと proof で重複の数え方が違う (ソースは拡張子込み、proof は拡張子なし) ことも、`exportNaming.ts` がそのまま再現する
 * 3. 期待名のソースが ZIP に無ければ `missing-source`。あれば `proof.content` とバイト単位で照合する
 *
 * #1180 より前の editor は、番号が別のタブの実名と重なるとソースを上書きした。その ZIP は以前の付け方で読み、
 * 上書きが起きた proof を `ambiguous` にする (`expectedSourceNames`)。失われた内容は推測しない。
 * #1220 より前の editor は、タブ名の `/`・`\`・先頭の `..` を直さずに名前にした。その ZIP も以前の付け方で読む。
 *
 * `proof.filename` は自己申告 (改ざんされうる) だが、照合は「その名前のソースが `proof.content` と一致するか」
 * なので、名前を偽っても、検証済みでない内容を `match` にはできない。**内容が一致する別名のソースを探して
 * 割り当てることはしない**: 本物を `valid_1.js` に、偽物を期待名 `valid.js` に置かれたとき、本物と対にすると
 * 偽物が孤立ソース (警告) になるだけで通ってしまう。
 *
 * ## 比較
 *
 * `proof.content` を UTF-8 に符号化したバイト列と、ZIP から取り出した**生のバイト列**の厳密一致。
 * 改行 (CRLF / LF)・BOM・末尾の空白・Unicode 正規化は**正規化しない**。正規化は「検証した内容」と「採点する
 * 内容」の差を隠す。editor は同じ `content` 変数から両方を書くので、正直な ZIP が食い違うことはない。
 *
 * ## 結論の重さ (`submissionSeverity`)
 *
 * - `mismatch` / `ambiguous`: failure (提出物の不整合。proof 自体は改ざんされていないので integrity は落とさない)
 * - `missing-source` / 孤立ソース: warning
 * - `uncheckable`: ZIP にソースがあるなら failure、無ければ warning
 */

import { CLASS_OUTPUTS_DIR } from '../exam/classAttachments.js';
import { isBinaryFile } from './languageDetection.js';
import {
  compareProofNames,
  type ExportTabName,
  exportTabName,
  numberExportFilenames,
  parseProofName,
  proofBaseCandidates,
  proofBaseName,
  type ProofNameKey,
  withLanguageExtension,
  withSourceNumber,
} from './exportNaming.js';

/** 照合の入力に使う proof 1 件。自己申告の欄は未検証なので `unknown` で受ける。 */
export interface SubmissionProofInput {
  /** ZIP 内のパス (例 `main_proof_1.json`、サブフォルダなら `sub/main_proof.json`) */
  path: string;
  /** proof の自己申告 `filename` (タブ名) */
  filename: unknown;
  /** proof の自己申告 `language` */
  language: unknown;
  /** proof の `content` (検証済みの本文) */
  content: unknown;
}

/** ZIP から取り出したソース候補。 */
export interface SubmissionSourceInput {
  /** ZIP 内のパス */
  path: string;
  /** 生のバイト列 (BOM・改行を含めてそのまま) */
  bytes: Uint8Array;
}

export interface MatchSubmissionSourcesInput {
  proofs: readonly SubmissionProofInput[];
  /** proof の名前なのに読めなかったファイルのパス。タブ番号の欠番になるので、後続の対応を確定できなくする。 */
  unreadableProofPaths?: readonly string[];
  sources: readonly SubmissionSourceInput[];
}

export type SubmissionPairStatus =
  /** 期待名のソースがあり、`proof.content` とバイト単位で一致する */
  | 'match'
  /** 期待名のソースはあるが、`proof.content` と異なる */
  | 'mismatch'
  /** 期待名のソースが ZIP に無い */
  | 'missing-source'
  /** 期待名を一意に決められない (欠番・読めない proof が先にある、または他の proof と期待名が衝突する) */
  | 'ambiguous'
  /** `filename` / `content` が文字列でなく、期待名も比較対象も作れない */
  | 'uncheckable';

/** 不一致の要約 (内容そのものは含めない)。 */
export interface SubmissionMismatchDetail {
  /** `proof.content` の UTF-8 バイト数 */
  proofContentBytes: number;
  /** 同梱ソースのバイト数 */
  sourceBytes: number;
  /** 最初に食い違うバイトの位置 (0 始まり)。一方が他方の先頭部分なら短い方の長さ */
  firstDifferenceOffset: number;
}

export interface SubmissionPair {
  /** proof の ZIP 内パス */
  proofPath: string;
  status: SubmissionPairStatus;
  /** 期待されるソースの ZIP 内パス (作れなかったときは無い) */
  expectedSource?: string;
  /** `mismatch` のときの要約 */
  mismatch?: SubmissionMismatchDetail;
  /** `ambiguous` / `uncheckable` の理由 (固定文言。未信頼の値は含めない) */
  reason?: string;
}

export interface SubmissionReport {
  /** proof ごとの結果 (入力 `proofs` の順) */
  pairs: SubmissionPair[];
  /** どの proof の期待名にも当たらなかったソースのパス (昇順) */
  orphanSources: string[];
  /** ソース候補の数 */
  sourceCount: number;
}

/** 結論の重さ。 */
export type SubmissionSeverity = 'ok' | 'warning' | 'failure';

const ENCODER = new TextEncoder();

interface ProofSlot extends ProofNameKey {
  /** 入力 `proofs` での位置。読めない proof は -1 */
  index: number;
  path: string;
  dir: string;
}

/** タブの名前が分かっている proof。 */
interface NamedProof extends ExportTabName {
  /** 入力 `proofs` での位置 */
  index: number;
  /** ZIP 内の proof の名前の base */
  base: string;
}

/** `dir/` と `file` に分ける。 */
function splitPath(path: string): { dir: string; file: string } {
  const slash = path.lastIndexOf('/');
  return { dir: path.slice(0, slash + 1), file: path.slice(slash + 1) };
}

/** `<base>_proof(_N)?.json` を分解する。当たらない名前 (構造だけで proof と判定された JSON) は N=0 の単独扱い。 */
function parseProofPath(path: string): Pick<ProofSlot, 'dir' | 'base' | 'n'> {
  const { dir, file } = splitPath(path);
  return { dir, ...(parseProofName(file) ?? { base: file.replace(/\.json$/i, ''), n: 0 }) };
}

function compareSlots(a: ProofSlot, b: ProofSlot): number {
  if (a.dir !== b.dir) return a.dir < b.dir ? -1 : 1;
  const byName = compareProofNames(a, b);
  if (byName !== 0) return byName;
  return a.path < b.path ? -1 : a.path > b.path ? 1 : 0;
}

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

function firstDifference(a: Uint8Array, b: Uint8Array): number {
  const limit = Math.min(a.length, b.length);
  for (let i = 0; i < limit; i++) if (a[i] !== b[i]) return i;
  return limit;
}

/**
 * 提出物 (ZIP・フォルダ) のファイルのうち、読むものを名前で決める判定を作る (#1182)。`paths` は全ファイルのパス。
 * verify-cli と検証 Web (ZIP・フォルダ) がどれもこれを通す。
 *
 * 先頭がドットでない名前はすべて読む。先頭がドットの名前は、エディタのタブ (`.draft.c`) でも、OS や道具の管理ファイル
 * (`.DS_Store`) でもありうるので、proof の名前と、同じフォルダの proof の対になりうるソースの名前だけを読む。
 * `__MACOSX/` の中の `._*` は macOS が ZIP に足すもので、どれも読まない。
 *
 * macOS の `._main_proof.json` (`main_proof.json` の付属ファイル) は、名前だけではタブ `._main.c` の proof と区別
 * できないので、この判定は通る。中身を読んだら `isAppleDoubleFile` で除く。
 */
export function submissionEntryFilter(paths: Iterable<string>): (path: string) => boolean {
  /** proof のあるフォルダ + base */
  const proofBases = new Set<string>();
  for (const path of paths) {
    const { dir, file } = splitPath(path);
    const proof = parseProofName(file);
    if (proof) proofBases.add(dir + proof.base);
  }
  return (path) => {
    const { dir, file } = splitPath(path);
    if (!file.startsWith('.')) return true;
    if (path.startsWith('screenshots/') || `/${dir}`.includes('/__MACOSX/')) return false;
    return parseProofName(file) !== null || proofBaseCandidates(file).some((base) => proofBases.has(dir + base));
  };
}

/** AppleDouble の先頭の 4 バイト (どれも ASCII の範囲なので、UTF-8 で復号しても同じ並び) */
const APPLE_DOUBLE_MAGIC = '\u0000\u0005\u0016\u0007';

/** macOS が `<名前>` の隣に作る `._<名前>` (AppleDouble) か。`content` は中身のバイト列か、UTF-8 で復号した文字列 */
export function isAppleDoubleFile(path: string, content: Uint8Array | string): boolean {
  if (!splitPath(path).file.startsWith('._')) return false;
  const head = content.slice(0, APPLE_DOUBLE_MAGIC.length);
  return (typeof head === 'string' ? head : String.fromCharCode(...head)) === APPLE_DOUBLE_MAGIC;
}

/** 証明の対象外の添付を入れるフォルダ。画像 (`screenshots/`) と、授業の生成物 (`outputs/`。ADR-0715 / #1258) */
const ATTACHMENT_FOLDERS = ['screenshots', CLASS_OUTPUTS_DIR] as const;

/**
 * パスが添付のフォルダ (`screenshots/`・`outputs/`) の中か。フォルダはどの深さでもよい (提出物を 1 段のフォルダに入れ直して
 * 圧縮した ZIP もある)。中のファイルはソースの候補にも、授業の一覧にもしない
 */
export function isInAttachmentFolder(path: string): boolean {
  return ATTACHMENT_FOLDERS.some((folder) => path.startsWith(`${folder}/`) || path.includes(`/${folder}/`));
}

/**
 * ZIP のエントリ名が、ソースの候補か (= proof でも付属物でもないか)。`submissionEntryFilter` を通したものに使う。
 *
 * 除くもの: ディレクトリ、`screenshots/` と授業の生成物 `outputs/` (#1258) の配下 (`isInAttachmentFolder`)、`.json`
 * (proof・`tab-switches.json`・授業の一覧 `attachments.json` など)、README
 * (`README.md` / `README.ja.md`。editor が同梱する)、問題文 (`<base>_problem.md` / `<base>_problem_<N>.md`。
 * 授業・課題で editor が同梱する証明の対象外の写し。#778。名前の規則は `exportNaming.ts`)、バイナリ、先頭がドットで
 * ソースの名前の形 (言語の拡張子で終わる) でないもの。
 * 問題文の形に当たらない `.md` (`notes.md` など) はソースの候補のまま (editor のソースは `.md` で終わらないので、
 * 期待名に当たらず孤立ソースの警告になる)。
 */
export function isSubmissionSourceEntry(path: string): boolean {
  if (path.endsWith('/')) return false;
  if (isInAttachmentFolder(path)) return false;
  const file = splitPath(path).file;
  if (file === '') return false;
  if (file.startsWith('.') && proofBaseCandidates(file).length === 0) return false;
  if (/\.json$/i.test(file)) return false;
  if (/^README(?:\.[A-Za-z-]+)?\.md$/i.test(file)) return false;
  if (/_problem(?:_\d+)?\.md$/i.test(file)) return false;
  if (isBinaryFile(file)) return false;
  return true;
}

/**
 * タブ名を直さずに (`exportTabName`) 名前を付けた、#1220 より前の ZIP の proof か。直すと変わる名前のタブの proof だけで
 * 分かる。proof の名前で見分け、どちらの付け方でも同じ名前のとき (`main.a\b` はどちらも `main_proof.json`) と、
 * 付け替えられた名前のときは、以前の付け方の名前のソースがあるかで決める。
 */
function isNamedBefore1220(proof: NamedProof, hasSource: (name: string) => boolean): boolean {
  const now = exportTabName(proof.filename);
  if (now === proof.filename) return false;
  const baseNow = proofBaseName(now);
  // 以前の名前に `/` があると、ZIP を読んだときにフォルダに分かれる (`../` は読む側で落ちる)
  const baseBefore = splitPath(proofBaseName(proof.filename)).file;
  if (baseNow !== baseBefore) {
    if (proof.base === baseNow) return false;
    if (proof.base === baseBefore) return true;
  }
  return hasSource(withLanguageExtension(proof.filename, proof.language));
}

/**
 * 1 つのフォルダ (= 1 回の export) の proof の期待ソース名を決める (入力 `proofs` での位置 → 名前)。
 *
 * `named` は名前の分かる proof の全部 (proof の名前の順)。そのうち `isPairable` でないもの (欠番の後など、対を
 * 決められない proof) の名前は返さず、使われている名前として番号を飛ばすのにだけ使う。
 *
 * **#1180 より前の ZIP**: 以前の editor は、拡張子込みの名前ごとに数えるだけで番号を付け、別のタブの実名と重なると
 * ソースを上書きした。いまの付け方の名前のソースが ZIP に無い proof と、以前の付け方でそれと同じ名前になる proof は、
 * 拡張子込みの名前が同じ proof の組ごと、以前の付け方の名前で読む (名前がぶつかった proof は呼び出し側が `ambiguous`
 * にする)。上書きされた ZIP はソースの数が足りないので、組の全部に、いまの付け方の名前が偶然そろうことは無い。
 * 以前の付け方で名前がぶつからない組では、どちらの付け方でも同じ名前になる。
 *
 * **#1220 より前の ZIP**: 以前の editor はタブ名を直さなかったので、`a\main` のソースは `a\main.c` のまま入っている。
 * そう書いた proof が 1 つでもあれば、フォルダの全部をタブ名のままで読む (1 回の export の中で付け方は混ざらない)。
 */
function expectedSourceNames(
  proofs: readonly NamedProof[],
  isPairable: (index: number) => boolean,
  hasSource: (name: string) => boolean
): Map<number, string> {
  const named = proofs.some((proof) => isNamedBefore1220(proof, hasSource))
    ? proofs
    : proofs.map((proof) => ({ ...proof, filename: exportTabName(proof.filename) }));
  const planned = numberExportFilenames(named);
  const counts = new Map<string, number>();
  const candidates = named.flatMap((proof, i) => {
    if (!isPairable(proof.index)) return [];
    const unnumbered = withLanguageExtension(proof.filename, proof.language);
    const n = counts.get(unnumbered) ?? 0;
    counts.set(unnumbered, n + 1);
    const before1180 = n === 0 ? unnumbered : withSourceNumber(unnumbered, n);
    return [{ index: proof.index, unnumbered, current: planned[i]!.source, before1180 }];
  });

  const missing = new Set(candidates.filter((c) => !hasSource(c.current)).map((c) => c.before1180));
  const readAsBefore = new Set(candidates.filter((c) => missing.has(c.before1180)).map((c) => c.unnumbered));
  return new Map(candidates.map((c) => [c.index, readAsBefore.has(c.unnumbered) ? c.before1180 : c.current]));
}

/**
 * proof 群と同梱ソース群を対応規則 (ファイル先頭のコメント参照) で対にして照合する。純関数。
 */
export function matchSubmissionSources(input: MatchSubmissionSourcesInput): SubmissionReport {
  const sourceByPath = new Map<string, Uint8Array>();
  for (const s of input.sources) sourceByPath.set(s.path, s.bytes);

  // proof の名前の順 (同じ base の中ではタブの順) に並べる。読めない proof も欠番として混ぜる。
  const slots: ProofSlot[] = [
    ...input.proofs.map((p, index) => ({ index, path: p.path, ...parseProofPath(p.path) })),
    ...(input.unreadableProofPaths ?? []).map((path) => ({ index: -1, path, ...parseProofPath(path) })),
  ].sort(compareSlots);

  const pairs: Array<SubmissionPair | undefined> = new Array(input.proofs.length).fill(undefined);
  const expectedOf: Array<string | undefined> = new Array(input.proofs.length).fill(undefined);
  const namedByDir = new Map<string, NamedProof[]>();

  // グループ (dir + base) ごとに、番号の連続性と「名前を知れないタブが先にあるか」を追う。
  let groupKey = '';
  let nextN = 0;
  let unknownBefore = false;
  for (const slot of slots) {
    const key = `${slot.dir}\u0000${slot.base}`;
    if (key !== groupKey) {
      groupKey = key;
      nextN = 0;
      unknownBefore = false;
    }
    if (slot.n !== nextN) unknownBefore = true; // 欠番 (proof が抜かれた) か重複した番号
    nextN = slot.n + 1;

    if (slot.index < 0) {
      unknownBefore = true; // 読めない proof: そのタブの名前を知れない
      continue;
    }

    const proof = input.proofs[slot.index]!;
    if (typeof proof.filename === 'string') {
      // language が文字列でなければ未知の言語 (拡張子 txt) 扱い。
      const language = typeof proof.language === 'string' ? proof.language : '';
      const named = namedByDir.get(slot.dir) ?? [];
      named.push({ index: slot.index, filename: proof.filename, language, base: slot.base });
      namedByDir.set(slot.dir, named);
    }
    if (typeof proof.filename !== 'string' || typeof proof.content !== 'string') {
      pairs[slot.index] = {
        proofPath: proof.path,
        status: 'uncheckable',
        reason: 'proof has no filename or content to compare',
      };
      unknownBefore = true;
      continue;
    }
    if (unknownBefore) {
      pairs[slot.index] = {
        proofPath: proof.path,
        status: 'ambiguous',
        reason:
          'an earlier proof in the same name group is unreadable or missing, so the source name cannot be determined',
      };
    }
  }

  for (const [dir, named] of namedByDir) {
    const names = expectedSourceNames(
      named,
      (index) => pairs[index] === undefined,
      (name) => sourceByPath.has(`${dir}${name}`)
    );
    for (const [index, name] of names) expectedOf[index] = `${dir}${name}`;
  }

  // 期待名が複数の proof に衝突していたら、どれがどのソースの対か決められない。
  const claimCount = new Map<string, number>();
  for (const expected of expectedOf) {
    if (expected !== undefined) claimCount.set(expected, (claimCount.get(expected) ?? 0) + 1);
  }

  const claimed = new Set<string>();
  input.proofs.forEach((proof, i) => {
    if (pairs[i]) return;
    const expected = expectedOf[i]!;
    claimed.add(expected);
    if ((claimCount.get(expected) ?? 0) > 1) {
      pairs[i] = {
        proofPath: proof.path,
        status: 'ambiguous',
        expectedSource: expected,
        reason: 'more than one proof expects the same source file',
      };
      return;
    }
    const bytes = sourceByPath.get(expected);
    if (bytes === undefined) {
      pairs[i] = { proofPath: proof.path, status: 'missing-source', expectedSource: expected };
      return;
    }
    const content = ENCODER.encode(proof.content as string);
    if (bytesEqual(bytes, content)) {
      pairs[i] = { proofPath: proof.path, status: 'match', expectedSource: expected };
      return;
    }
    pairs[i] = {
      proofPath: proof.path,
      status: 'mismatch',
      expectedSource: expected,
      mismatch: {
        proofContentBytes: content.length,
        sourceBytes: bytes.length,
        firstDifferenceOffset: firstDifference(bytes, content),
      },
    };
  });

  const orphanSources = input.sources
    .map((s) => s.path)
    .filter((path) => !claimed.has(path))
    .sort();

  return { pairs: pairs as SubmissionPair[], orphanSources, sourceCount: input.sources.length };
}

/**
 * 1 件の結論の重さ。CLI (exit code) と web (タブの status) がどちらもこれを使う。
 * `uncheckable` は、ZIP に採点対象になりうるソースがあるときだけ failure
 * (proof から `content` を抜けば比較を避けられる、を塞ぐ)。
 */
export function submissionSeverity(report: SubmissionReport, pair: SubmissionPair): SubmissionSeverity {
  switch (pair.status) {
    case 'match':
      return 'ok';
    case 'mismatch':
    case 'ambiguous':
      return 'failure';
    case 'missing-source':
      return 'warning';
    case 'uncheckable':
      return report.sourceCount > 0 ? 'failure' : 'warning';
  }
}
