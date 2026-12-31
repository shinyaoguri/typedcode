/**
 * モードルーティングと能力モデル (ADR-0011)。
 *
 * TypedCode は演習授業の全工程で使う: casual(素のエディタ) / class(授業) /
 * assignment(課題) / exam(試験)。**モードは URL パスから確定**する
 * (`/exam` `/class` `/assignment`、`/` は casual、配布物の作業スペースは `/w/class/…` が方針から (#646)、`/w/exam/…` が exam (#889))。
 * 先頭に SEB 用の接頭辞 `/seb` が付いていても、開くモードと保存領域は同じ (#1049。`entryPrefix.ts`)。
 * sticky フラグは持たない (path はリロードで永続するため)。試験の整合性は封印パッケージの暗号束縛 (ADR-0006)
 * が担保するので、モードに「閉じ込める」必要はない。
 *
 * 実装状況 (ADR-0011 PR1–3, develop マージ済み): routing + 能力モデル + exam の path 化 +
 * proof への mode 記録、能力差の実配線 (assignment はスクショ off 等)、storage の
 * 名前空間化 (core/storageKeys.ts。配布物は作業スペースごと = #646 / ADR-0062、#889 / ADR-0063) まで完了。
 * **class 固有の能力 (ADR-0014)**: 問題表示 (problemPanel) + 受動的 fullscreen 記録
 * (fullscreenTracking + fullscreenBanner=false) を実装。問題は平文 `.tcclass` で配布
 * (tier ① 自己申告、封印なし・root 束縛なし)。監督は教室の物理在室で担保。
 * **未実装の繰り越し**: assignment 固有の問題配布 UX、per-student variant (tier ② 署名記述子)。
 */

import type { ClassPolicy } from '@typedcode/shared';
import { SEB_ENTRY_PREFIX, splitEntryPrefix, type EntryPrefix } from './entryPrefix.js';
import {
  classWorkspaceFromPath,
  examWorkspaceFromPath,
  type ClassWorkspace,
  type ExamWorkspace,
  type StorageNamespace,
} from './workspace.js';

export type EditorMode = 'casual' | 'class' | 'assignment' | 'exam';

/** proof に記録する mode 文字列 (shared の ExportedProof.mode と一致させる) */
export const ALL_EDITOR_MODES: readonly EditorMode[] = ['casual', 'class', 'assignment', 'exam'];

/** モードごとの能力 (単一の真実源)。全フラグが各消費者で実配線済み (ADR-0011 PR2)。 */
export interface ModeCapabilities {
  /** 封印問題 + 監督コード + 根束縛 (ExamStartGate)。exam のみ。 */
  sealedProblem: boolean;
  /** スクリーンショット捕捉を許すか。 */
  screenshots: boolean;
  /** スクリーンショットを起動時に勧誘 (画面共有ダイアログ) するか。
   *  false でも screenshots が真なら tracker は作られ、後からバナーでオプトイン可能 (ADR-0015)。 */
  promptScreenShareAtStart: boolean;
  /** フルスクリーン状態を記録するか (ADR-0008)。 */
  fullscreenTracking: boolean;
  /**
   * 非フルスクリーン時に警告バナー + 「フルスクリーンで受験」要求ボタンを出すか。
   * exam は要求 (true)、class は受動記録のみ (false, ADR-0014)。
   */
  fullscreenBanner: boolean;
  /** タブの追加/削除を源流ロック (ADR-0010)。 */
  tabLock: boolean;
  /** 左の汎用 DL メニューを隠し、問題パネルの DL に一本化する。 */
  unifyDownloadToProblemPanel: boolean;
  /** 問題パネル (問題表示 + ログ DL)。 */
  problemPanel: boolean;
  /** export 前 Turnstile を best-effort 化 (サーバを critical path に置かない)。 */
  preExportBestEffort: boolean;
  /**
   * 提出前セルフレビュー (ADR-0022): export 時に自分のプロセス要約を確認し、
   * 任意の振り返りノートをチェーンへ記録するステップを出すか。
   * exam は時間圧迫を避けて off (記録自体は他モードと同一フォーマット)。
   */
  selfReview: boolean;
  /**
   * C / C++ の実行に入力ファイルを渡し、生成物を取り出せるか (#705)。自由利用の casual だけ。授業・課題・試験では
   * 配布と提出の契約 (#715) が決まるまで出さず、実行にも渡さない。
   */
  runFiles: boolean;
  /**
   * C の入口のタブごとに、一緒にコンパイルするほかの C のタブ (`.c` / `.h`) を選べるか (#713 / ADR-0066)。自由利用の
   * casual だけ。授業・課題・試験では配布と提出の単位 (#646・#715 の後) が決まるまで出さず、実行は単一ファイルのまま。
   */
  programSources: boolean;
  /**
   * p5.js のスケッチ (描画の実行) を選んで動かせるか (#1295 / ADR-0706)。自由利用の casual だけ。授業・課題・試験は素材の配布と
   * 提出が決まっていないので出さない。SEB の中でも出さない (`capabilitiesWithSeb`)
   */
  sketch: boolean;
  /**
   * C のタブのターミナルで `gcc`・`./main`・`ls` などを打てるか (#1619 / ADR-1619)。試験では出さない (受験者が使える手段を
   * 増やすので、別に決める)。授業・課題では、表示中のタブと、その問題の教材だけを見せる
   */
  shell: boolean;
}

