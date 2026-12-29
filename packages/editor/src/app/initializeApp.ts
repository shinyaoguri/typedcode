/**
 * 起動の段階の順序。**順序を決めるのはここだけ**で、各段階の中身は `main.ts` が渡す。
 *
 * 段階を引数で受けるのは、Monaco や DOM の無いユニットテストで順序を確かめるため (配線漏れは #132・#141・#978 で
 * 繰り返し起きた)。`Phase N` の番号はほかのコード・文書が参照するので変えない。
 */

import type { ClassProblems } from '../services/classMaterials.js';
import type { SingleInstanceGuard } from '../services/SingleInstanceGuard.js';
import type { SessionStorageService } from '../services/SessionStorageService.js';
import type { PreviousSessionState, SessionResolution } from './sessionResume.js';

/** Phase 1.5 で読んだもの */
export interface PreviousSession {
  service: SessionStorageService;
  state: PreviousSessionState;
}

/** 最初に出すタブを開いた段の結果 */
export interface InitialTabs {
  /** 作業スペースへ移ってきた配布物 (#646)。タブは Phase 10 の後で開く */
  pendingClassPackage: ClassProblems | null;
  /** 入口で選んだ問題パッケージと違う内容の、前の記録を再開したか (#889) */
  resumedAnotherExamPackage: boolean;
}

/** 起動の各段階。画面を出して起動を止める段階は、止めるときに null か false を返す */
export interface StartupStages {
  /** Phase 0: 二重起動を調べる。既に起動中なら画面を出して null */
  claimInstance(): Promise<SingleInstanceGuard | null>;
  /** Phase 0.5: 未対応ブラウザなら画面を出して false (#596) */
  checkBrowser(): boolean;
  /** Phase 1: 利用規約の確認 (ADR-0015) */
  confirmTerms(): Promise<void>;
  /** Phase 1.1: `/exam` で新しく始めるなら、ファイルを選ぶ段を出して false (#889) */
  passExamEntry(): Promise<boolean>;
  /** Phase 1.2: 空き容量の試験 (#626)。書けなくても、続けるを選べば進む */
  checkStorageCapacity(): Promise<void>;
  /** Phase 1.5: 保存領域を開き、前のセッションの状態を読む */
  readPreviousSession(): Promise<PreviousSession>;
  /** Phase 1.5: 画面共有の選択。許可が得られなければロック画面を出して false */
  prepareScreenshots(service: SessionStorageService): Promise<boolean>;
  /** Phase 2: 待たない準備 */
  startBackgroundPreparation(): void;
  /** Phase 2.5: 前のセッションを再開するか新しく始めるかを決める */
  resolveSession(previous: PreviousSession): Promise<SessionResolution>;
  /** Phase 3・4: デバイス情報を集めて TabManager を作り、タブを戻す。認証に失敗したら知らせて false */
  openTabManager(session: SessionResolution): Promise<boolean>;
  /** 初期化オーバーレイを消し、試験の解錠・問題文の再表示・練習の既定タブを行う。入口に戻すなら null */
  openInitialTabs(): Promise<InitialTabs | null>;
  /** ウェルカム画面かエディタを出し、タブの固定と全タブを閉じたときの扱いを決める */
  showInitialView(initial: InitialTabs): void;
  /** Phase 4.9: EventRecorder を作る */
  createEventRecorder(): void;
  /** Phase 5: トラッカーを始める。起動時に 1 回だけのイベント (`environmentProbe` など) をここで記録する */
  startTrackers(previous: PreviousSessionState, session: SessionResolution): void;
  /** Phase 5.5: トラッカーより前に決まっていた画面共有の開始・オプトアウトを記録する */
  recordScreenShareChoice(): void;
  /** Phase 6: ログビューアとフルスクリーンの追跡 */
  initializeLogAndFullscreen(): void;
  /** Phase 7: ターミナルとメニュー */
  initializeTerminal(): void;
  /** Phase 7: コード実行。ターミナルの後 */
  initializeCodeExecution(): void;
  /** Phase 8: セッションの再開を記録する */
  recordSessionResumed(previous: PreviousSessionState, session: SessionResolution): void;
  /** Phase 8.5: SEB で受ける指定の試験を、SEB の外 (#1054)・中 (#1052) で開いたことを記録する。中の記録は待たない */
  recordSebEvidence(): void;
  /** Phase 9: 下のバーの時計 */
  startStatusBarClock(): void;
  /** Phase 10: アイドルの監視 */
  initializeIdleTimeout(): void;
  /** 届いている配布物の問題を開く (#646) */
  openPendingClassPackage(pending: ClassProblems): Promise<void>;
  /** 編集できる状態にして、起動の間に分かったことを知らせる */
  announceReady(initial: InitialTabs): void;
  /** 同じセッションを別のタブに再開されたときに譲る監視を始める (#237) */
  watchInstanceConflict(guard: SingleInstanceGuard, service: SessionStorageService): void;
}

