/**
 * 試験モード (ADR-0006) の型定義
 *
 * - `ExamPackageManifest`: 配布される封印問題パッケージ (`*.tcexam`, JSON)。平文メタ +
 *   Argon2id KDF パラメータ + AES-256-GCM 暗号文 + ECDSA-P256 署名。
 * - `ExamProofBlock`: エクスポートされる proof の `exam` ブロック (exam モード時のみ)。
 *
 * イベントデータ (`ExamOpenedEventData`) は他のイベント型に合わせて `events.ts` に置く。
 */

import type { SignedCheckpointAlgorithm } from './signedCheckpoint.js';
import type { TemplateFileDefinition } from './template.js';

/** Argon2id KDF パラメータ */
export interface ExamKdfParams {
  /** メモリコスト (KiB)。ADR 既定 65536 = 64 MiB */
  memKiB: number;
  /** 反復回数 (time cost)。ADR 既定 3 */
  iterations: number;
  /** 並列度 (lanes)。ADR 既定 1 */
  parallelism: number;
}

/** 鍵導出関数の記述 (現状 argon2id のみ) */
export interface ExamKdf {
  algorithm: 'argon2id';
  /** ソルト (hex, 16 bytes) */
  salt: string;
  params: ExamKdfParams;
}

/** 認証付き暗号 (現状 AES-256-GCM のみ) */
export interface ExamCipher {
  algorithm: 'AES-256-GCM';
  /** 初期化ベクトル (hex, 12 bytes) */
  iv: string;
  /** 暗号文 + GCM 認証タグ (base64) */
  ciphertext: string;
}

/**
 * 封印問題パッケージ (`*.tcexam`)。平文メタ + 暗号化問題 + 署名 (ADR-0006 §1)。
 *
 * `signature` は **`{signature, publicKeyJwk}` を除いた canonical core** に対する
 * ECDSA-P256 署名 (暗号文を含む全体にかかる)。`packageHash` も同じ core から計算する。
 */
export interface ExamPackageManifest {
  /** パッケージフォーマットバージョン */
  formatVersion: number;
  examId: string;
  problemId: string;
  /** per-student variant。v1 運用は単一問題 (null) */
  variant: string | null;
  kdf: ExamKdf;
  cipher: ExamCipher;
  /** 試験開始 (T0) の ISO 時刻 */
  releaseTime: string;
  /** 提出期限 (T1) の ISO 時刻 */
  deadline: string;
  allowed: { languages: string[] };
  keyId: string;
  algorithm: SignedCheckpointAlgorithm;
  /** 任意同梱の公開鍵 (long-term verifiability)。署名/packageHash の対象外 */
  publicKeyJwk?: JsonWebKey;
  /** canonical core に対する署名 (hex) */
  signature: string;
}

/**
 * `{signature, publicKeyJwk}` を除いた manifest の canonical core。
 * 署名入力と `packageHash` の双方がこの core を `deterministicStringify` して計算する。
 */
export type ExamPackageSigningCore = Omit<ExamPackageManifest, 'signature' | 'publicKeyJwk'>;

/**
 * 復号で確定する試験セッションの束縛コンテキスト。`TypingProof` が保持し、リロードを跨いで
 * 永続化され、`exportProof` で `ExamProofBlock` を組み立てるのに使う。startToken は正準形。
 */
export interface ExamSessionContext {
  examId: string;
  problemId: string;
  variant: string | null;
  /** SHA-256(deterministicStringify(signing core)) */
  packageHash: string;
  /**
   * 内容ハッシュ。v1(単一問題)は復号後平文全体の SHA-256、
   * v2(N問バンドル, ADR-0012)は per-problem の `computeBundleProblemHash`。
   */
  problemContentHash: string;
  /** 監督コード (正準形) */
  startToken: string;
  /**
   * root 束縛バージョン (ADR-0012)。`'v2'` のとき root に problemContentHash を連結する。
   * 省略/`'v1'` は単一問題 (ADR-0006) で従来どおり。
   */
  rootBinding?: string;
}

// ============================================================================
// 封印平文の構造化版 — N問バンドル (ADR-0012)
// ============================================================================

/** 封印平文の構造化 schema 識別子 (ADR-0012)。`problems[]` を持つ試験バンドル。 */
export type ExamBundleSchema = 'tcexam-exam/1';

/**
 * バンドル内の1問 (ADR-0012)。**1問 = 1タブ**で展開される。
 * `starter` は任意の単一スターターコードファイル (無ければ空タブ)。1問複数ファイルは現状非対応。
 */