/**
 * 通常モード (casual): 素のエディタ・個人/デモ・**最低保証** (ADR-0015)。
 * スクショは使える (screenshots:true) が**起動時に勧誘しない** (promptScreenShareAtStart:false) —
 * オプトアウト状態で始まり、バナーから後で有効化できる。利用規約モーダルも出さない (main.ts 側で分岐)。
 */
const CASUAL: ModeCapabilities = {
  sealedProblem: false,
  screenshots: true,
  promptScreenShareAtStart: false,
  fullscreenTracking: false,
  fullscreenBanner: false,
  tabLock: false,
  unifyDownloadToProblemPanel: false,
  problemPanel: false,
  preExportBestEffort: false,
  selfReview: true,
  runFiles: true,
  programSources: true,
  sketch: true,
  shell: true,
};

const EXAM: ModeCapabilities = {
  sealedProblem: true,
  screenshots: true,
  promptScreenShareAtStart: true,
  fullscreenTracking: true,
  fullscreenBanner: true,
  tabLock: true,
  unifyDownloadToProblemPanel: true,
  problemPanel: true,
  preExportBestEffort: true,
  selfReview: false,
  runFiles: false,
  programSources: false,
  sketch: false,
  shell: false,
};

/**
 * 授業モード (class): 監督下だが**封印しない** (問題は公開。ADR-0011 §3 / ADR-0014)。
 * casual に対し **問題表示** (problemPanel) と **受動的 fullscreen 記録** (fullscreenTracking、
 * ただし要求バナーは出さない = fullscreenBanner:false) を足す。タブは緩 (tabLock:false)、
 * 汎用 DL も残す (unify:false)。教室・多人数・不安定網ゆえ export は best-effort 化する。
 * 問題は平文 `.tcclass` で配布し root 束縛は持たない (tier ① 自己申告)。
 */
const CLASS: ModeCapabilities = {
  sealedProblem: false,
  screenshots: true,
  promptScreenShareAtStart: true,
  fullscreenTracking: true,
  fullscreenBanner: false,
  tabLock: false,
  unifyDownloadToProblemPanel: false,
  problemPanel: true,
  preExportBestEffort: true,
  selfReview: true,
  runFiles: false,
  programSources: false,
  sketch: false,
  shell: true,
};

/**
 * 課題モード (assignment): 持ち帰り・プライバシー重視。CASUAL から **screenshots を off** に
 * する (自宅画面のキャプチャを避ける。ADR-0011)。封印なし。**問題パネルは持つ** (ADR-0015) —
 * 平文 `.tcclass` を「問題を読み込む」からいつでも取り込める (class と同じ非封印 tier ①)。
 */
const ASSIGNMENT: ModeCapabilities = {
  ...CASUAL,
  screenshots: false,
  problemPanel: true,
  runFiles: false,
  programSources: false,
  sketch: false,
};

/**
 * 能力マトリクス (ADR-0011 / ADR-0014)。
 *
 * - **class は問題表示 + 受動 fullscreen** を持つ (監督は教室の物理在室で担保。封印なし)。
 * - **assignment は screenshots off** (プライバシー)。
 * - **exam** だけが封印問題・根束縛・厳格な能力 (tabLock/fullscreen 要求/preExport best-effort) を持つ。
 */
