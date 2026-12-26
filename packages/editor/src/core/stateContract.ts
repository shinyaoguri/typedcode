/**
 * 状態契約 (packages/editor/AGENTS.md「状態契約」) のうち、DOM の 1 要素に閉じないもの。
 *
 * - `html[data-app-state]`: アプリの段階
 * - `html[data-cap-screenshots]` / `[data-cap-fullscreen-tracking]` / `[data-cap-pre-export-best-effort]`:
 *   `.tcclass` の方針 (#645) と SEB モード (#1054) が決める 3 つの実効の能力 (`true` / `false`)
 * - `html[data-seb-mode]` / `[data-page-exits]`: 開いた試験と SEB の関係と、外へ移る導線を出すか (#1054)
 * - `html[data-external-text]`: 外からの貼り付けとドロップの扱い (#1322)
 * - `window.__tcTestSnapshot` (dev 限定): E2E が DOM の契約と突き合わせる内部状態の写し
 *
 * E2E は翻訳テキストや CSS クラスではなくこれを読む (ADR-0034)。値や形を変えるときは
 * packages/e2e の読み手 (`tests/helpers/app.ts` の `EditorApp`) と同じ PR で変える。
 */

import type { MonacoEditor } from '../editor/types.js';
import { assistItemsTurnedOff } from '../editor/typingAssist.js';
import { externalTextCondition, typingAssistOf, type InputConditions } from './inputConditions.js';
import type { ModeCapabilities, SebMode } from './mode.js';
import type { TabProofSpec } from '../config/proofSpec.js';
import type { TabState } from '../ui/tabs/TabManager.js';
import { tabFullFilename } from '../ui/tabs/TabUIController.js';

/**
 * アプリの段階。
 * - `initializing`: 起動処理中 (利用規約・画面共有の選択・復旧ダイアログもここに含む)
 * - `not-found`: 未知パスの「このページはありません」画面 (#644。エディタは初期化しない)
 * - `gate`: 試験のスタートゲート (`ExamStartGate`) で解錠を待っている
 * - `ready`: 編集できる状態 (タブ 0 本のウェルカム画面を含む)
 *
 * 起動を途中で止める画面 (別タブで起動中・未対応ブラウザ・認証失敗) では `initializing` のまま残る。
 * 何で止まったかは `data-dialog` で見る。
 */
export type AppState = 'initializing' | 'not-found' | 'gate' | 'ready';

export function setAppState(state: AppState, root: HTMLElement = document.documentElement): void {
  root.dataset.appState = state;
}

export function getAppState(root: HTMLElement = document.documentElement): AppState | null {
  return (root.dataset.appState as AppState | undefined) ?? null;
}

/**
 * 方針 (#645) が決める 3 つの実効の能力を `html` に出す。起動時に 1 回呼ぶ (以降は変わらない。#646)。
 * E2E は入口 (`/class` `/assignment`) と方針の組み合わせで能力が同じになることをこれで見る。
 */
export function setCapabilityContract(
  caps: Pick<ModeCapabilities, 'screenshots' | 'fullscreenTracking' | 'preExportBestEffort'>,
  root: HTMLElement = document.documentElement
): void {
  root.dataset.capScreenshots = String(caps.screenshots);
  root.dataset.capFullscreenTracking = String(caps.fullscreenTracking);
  root.dataset.capPreExportBestEffort = String(caps.preExportBestEffort);
}

/**
 * 開いた試験と Safe Exam Browser の関係 (`data-seb-mode`) と、外へ移る導線を出すか (`data-page-exits` = `shown` / `hidden`) を
 * `html` に出す (#1054)。どちらも起動時に 1 回決まり、変わらない。
 */
export function setSebContract(
  sebMode: SebMode,
  allowsPageExits: boolean,
  root: HTMLElement = document.documentElement
): void {
  root.dataset.sebMode = sebMode;
  root.dataset.pageExits = allowsPageExits ? 'shown' : 'hidden';
}

/**
 * 外からの貼り付けとドロップの扱いを `html[data-external-text]` (#1322)、切ってある補助を `html[data-assist-off]` (#1323) に
 * 出す。試験・授業・課題のタブを開くときに 1 回決まり、変わらない。
 */
export function setInputConditionsContract(
  conditions: InputConditions,
  root: HTMLElement = document.documentElement
): void {
  root.dataset.externalText = externalTextCondition(conditions);
  root.dataset.assistOff = assistItemsTurnedOff(typingAssistOf(conditions)).join(' ');
}

/** `__tcTestSnapshot` のタブ 1 本分。filename は DOM の `data-filename` と同じ拡張子込みの名前。 */
export interface TestSnapshotTab {
  id: string;
  filename: string;
  language: string;
  content: string;
  totalEvents: number;
  pendingCount: number;
  currentHash: string | null;
  /** タブの記録の仕様 (#937。作成時に決まり変わらない) */
  proofSpec: TabProofSpec;
  /** タブの列にあるか。false は閉じたファイル (#1311) */
  open: boolean;
}

export interface TestSnapshot {
  appState: AppState | null;
  /** アクティブなタブの id。開いているタブが 0 本なら null */
  activeTabId: string | null;
  /** 閉じたファイルも含む (`TabManager.getAllTabs()` = tabOrder 順) */
  tabs: TestSnapshotTab[];
}

/** スナップショットの材料。TabManager の一部だけを要求してテストで差し替えられるようにする */
export interface SnapshotSource {
  getAllTabs(): Pick<TabState, 'id' | 'filename' | 'language' | 'model' | 'typingProof' | 'closed'>[];
  getActiveTab(): Pick<TabState, 'id'> | null;
}

/** 件数・待ち数・ハッシュは events を走査しない getRecordingStatus で読む (値は getStats と同じ。#1088) */
export function buildTestSnapshot(source: SnapshotSource | null, appState: AppState | null): TestSnapshot {
  const tabs = (source?.getAllTabs() ?? []).map((tab): TestSnapshotTab => {
    const stats = tab.typingProof.getRecordingStatus();
    return {
      id: tab.id,
      filename: tabFullFilename(tab),
      language: tab.language,
      content: tab.model.getValue(),
      totalEvents: stats.totalEvents,
      pendingCount: stats.pendingCount,
      currentHash: stats.currentHash,
      proofSpec: tab.typingProof.spec,
      open: !tab.closed,
    };
  });
  return { appState, activeTabId: source?.getActiveTab()?.id ?? null, tabs };
}

declare global {
  interface Window {
    /** E2E 専用 (dev ビルドのみ)。本番ビルドでは undefined (production-build.spec が見張る) */
    __tcTestSnapshot?: () => TestSnapshot;
    /** E2E 専用 (dev ビルドのみ)。現在の選択位置に単一の executeEdits を適用する */
    __tcTestInsertBlock?: (text: string) => void;
    /** E2E 専用 (dev ビルドのみ)。改造クライアントの再現: 任意内容の templateInjection を記録し、内容変更を記録せずにモデルを差し替える (#718) */
    __tcTestForgeTemplateInjection?: (content: string) => Promise<void>;
    /** E2E 専用 (dev ビルドのみ)。Monaco の変更イベントを読む・画面から起こせない編集を起こすためのエディタ本体 (#1139) */
    __tcTestEditor?: MonacoEditor;
  }
}