export interface ExamBundleProblem {
  problemId: string;
  /** 問題文 (Markdown) */
  statement: string;
  /** スターターコード (任意)。`TemplateFileDefinition` を再利用 (テンプレート機能と共通)。 */
  starter?: TemplateFileDefinition;
  /**
   * 入出力例 (任意。#648 / ADR-0048)。受講者が自分で実行して見比べるための例で、判定には使わない。
   * 1 件以上のときだけ正準形 (問題ハッシュと封印) に入る。空配列は「無い」と同じ。
   */
  examples?: ProblemExample[];
}

/**
 * 問題の入出力例 1 件 (#648 / ADR-0048)。stdin を与えたら stdout になるはず、という対。
 * 比較規則 (改行や末尾空白の扱い) は持たない (段階 2 で決める)。
 */
export interface ProblemExample {
  /** 例の名前 (空でない)。 */
  name: string;
  /** 標準入力 (空文字 = 入力なし)。 */
  stdin: string;
  /** 期待する標準出力。 */
  stdout: string;
}

/**
 * 封印される平文の構造化版 (ADR-0012)。1つの `.tcexam` に N 問をバンドルし、
 * 解錠時に各 `problems[i]` を1タブへ展開する。`packageHash`(署名) が全体を覆い、
 * 各タブの束縛は per-problem `problemContentHash` (root v2) が担う。
 */
export interface ExamBundle {
  schema: ExamBundleSchema;
  problems: ExamBundleProblem[];
}

/**
 * 復号後平文を解釈した結果 (ADR-0012)。後方互換のため、構造化されていない平文は
 * 旧来の単一 Markdown 問題 (`legacy`) として扱う。
 */
export type DecodedExamPlaintext = { kind: 'bundle'; bundle: ExamBundle } | { kind: 'legacy'; statement: string };

// ============================================================================
// class モードの平文配布パッケージ (ADR-0014, tier ①)
// ============================================================================

/** class 配布パッケージ (`*.tcclass`) の schema 識別子 (ADR-0014)。 */
export type ClassPackageSchema = 'tcclass/1';

/** 教材ファイル入りの class 配布パッケージの schema 識別子 (ADR-0715)。教材が 1 件以上あるときだけ使う */
export type ClassPackageWithMaterialsSchema = 'tcclass/2';

/**
 * class モード (授業) の**平文・未封印**配布パッケージ (`*.tcclass`, JSON, ADR-0014)。
 *
 * exam の `.tcexam` と異なり**暗号化も署名も持たない** (tier ① 自己申告)。問題は公開前提で、
 * 監督は教室の物理在室が担保する。配布される `bundle` は exam と**同一の `ExamBundle` 構造**
 * (`tcexam-exam/1`) を平文のまま内包し、`parseExamBundle` を共有する。受講者は `/class` で
 * これを読み込み、各 `problems[i]` を1タブへ展開する (root 束縛なし)。
 */
export interface ClassPackage {
  schema: ClassPackageSchema;
  /** 授業/課題の識別子 (自己申告ラベル)。 */
  classId: string;
  allowed: { languages: string[] };
  /**
   * 教員が決める方針 (#645)。無いファイル (#645 より前に作ったもの) は、開いた入口 (`/class` / `/assignment`)
   * の能力のまま開く。ある場合は入口より優先する。
   */
  policy?: ClassPolicy;
  /** 問題バンドル (exam と共通の平文構造)。 */
  bundle: ExamBundle;
}

/**
 * `.tcclass` の方針 (#645)。授業と課題の違いだった 3 つの能力を、教員が配布物で決める。
 * 3 つとも必須の boolean で、欠けたもの・型の違うものは補完せずファイルごと拒否する (`parseClassPackage`)。
 * /author の「教室で実施」は `/class` の、「持ち帰り」は `/assignment` の能力値を書く。
 */
export interface ClassPolicy {
  /** 画面のスクリーンショットを撮るか (真なら読み込み時・起動時に画面共有の選択を出す) */
  screenshots: boolean;
  /** フルスクリーン状態を受動的に記録するか (要求バナーは出さない) */
  fullscreenTracking: boolean;
  /** export 前の人間確認 (Turnstile) を best-effort にするか (不達でも提出 ZIP を出す) */
  preExportBestEffort: boolean;
}

/**
 * 配布物に入れる教材ファイル 1 つ (ADR-0715 / docs/system-spec.md §4.8.1)。プログラムが読む入力ファイルで、
 * 問題 (`problemId`) ごとに持つ。`path` は作業ディレクトリからの相対パス (NFC)。中身はバイト列のまま
 */
export interface ClassMaterialInput {
  problemId: string;
  path: string;
  bytes: Uint8Array;
}