export const MODE_CAPABILITIES: Record<EditorMode, ModeCapabilities> = {
  casual: CASUAL,
  class: CLASS,
  assignment: ASSIGNMENT,
  exam: EXAM,
};

/**
 * ルート (#644。ADR-0015 のランディングを置き換え): エディタモードに加え `'not-found'` を持つ。
 * `/` (と互換の `/casual`) は練習 (casual) のエディタを直接開く。**未知パスは黙って casual にせず**
 * `'not-found'` に落とす — タイポ (`/exsm` 等) で「試験のつもりが練習」になる事故を防ぐ (ADR-0015 から引き継ぐ)。
 * 配布物の作業スペース (`/w/class/…` = #646、`/w/exam/…` = #889) の URL が壊れているときも同じ (別の作業スペースに記録を混ぜない)。
 */
export type Route = 'not-found' | EditorMode;

/**
 * 開いた場所 (#646)。mode・保存領域の名前空間・作業スペースの方針は、ここで URL から同期的に決まる。
 * `main.ts` がタブを作る前に 1 回だけ解決する (typing-proof@2 は mode を root に束縛し、後から変えられない)。
 */
export interface EditorLocation {
  mode: EditorMode;
  namespace: StorageNamespace;
  /** 授業・課題の配布物の作業スペース。それ以外 (入口 `/` `/class` `/assignment` `/exam` と試験) では null */
  classWorkspace: ClassWorkspace | null;
  /** 試験の作業スペース (#889)。それ以外 (入口の `/exam` を含む) では null */
  examWorkspace: ExamWorkspace | null;
  /** 開いた URL の接頭辞 (#1049)。ここから別の作業スペースへ移る URL は、これを引き継いで作る */
  entryPrefix: EntryPrefix;
}

/** 入口ごとの従来の名前空間 (ADR-0011)。casual は接尾辞なし (既存のセッションを移さずに開くため) */
export function modeNamespace(mode: EditorMode): StorageNamespace {
  return mode === 'casual' ? '' : `-${mode}`;
}

/** URL パスから開く場所を決める。知らないパス・壊れた作業スペースの URL は null (エディタを起動しない)。 */
export function resolveEditorLocation(pathname: string): EditorLocation | null {
  const { entryPrefix, rest } = splitEntryPrefix(pathname);
  const classWorkspace = classWorkspaceFromPath(rest);
  if (classWorkspace) {
    const { mode, namespace } = classWorkspace;
    return { mode, namespace, classWorkspace, examWorkspace: null, entryPrefix };
  }
  const examWorkspace = examWorkspaceFromPath(rest);
  if (examWorkspace) {
    return { mode: 'exam', namespace: examWorkspace.namespace, classWorkspace: null, examWorkspace, entryPrefix };
  }
  const mode = entryModeFromPath(rest);
  return mode && { mode, namespace: modeNamespace(mode), classWorkspace: null, examWorkspace: null, entryPrefix };
}

/**
 * 多重起動の検出 (`SingleInstanceGuard`) の名前。作業スペースごとに分け、同じ作業スペースだけを二重起動とみなす。
 * 入口では mode の id のまま (前の版のエディタと同じロックを取り合う必要がある)。
 */
export function instanceGuardName(location: EditorLocation): string {
  return location.classWorkspace || location.examWorkspace ? location.namespace.slice(1) : location.mode;
}

/** URL パスからルートを確定する。`/`・`/casual` → 'casual'、未知 → 'not-found'。 */
export function resolveRoute(pathname: string): Route {
  return resolveEditorLocation(pathname)?.mode ?? 'not-found';
}

/** 入口のパスの先頭セグメントからモードを決める。入口でなければ null */
function entryModeFromPath(pathname: string): EditorMode | null {
  const seg = pathname.replace(/^\/+/, '').split('/')[0]?.toLowerCase() ?? '';
  switch (seg) {
    case '':
    case 'casual':
      return 'casual';
    case 'class':
      return 'class';
    case 'assignment':
      return 'assignment';
    case 'exam':
      return 'exam';
    default:
      return null; // 未知パスはエディタを起動しない
  }
}

export function capabilitiesFor(mode: EditorMode): ModeCapabilities {
  return MODE_CAPABILITIES[mode];
}

// ========================================
// `.tcclass` の方針 (#645)
// ========================================