export async function initializeApp(stages: StartupStages): Promise<void> {
  // Phase 0〜1.2: 続けてよいかを確かめる (止める画面はそれぞれの段階が出す)
  const instanceGuard = await stages.claimInstance();
  if (!instanceGuard) return;
  if (!stages.checkBrowser()) return;
  await stages.confirmTerms();
  // 空き容量の試験と画面共有の選択は移った先で 1 回だけ行うので、試験の入口はそれより前
  if (!(await stages.passExamEntry())) return;
  await stages.checkStorageCapacity();

  // Phase 1.5〜2.5: 前のセッションの状態を読んでから画面共有を選ばせ、その後で再開か新規かを決める
  const previous = await stages.readPreviousSession();
  if (!(await stages.prepareScreenshots(previous.service))) return;
  stages.startBackgroundPreparation();
  const session = await stages.resolveSession(previous);

  // Phase 3〜4: タブを戻し、最初に出すタブを開く
  if (!(await stages.openTabManager(session))) return;
  const initial = await stages.openInitialTabs();
  if (!initial) return;
  stages.showInitialView(initial);

  // Phase 4.9: EventRecorder の初期化 (#132)。
  // 必ず Phase 5 (startTrackers) より前に生成する。Phase 5 の recordInitial 群
  // (environmentProbe = ADR-0007 Tier0 / editorAssist = ADR-0019 / 初期 windowResize /
  // networkStatusChange) と Phase 5.5 の screenShareOptOut は起動時ワンショットで、
  // recorder 未生成だと optional chaining により**無音でドロップ**し、全 proof から
  // 永久に欠落する (「捕捉は不可逆」原則への違反)。EventRecorder は tabManager が
  // あれば生成できるので、ここまで前倒しして問題ない (logViewer は lazy getter)。
  stages.createEventRecorder();
  stages.startTrackers(previous.state, session);
  stages.recordScreenShareChoice();

  // Phase 6〜7: ログ・フルスクリーン・ターミナル・コード実行 (EventRecorder は Phase 4.9 で生成済み #132)
  stages.initializeLogAndFullscreen();
  stages.initializeTerminal();
  stages.initializeCodeExecution();

  // Phase 8〜8.5: 起動のしかたの記録。試験のタブはこの時点で開き終えている (解錠も復元も Phase 4.9 より前)
  stages.recordSessionResumed(previous.state, session);
  stages.recordSebEvidence();

  // Phase 9〜10
  stages.startStatusBarClock();
  stages.initializeIdleTimeout();

  // 配布物の問題のタブは、起動時ワンショットを全タブに流し直せるように、ここまで済ませてから開く (#646)
  if (initial.pendingClassPackage) await stages.openPendingClassPackage(initial.pendingClassPackage);
  stages.announceReady(initial);
  stages.watchInstanceConflict(instanceGuard, previous.service);

  console.log('[TypedCode] App initialized successfully');
}