/** 読み込んだ教材ファイル。`sha256` は中身の SHA-256 (小文字の hex 64 桁) で、配布物に書かれた値と一致を確かめ済み */
export interface ClassMaterial extends ClassMaterialInput {
  sha256: string;
}

/**
 * 教材ファイル入りの class 配布パッケージ (`*.tcclass` の `tcclass/2`。ADR-0715)。`tcclass/1` と同じ形に、
 * 1 件以上の `materials` を足したもの。`tcclass/1` と別の型にして、教材を扱わない読み手が黙って教材を落とせないようにする
 */
export interface ClassPackageWithMaterials extends Omit<ClassPackage, 'schema'> {
  schema: ClassPackageWithMaterialsSchema;
  /** 1 件以上。並びは bundle の問題の順、同じ問題の中では `path` の UTF-16 コード単位の昇順 */
  materials: ClassMaterial[];
}

/** 入力の補助を切る指定を持つ class 配布パッケージの schema 識別子 (ADR-1315)。指定があるときだけ使う */
export type ClassPackageWithAssistSchema = 'tcclass/3';

/**
 * 入力の補助の指定。`true` は今と同じ、`false` は切る。弱めることだけができ、今より強い補助の値は無い。
 * 試験の `exam-package@2` の `input.assist` (ADR-1017) と同じ形
 */
export interface TypingAssistSetting {
  /** 補完の候補・引数のヒント */
  completion: boolean;
  /** 括弧・引用符・コメントの自動閉じと、選択範囲の囲み */
  brackets: boolean;
  /** 改行したときの字下げ */
  indent: boolean;
}

/**
 * 入力の補助の指定を持つ class 配布パッケージ (`*.tcclass` の `tcclass/3`。ADR-1315)。`tcclass/1` と同じ形に `assist` を
 * 足したもので、教材はあってもなくてもよい
 */
export interface ClassPackageWithAssist extends Omit<ClassPackage, 'schema'> {
  schema: ClassPackageWithAssistSchema;
  assist: TypingAssistSetting;
  /** 教材があるときだけ持つ (1 件以上。並びは `ClassPackageWithMaterials` と同じ) */
  materials?: ClassMaterial[];
}

/** SEB の指定を持つ class 配布パッケージの schema 識別子 (ADR-1051)。指定があるときだけ使う */
export type ClassPackageWithSebSchema = 'tcclass/4';

/**
 * `.tcclass` の SEB の指定。使ってよい SEB の設定を Config Key (64 桁の小文字 hex) で 1〜8 個並べる。
 * 試験の `exam-package@2` の `seb` と同じ形と規則。署名が無いので、指定そのものは学生が書き換えられる (tier ①)
 */
export interface ClassSebSetting {
  configKeys: string[];
}

/**
 * SEB の指定を持つ class 配布パッケージ (`*.tcclass` の `tcclass/4`。ADR-1051)。`tcclass/1` と同じ形に `seb` を
 * 足したもので、補助の指定と教材はあってもなくてもよい
 */
export interface ClassPackageWithSeb extends Omit<ClassPackage, 'schema'> {
  schema: ClassPackageWithSebSchema;
  seb: ClassSebSetting;
  /** 補助の指定があるときだけ持つ */
  assist?: TypingAssistSetting;
  /** 教材があるときだけ持つ (1 件以上。並びは `ClassPackageWithMaterials` と同じ) */
  materials?: ClassMaterial[];
}

/** 読み込んだ class 配布パッケージ (どの版でも) */
export type AnyClassPackage = ClassPackage | ClassPackageWithMaterials | ClassPackageWithAssist | ClassPackageWithSeb;

/** /author で選ぶ方針のプリセット。`classroom` = 教室で実施、`take-home` = 持ち帰り (#645)。値は `CLASS_POLICY_PRESETS` */
export type ClassPolicyPreset = 'classroom' | 'take-home';

/**
 * proof の `exam` ブロック (exam モード時のみ、ADR-0006 §4)。
 * grader がこのブロック + 公開 package だけで self-contained に検証できる。
 */
export interface ExamProofBlock {
  examProofVersion: number;
  examId: string;
  problemId: string;
  variant: string | null;
  /** SHA-256(deterministicStringify(signing core)) */
  packageHash: string;
  /** 復号後**平文**問題の SHA-256 (事前公開しない) */
  problemContentHash: string;
  /** 監督コード。T0 後は公開値。self-contained 検証用に保存 */
  startToken: string;
  /** root 束縛のバージョン (現状 'v1') */
  rootBinding: string;
}