// 方針のプリセット (`CLASS_POLICY_PRESETS` / `ClassPolicyPreset`) は shared が持つ。/author が配布物に書く値で、
// 入口の能力 (`/class`・`/assignment`) と一致することは `__tests__/mode.classPolicy.test.ts` が見張る。

/** 方針を持つ `.tcclass` を読み込むモードか (平文の問題を読み込む授業/課題だけ。試験・練習は方針を見ない)。 */
export function acceptsClassPolicy(mode: EditorMode): boolean {
  const caps = MODE_CAPABILITIES[mode];
  return caps.problemPanel && !caps.sealedProblem;
}

/**
 * 入口 (`mode`) の能力に、読み込んだ `.tcclass` の方針を重ねた実効の能力 (#645)。
 * 方針が無い (旧ファイル・未読込) ときは入口の能力そのまま。方針は 3 つの能力を上書きし、
 * 起動時の画面共有の勧誘はスクリーンショットを撮るときだけ出す (class / assignment の現行値と一致する)。
 * 方針を受け付けないモード (`acceptsClassPolicy` が偽) では方針を無視する。
 */
export function capabilitiesWithPolicy(mode: EditorMode, policy: ClassPolicy | null): ModeCapabilities {
  const base = MODE_CAPABILITIES[mode];
  if (!policy || !acceptsClassPolicy(mode)) return base;
  return {
    ...base,
    screenshots: policy.screenshots,
    promptScreenShareAtStart: policy.screenshots,
    fullscreenTracking: policy.fullscreenTracking,
    preExportBestEffort: policy.preExportBestEffort,
  };
}

// ========================================
// Safe Exam Browser (SEB) モード (#1054 / ADR-0064 の Decision 4・5)
// ========================================

/**
 * 開いた試験・授業・課題と SEB の関係。起動時に 1 回だけ決め、起動後に変えない (方針 #645 / #646 と同じ。違うファイルを選んだら
 * ページを読み込み直して決め直す)。
 * - `off`: 配布物が SEB を求めない (または配布物の作業スペースでない)
 * - `inside`: SEB を求める問題を、SEB の中で開いた (SEB モード)
 * - `outside`: SEB を求める問題を、SEB の外で開いた。警告して `sebAbsent` を記録する
 */
export type SebMode = 'off' | 'inside' | 'outside';

/** 配布物の SEB の指定 (授業・課題は作業スペースの URL から。#1051) と、SEB の中か (`app/browserSupport.ts` の `isInsideSafeExamBrowser`) から決める */
export function decideSebMode(sebRequired: boolean, insideSeb: boolean): SebMode {
  if (!sebRequired) return 'off';
  return insideSeb ? 'inside' : 'outside';
}

/**
 * SEB モードの能力。SEB の中では SEB が他のアプリと別タブを封じるので、撮影・画面共有・フルスクリーンを求めず、記録もしない
 * (ADR-0064 の Decision 4。フォーカスと可視性の記録は能力に関係なく残る)。SEB の外では能力を変えない (Decision 5。証拠は
 * SEB の指定が無いときより弱くならない)。入口と方針で決めた能力 (`capabilitiesWithPolicy`) の上に重ねる。
 * p5.js のスケッチ (#1295) だけは、試験でなくても SEB で開いていれば (`insideSeb`) 出さない。
 */
export function capabilitiesWithSeb(
  capabilities: ModeCapabilities,
  sebMode: SebMode,
  insideSeb = sebMode === 'inside'
): ModeCapabilities {
  const caps = insideSeb ? { ...capabilities, sketch: false } : capabilities;
  switch (sebMode) {
    case 'off':
    case 'outside':
      return caps;
    case 'inside':
      return {
        ...caps,
        screenshots: false,
        promptScreenShareAtStart: false,
        fullscreenTracking: false,
        fullscreenBanner: false,
      };
  }
}

/**
 * トップレベルで別のページへ移る導線 (外部リンク・別アプリへのリンク) を出すか。SEB には戻るボタンが無く、移ると受験に
 * 戻れない (ADR-0064 の Decision 4)。SEB 用の入口 (`/seb/…`。beta の印の安定版へのリンクも出さない = #1103) と SEB モードでは出さない。
 */
export function allowsPageExits(entryPrefix: EntryPrefix, sebMode: SebMode): boolean {
  return entryPrefix !== SEB_ENTRY_PREFIX && sebMode !== 'inside';
}
