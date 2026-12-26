/**
 * ProofExporter - 証明データのエクスポート機能
 * 書き出しは全タブの ZIP の 1 系統 (`exportAllTabsAsZip`)。単一タブ版は #779 で取り除いた
 * (2 系統が別々に変わってきたため。#224)
 */

import JSZip from 'jszip';
import type { PersistOutcome, TabManager, TabState } from '../ui/tabs/TabManager.js';
import { tabFullFilename } from '../ui/tabs/TabUIController.js';
import type { EditorMode } from '../core/mode.js';
import type { ProcessingDialog } from '../ui/components/ProcessingDialog.js';
import { ExportProgressDialog } from '../ui/components/ExportProgressDialog.js';
import type { ScreenshotTracker } from '../tracking/ScreenshotTracker.js';
import {
  isTurnstileConfigured,
  performTurnstileVerification,
  loadTurnstileScript,
  type VerificationResult,
} from '../services/TurnstileService.js';
import { LEGACY_PROOF_SPEC } from '../config/proofSpec.js';
import {
  PRE_EXPORT_VERIFICATION_BUDGET_MS,
  SIGNING_FLUSH_MAX_MS,
  SIGNING_FLUSH_TIMEOUT_MS,
} from '../config/timeouts.js';
import { describeSigningShortfall } from '../services/SignedCheckpointService.js';
import { t } from '../i18n/index.js';
import { generateReadmeEn } from './readme-template-en.js';
import { generateReadmeJa } from './readme-template-ja.js';
import type { ReadmeProofSpec } from './readmeProofSpec.js';
import {
  CLASS_ATTACHMENTS_FILENAME,
  exportTabName,
  planClassAttachments,
  planExportFilenames,
  proofBaseName,
  summarizeProcess,
  type ClassAttachmentMaterial,
  type ExportTabName,
  type HumanAttestationEventData,
  type ScreenshotManifest,
  type StoredEvent,
  type TypingProof,
} from '@typedcode/shared';
import { collectRecordedCaptures } from './recordedCaptures.js';
import { verifyExportedProof } from './selfVerify.js';
import { SelfReviewDialog } from '../ui/components/SelfReviewDialog.js';

/** export 前 Turnstile 認証の取得結果 (記録は呼び出し側)。 */
type PreExportAttestationOutcome = { ok: true; attestation: HumanAttestationEventData } | { ok: false; reason: string };

/**
 * Turnstile 成功時に proof へ記録する export 前 attestation を組み立てる (#415)。
 *
 * attestation は署名しない。`signature` はサーバの値にかかわらず常に `'unsigned'` にそろえる
 * (移行期間に旧 Worker が返す HMAC 値も記録しない。検証する場所がどこにも無い)。Worker が
 * `attestation` を返さない成功応答でも、Turnstile は通っているので成功として記録する。
 */
function toPreExportAttestation(result: VerificationResult): HumanAttestationEventData {
  const attestation = result.attestation;
  return {
    success: true,
    verified: attestation?.verified ?? true,
    score: attestation?.score ?? 1,
    action: attestation?.action ?? 'export_proof',
    timestamp: attestation?.timestamp ?? new Date().toISOString(),
    hostname: attestation?.hostname ?? window.location.hostname,
    signature: 'unsigned',
  };
}

/**
 * proof が確定したタブ 1 つ分の、ZIP に入れる中身。`filename` / `language` は proof.json に入れた値そのもの
 * (検証側はそこからソース名を作り直すので、後からタブの名前や言語が変わっても proof とソース名がずれない。#1180)
 */
interface ExportedTab extends ExportTabName {
  content: string;
  /**
   * JSON にする前の proof。`checkpoints` の要素は記録中の cp そのものなので、確定した後に届いた署名も JSON にするまでは
   * ここに付く。それ以外は確定した時点の写しで、タブの記録が伸びても変わらない
   */
  proof: object;
  spec: ReadmeProofSpec;
  /** proof のイベント。ZIP に入れる画像の範囲を決める (#1181) */
  events: readonly StoredEvent[];
  /** 問題文 (#778)。入れないタブは null */
  statement: string | null;
  /** 授業の教材の一覧に載せる中身 (#1258)。授業の問題でないタブは null */
  classAttachment: ClassAttachmentSource | null;
}

/**
 * 提出 ZIP の教材の一覧 (`attachments.json`) と生成物 (`outputs/`) の、タブ 1 つ分の材料 (ADR-0715 / #1258)。
 * 授業・課題の作業スペースでだけ main が注入する resolver が返す。教材の無い問題のタブは一覧に載らない
 */
export interface ClassAttachmentSource {
  classId: string;
  problemId: string;
  /** タブの問題の教材 (無ければ空) */
  materials: readonly ClassAttachmentMaterial[];
  /** そのタブの最後に終わった実行の生成物 (`path` は `output/` から) と、その実行を始めたときのソース。無ければ null */
  run: { files: readonly { path: string; bytes: Uint8Array }[]; source: string } | null;
}

/** タブの記録の仕様の書き出しの入口で proof を作る (#935)。ほかの仕様の入口は、その仕様でない記録を拒否する */
function exportBySpec(typingProof: TypingProof, content: string) {
  switch (typingProof.spec) {
    case 'legacy':
      return typingProof.exportProof(content);
    case 'typing-proof@1':
      return typingProof.exportProofV1(content);
    case 'typing-proof@2':
      return typingProof.exportProofV2(content);
  }
}

export interface ExportCallbacks {
  /** `notice` は `#block-notification[data-notice]` に出す通知の id (無ければ空) */
  onNotification?: (message: string, notice?: string) => void;
  /**
   * export の試行が終わった (成功・失敗・キャンセルを問わない) ときに呼ぶ。export は reflectionNote /
   * preExportAttestation を EventRecorder を通さず proof へ直接記録するので、ステータスバーの件数・ハッシュ
   * (状態契約 `#event-count[data-count]` / `#current-hash[data-hash]`) をここで追従させる (#433)
   */
  onProofChanged?: () => void;
}

/**
 * export 前の保存 (flushToIndexedDB) が失敗しても export は止めない (#543)。proof はメモリ上の
 * チェーンから作るので、保存先 (IndexedDB / sessionStorage) の障害は proof の正しさに関わらない。
 * 保存の失敗は同期状態 (`degraded` / `failed`) が表示するので、ここでは警告を残すだけにする。
 */
function warnIfFlushFailed(outcome: PersistOutcome): void {
  if (outcome.idbOk && outcome.sessionStorageOk) return;
  console.warn(
    `[ProofExporter] Export continues although saving before export failed (IndexedDB: ${outcome.idbOk ? 'ok' : 'failed'}, sessionStorage: ${outcome.sessionStorageOk ? 'ok' : 'failed'})`,
    outcome.error
  );
}

export class ProofExporter {
  /** 記録キュー排出待ち (#225): 残件が減らないまま何 ms 経ったら諦めるか。 */
  private static readonly DRAIN_STALL_MS = 5000;
  /** 記録キュー排出待ち (#225): 進捗が続いていても待ち続ける上限。無限待ちを防ぐ。 */
  private static readonly DRAIN_MAX_WAIT_MS = 60000;

  private tabManager: TabManager | null = null;
  private processingDialog: ProcessingDialog | null = null;
  private exportProgressDialog: ExportProgressDialog;
  private screenshotTracker: ScreenshotTracker | null = null;
  private callbacks: ExportCallbacks = {};
  /** エクスポート前認証を best-effort 化するか (ADR-0006/0011: `capabilities.preExportBestEffort`)。
   *  true のとき Turnstile 不達/失敗でも提出 ZIP をブロックしない。exam 等で有効。 */
  private preExportBestEffort = false;
  /** 生成時のモード (ADR-0011)。proof に自己申告ラベルとして記録する。 */
  private mode: EditorMode = 'casual';
  /** 多重 export ガード。ダウンロードボタン連打での二重 export (attestation 二重記録 /
   *  Turnstile 二重描画 / 二重ダウンロード) を防ぐ。 */
  private isExporting = false;
  /** 提出前セルフレビュー (ADR-0022, `capabilities.selfReview` で駆動)。 */
  private selfReviewEnabled = false;
  private selfReviewDialog = new SelfReviewDialog();
  /**
   * タブの問題文を返す (#778)。授業・課題 (`capabilities.problemPanel && !sealedProblem`) でだけ main が注入する。
   * 文字列を返したタブだけ ZIP に `<base>_problem(_N).md` を入れる。未設定 (casual / exam) では入れない。
   */
  private problemStatementResolver: ((tab: TabState) => string | null) | null = null;
  /**
   * タブの教材と生成物を返す (#1258)。授業・課題の作業スペースでだけ main が注入する。教材のある問題のタブが 1 つでも
   * あれば、ZIP に `attachments.json` と `outputs/<ソースの名前>/` を入れる。未設定なら ZIP の並びは変えない
   */
  private classAttachmentResolver: ((tab: TabState) => ClassAttachmentSource | null) | null = null;

  constructor() {
    this.exportProgressDialog = new ExportProgressDialog();
  }

  /** 生成時のモードを設定する (ADR-0011)。proof.mode に記録される。 */
  setMode(mode: EditorMode): void {
    this.mode = mode;
  }

  /**
   * エクスポート前認証の best-effort 化を設定 (`capabilities.preExportBestEffort` で駆動)。
   * 有効時は Turnstile 認証が失敗/不達でも提出 ZIP をブロックしない (ADR-0006: サーバを
   * critical path に置かない。不安定網・100名同時でも受験者が Moodle 提出物を作れるように
   * する)。casual は従来どおり必須 (false)。
   */
  setPreExportBestEffort(bestEffort: boolean): void {
    this.preExportBestEffort = bestEffort;
  }

  /** 提出前セルフレビュー (ADR-0022) の有効化 (`capabilities.selfReview` で駆動)。 */
  setSelfReviewEnabled(enabled: boolean): void {
    this.selfReviewEnabled = enabled;
  }

  /**
   * 問題文の同梱 (#778): タブの問題文を返す関数を設定する (授業・課題で `ClassProblemStore` を引く)。
   * 問題文は証明の対象外の平文で、proof JSON にもハッシュチェーンにも入れない (ADR-0014 の「証明に項目を足さない」)。
   */
  setProblemStatementResolver(resolver: (tab: TabState) => string | null): void {
    this.problemStatementResolver = resolver;
  }

  /**
   * 教材の一覧と生成物の同梱 (ADR-0715 / #1258): タブの教材と、最後の実行の生成物を返す関数を設定する。一覧も生成物も
   * 証明の対象外の自己申告で、proof JSON にもハッシュチェーンにも入れない (採点側が `.tcclass` の原本と照合する)
   */
  setClassAttachmentResolver(resolver: (tab: TabState) => ClassAttachmentSource | null): void {
    this.classAttachmentResolver = resolver;
  }

  /**
   * 提出前セルフレビュー (ADR-0022): アクティブタブのプロセス要約を見せ、任意の
   * 振り返りノートを reflectionNote イベントとしてチェーンへ記録する。
   * @returns export を続行するか (false = ユーザがキャンセル)
   */
  private async performSelfReview(activeTab: TabState, tabs: readonly TabState[]): Promise<boolean> {
    if (!this.selfReviewEnabled) return true;

    const summary = summarizeProcess(activeTab.typingProof.events);
    const result = await this.selfReviewDialog.show(
      summary,
      tabs.map((tab) => ({ tabId: tab.id, filename: tabFullFilename(tab), open: !tab.closed }))
    );
    if (!result.proceed) return false;

    if (result.note.length > 0) {
      // ノートはチェーンに焼かれる (改ざん耐性)。exportProof が後段でチェーン完了を
      // 待つため、ここは fire-and-forget でよい (preExportAttestation と同じ経路特性)。
      await activeTab.typingProof.recordEvent({
        type: 'reflectionNote',
        data: { text: result.note },
        description: t('selfReview.recorded'),
      });
    }
    return true;
  }

  /**
   * TabManagerを設定
   */
  setTabManager(tabManager: TabManager): void {
    this.tabManager = tabManager;
  }

  /**
   * ProcessingDialogを設定
   */
  setProcessingDialog(dialog: ProcessingDialog): void {
    this.processingDialog = dialog;
  }

  /**
   * ScreenshotTrackerを設定
   */
  setScreenshotTracker(tracker: ScreenshotTracker | null): void {
    this.screenshotTracker = tracker;
  }

  /**
   * コールバックを設定
   */
  setCallbacks(callbacks: ExportCallbacks): void {
    this.callbacks = callbacks;
  }

  /**
   * ハッシュチェーン生成が完了するまで待機。
   * 待ちの件数は 100ms ごとに読むので、events を走査しない getRecordingStatus で読む (#1088)
   */
  private async waitForProcessingComplete(): Promise<boolean> {
    const activeProof = this.tabManager?.getActiveProof();
    if (!activeProof || !this.processingDialog) return true;

    return this.processingDialog.waitForComplete(() => activeProof.getRecordingStatus());
  }

  /**
   * エクスポート前 Turnstile 認証が失敗/不達だったときの分岐。
   *
   * best-effort (`preExportBestEffort`) が有効なら、対象タブへ失敗 attestation を記録した
   * うえで export を続行する (ADR-0006: サーバを critical path に置かない。教室の不安定網で
   * 受講者が提出物を作れなくなるのを防ぐ)。素通しにはせず、「認証を試みたが取れなかった」
   * 事実を必ずチェーンに残す。無効なら従来どおり通知して export を中止する。
   *
   * #224: 元は全タブ版の中にだけ定義されていて単一タブ版に分岐が無く、class/assignment が
   * Turnstile 不達で単一タブ ZIP を出せなかった。二重定義を避けるためここへ集約した (#779 で書き出し自体も
   * 全タブの 1 系統になった)。
   *
   * @param tabs 失敗 attestation を記録する対象タブ (全タブ)
   * @returns export を続行してよいか
   */
  private async failOrBestEffort(tabs: TabState[], reason: string): Promise<boolean> {
    console.error('[Export] Pre-export verification failed:', reason);
    if (this.preExportBestEffort) {
      await this.recordBestEffortPreExportAttestation(tabs, reason);
      return true; // 提出をブロックしない
    }
    this.exportProgressDialog.hide();
    this.callbacks.onNotification?.(t('export.preAuthFailed'));
    return false;
  }

  /**
   * export 前 Turnstile 認証の取得部 (スクリプト読込 + チャレンジ + 検証)。attestation の記録は
   * 呼び出し側が結果を受けて全タブへ行う。
   *
   * best-effort (`preExportBestEffort`) のときだけ全体を `PRE_EXPORT_VERIFICATION_BUDGET_MS` で
   * 打ち切る (#324。Workers 無応答でも提出 ZIP を出せるように)。超過は `budget_exceeded` の失敗として
   * 返し、呼び出し側の既存経路 (失敗 attestation を記録して続行) に回す。打ち切り後も裏で
   * 走り続ける Turnstile 処理の結果はここで捨てる = 記録は呼び出し側の 1 回きりで、二重記録しない。
   * casual (best-effort でない) は従来どおり無期限に待つ。
   */
  private async acquirePreExportAttestation(): Promise<PreExportAttestationOutcome> {
    const run = async (): Promise<PreExportAttestationOutcome> => {
      // Turnstileスクリプトを読み込む
      try {
        await loadTurnstileScript();
      } catch (error) {
        return { ok: false, reason: `script_load_failed: ${String(error)}` };
      }

      // ExportProgressDialogのTurnstileコンテナを使用
      const widgetContainer = this.exportProgressDialog.getTurnstileContainer();
      const parentContainer = document.getElementById('export-turnstile-container');

      if (!widgetContainer) {
        return { ok: false, reason: 'turnstile_container_missing' };
      }

      const result = await performTurnstileVerification('export_proof', {
        widgetContainer,
        parentContainer: parentContainer ?? undefined,
      });

      if (!result.success) {
        return { ok: false, reason: result.error ?? 'verification_failed' };
      }
      return { ok: true, attestation: toPreExportAttestation(result) };
    };

    if (!this.preExportBestEffort) {
      return run();
    }

    let timer: ReturnType<typeof setTimeout> | undefined;
    const budget = new Promise<{ ok: false; reason: string }>((resolve) => {
      timer = setTimeout(() => resolve({ ok: false, reason: 'budget_exceeded' }), PRE_EXPORT_VERIFICATION_BUDGET_MS);
    });
    try {
      return await Promise.race([run(), budget]);
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * 全タブに対してエクスポート前のTurnstile検証を実行
   * ExportProgressDialogを使用して進行状況を表示
   */
  private async performPreExportVerificationForAllTabs(): Promise<boolean> {
    // 進行状況ダイアログを表示（検証フェーズから開始）
    this.exportProgressDialog.show();
    this.exportProgressDialog.updatePhase('verification');

    const tabManager = this.tabManager;
    if (!isTurnstileConfigured() || !tabManager) {
      // 開発環境ではスキップ、次のフェーズへ
      return true;
    }

    // 失敗時は best-effort 判定へ。記録対象は成功経路と同じく全タブ。
    const failOrBestEffort = (reason: string): Promise<boolean> =>
      this.failOrBestEffort(tabManager.getAllTabs(), reason);

    const result = await this.acquirePreExportAttestation();
    if (!result.ok) {
      return failOrBestEffort(result.reason);
    }

    // 全タブのTypingProofにエクスポート前attestationを記録
    const allTabs = tabManager.getAllTabs();
    for (const tab of allTabs) {
      // タブごとに別のオブジェクトを渡す (記録した event の data を他のタブと共有しない)
      await tab.typingProof.recordPreExportAttestation({ ...result.attestation });
    }
    console.log(`[Export] Pre-export attestation recorded for ${allTabs.length} tabs`);

    return true;
  }

  /**
   * Turnstile 認証が失敗/不達のとき、対象タブに best-effort の失敗 attestation を記録する
   * (ADR-0006/0011)。これにより「認証を試みたが取得できなかった」事実がチェーンに残りつつ、
   * 提出 ZIP の生成はブロックされない。exam / class / assignment で有効。
   */
  private async recordBestEffortPreExportAttestation(tabs: TabState[], reason: string): Promise<void> {
    for (const tab of tabs) {
      await tab.typingProof.recordPreExportAttestation({
        success: false,
        verified: false,
        score: 0,
        action: 'export_proof',
        timestamp: new Date().toISOString(),
        hostname: window.location.hostname,
        signature: '',
      });
    }
    console.warn(
      `[Export] pre-export attestation best-effort for ${tabs.length} tab(s) (recorded failure, not blocking): ${reason}`
    );
  }

  /**
   * 記録キューの排出を待ち、待ちきれなければ export を中止する (#225)。
   *
   * export は `model.getValue()` を content として焼くが、exportProof が同梱する events は
   * 排出済みイベントのスナップショットしか含まない。排出しきれないまま export すると
   * 「content にはあるが chain には無い」proof になり、content replay (検証 Layer 4) が
   * 最終内容と一致せず **proof 全体が invalid** になる — 学生に過失が無いまま答案が検証不能
   * になるので絶対に出さない。content を replay 結果へ切り詰める案 (#225 の選択肢 A) は
   * 「画面に見えている直前の打鍵が提出物から黙って消える」ためデータ欠落として採らない
   * (復元経路の `reconcileRestoredContent` が切り詰めるのは、クラッシュ後で buffer を信用
   * できずチェーンだけが真実という別状況だから)。
   *
   * 待ち方は進捗ベース: PoSW は Worker 障害時もメインスレッドにフォールバックして必ず完了
   * するので、排出が終わらない主因は「キューが長い」。残件が減り続けている限り待ち、
   * 停滞したときだけ諦める (上限 `DRAIN_MAX_WAIT_MS`)。長引く間は残件数をダイアログに出す。
   *
   * @returns export を続行してよいか
   */
  private async drainQueueOrAbort(tab: TabState): Promise<boolean> {
    const result = await tab.typingProof.waitForQueueDrain({
      stallTimeoutMs: ProofExporter.DRAIN_STALL_MS,
      maxWaitMs: ProofExporter.DRAIN_MAX_WAIT_MS,
      onProgress: (remaining) => {
        if (remaining > 0) this.exportProgressDialog.showDrainProgress(remaining);
      },
    });
    if (result.drained) return true;

    console.error(
      `[ProofExporter] tab ${tab.id}: event queue did not drain (${result.reason}, ${result.remaining} remaining after ${Math.round(result.waitedMs)}ms); aborting export to avoid a proof whose content is not on the chain`
    );
    this.exportProgressDialog.hide();
    this.callbacks.onNotification?.(t('export.queueNotDrained'));
    return false;
  }

  /**
   * タイムスタンプ文字列を生成
   */
  private generateTimestamp(): string {
    const now = new Date();
    return `${String(now.getFullYear()).slice(2)}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}${String(now.getHours()).padStart(2, '0')}${String(now.getMinutes()).padStart(2, '0')}`;
  }

  /**
   * ダウンロードの後に、ZIP に入れたのと同じ proof.json (全タブ分) を検証器にかけて
   * 結果を通知する (#586。#779 で全タブ版へ移した)。検証器は仕様で分けず、どの proof も shared の
   * 仕様別の入口 `verifyProofBySpec` に通す (`selfVerify.ts`。#935 / #1034)。
   *
   * 通知は 1 回だけ出す (通知の欄は 1 つで、続けて出すと上書きされるため)。1 つでも invalid なら `export.verifyFailed`、
   * invalid は無いが検証が throw したなら `export.verifyUnavailable` (ZIP は既に出ているので `export.zipFailed` にしない)。
   * 授業の生成物を上限で入れなかったタブ (`omittedOutputs`。#1258) があれば、同じ通知の後ろに `export.classOutputsOmitted`
   * を足し、`data-notice="class-outputs-omitted"` を付ける。
   * ZIP と同じスナップショットを検証するので、検証中に次の export が同じ proof へ追記しても関係ない。
   * PoSW は再計算しない (fast)。受理ポリシー (`require*`) は立てない = verify-cli の既定と同じで、
   * 証明 1 件ごとの結論は verify-cli の証明の検証と一致する。ZIP のソースや画像との照合はしないので、
   * ZIP 全体の結論ではない (成功の文面がそう言う。#1184)。
   * export はダウンロードで終わっているので、これは export の区間 (isExporting) の外で行い、
   * その間に押された次の export を無視しない (#565)。
   */
  private async verifyAfterDownload(
    proofJsons: readonly string[],
    omittedOutputs: readonly string[] = []
  ): Promise<void> {
    let anyInvalid = false;
    let anyUnverified = false;
    for (const proofJson of proofJsons) {
      try {
        const verification = await verifyExportedProof(JSON.parse(proofJson), new Date().toISOString());
        // e2e (export-during-verify.spec.ts) はこのログの `valid` を読む。`spec` に仕様別の入口の結果がそのまま入る
        console.log('[TypedCode] Verification result:', verification);
        if (!verification.valid) anyInvalid = true;
      } catch (error) {
        // 残りの証明は検証を続ける (ここで止めると、後ろにある不合格を知らせられない)
        console.error('[TypedCode] Could not verify an exported proof:', error);
        anyUnverified = true;
      }
    }

    const message = anyInvalid
      ? t('export.verifyFailed')
      : anyUnverified
        ? t('export.verifyUnavailable')
        : t('export.zipSuccessVerified', { count: proofJsons.length });
    // 上限で入れなかった生成物 (#1258) は同じ通知に足す (通知の欄は 1 つ)。ZIP は出ていて、一覧には名前と大きさが残る
    if (omittedOutputs.length === 0) {
      this.callbacks.onNotification?.(message);
      return;
    }
    // 2 つの文のつなぎ方 (句点) はロケールの文が持つ
    const joined = t('export.classOutputsOmitted', { message, files: omittedOutputs.join(', ') });
    this.callbacks.onNotification?.(joined, 'class-outputs-omitted');
  }

  /**
   * 全タブをZIPでエクスポート (書き出しの唯一の経路。#779)
   */
  async exportAllTabsAsZip(): Promise<void> {
    if (this.isExporting) {
      console.warn('[Export] Export already in progress; ignoring re-entrant call');
      return;
    }
    this.isExporting = true;
    /** ダウンロードした ZIP に入れた proof.json (全タブ分)。ダウンロード後の自己検証は export の区間 (isExporting) の外で行う (#565) */
    let downloadedProofJsons: string[] | null = null;
    /** 上限で ZIP に入れなかった生成物のタブ (ソースの名前。#1258)。ダウンロード後の通知で知らせる */
    let omittedOutputs: string[] = [];

    try {
      if (!this.tabManager) return;

      // タブが無いときは知らせて戻る (ダウンロードはメニューを持たないボタンなので、項目の無効化で防げない。#779)
      if (this.tabManager.getAllTabs().length === 0) {
        console.log('[Export] No tabs to export');
        this.callbacks.onNotification?.(t('export.noTabs'));
        return;
      }

      // 提出前セルフレビュー (ADR-0022): 一括 export では 1 回だけ表示し、
      // ノートはアクティブタブのチェーンへ記録する (タブ毎 N 回は摩擦過多)。すべて閉じていれば先頭のファイル (#1311)。
      const files = this.tabManager.getAllTabs();
      const reviewedTab = this.tabManager.getActiveTab() ?? files[0];
      if (reviewedTab) {
        const reviewOk = await this.performSelfReview(reviewedTab, files);
        if (!reviewOk) {
          this.callbacks.onNotification?.(t('export.cancelled'));
          return;
        }
      }

      // ハッシュチェーン生成完了を待機
      const completed = await this.waitForProcessingComplete();
      if (!completed) {
        this.callbacks.onNotification?.(t('export.cancelled'));
        return;
      }

      // エクスポート前にTurnstile検証を実行（ダイアログはここで表示される）
      const verified = await this.performPreExportVerificationForAllTabs();
      if (!verified) {
        return;
      }

      // 準備フェーズへ移行
      this.exportProgressDialog.updatePhase('preparing');

      // エクスポート前にIndexedDBへの保存を完了させる
      // V2フォーマットではsessionStorageとIndexedDBの同期が非同期のため、
      // エクスポート前に明示的に同期を取る必要がある
      warnIfFlushFailed(await this.tabManager.flushToIndexedDB());

      const allTabs = this.tabManager.getAllTabs();

      // ZIPファイルを作成
      const zip = new JSZip();
      const timestamp = this.generateTimestamp();

      // 各タブの proof を確定する (ZIP に入れるのは、全タブがそろって名前が決まってから)。このとき作る最後の checkpoint の
      // 署名は裏で送り始めるだけで、ここでは待たない
      const exportedTabs: ExportedTab[] = [];
      let tabIndex = 0;
      for (const tab of allTabs) {
        // 進行状況を更新
        this.exportProgressDialog.updateProgress({
          phase: 'preparing',
          current: tabIndex + 1,
          total: allTabs.length,
        });

        // #143/#225: waitForProcessingComplete はアクティブタブしか待たない。タブ毎に
        // キュー排出を待ってから content を確定する。1 タブでも排出しきれなければ
        // ZIP 全体を中止する (そのタブだけ invalid な proof を混ぜない)。
        if (!(await this.drainQueueOrAbort(tab))) {
          return;
        }
        const content = tab.model.getValue();
        const proof = await exportBySpec(tab.typingProof, content);

        // typing-proof@1 / @2 の `mode` と `language` は root とチェーン (`languageSet`) に束縛された値なので、
        // ここで上書きしない (上書きは検証器の `declarations` 検査で落ちる)。`content` も proof が持つ。
        // legacy は従来どおり、export 時のモード・言語で上書きする
        const { spec } = tab.typingProof;
        const { filename } = tab;
        const language = 'language' in proof ? proof.language : tab.language;
        const proofWithContent =
          spec === LEGACY_PROOF_SPEC
            ? {
                ...proof,
                mode: this.mode,
                filename,
                content,
                language,
              }
            : { ...proof, filename };

        // 問題文 (#778): 配布ファイルの statement をそのまま (UTF-8) 入れる。証明の対象外で、proof には触れない。
        // 保存先 (localStorage) は壊れうるので、文字列のときだけ入れる。
        const statement = this.problemStatementResolver?.(tab) ?? null;
        // 教材と生成物 (#1258) も、ソースを確定したのと同じ時点で控える (この後の await の間に走った実行を混ぜない)
        const classAttachment = this.classAttachmentResolver?.(tab) ?? null;
        exportedTabs.push({
          filename,
          language,
          content,
          proof: proofWithContent,
          spec,
          // typing-proof@2 のイベントは posw を持たないが、撮影の記録 (type と data) は同じ形
          events: proof.proof.events as StoredEvent[],
          statement: typeof statement === 'string' ? statement : null,
          classAttachment,
        });
        tabIndex++;
      }

      // 署名は全タブ分を同時に待ち、上限 1 回分を共有する (#1186)。待機は送信の完了を待たず期限で返る (#1009)。
      // 署名が付き続けるタブがあれば SIGNING_FLUSH_MAX_MS まで延びる (#1058)。
      // 排出待ちの残り件数を、待つ間の表示に残さない
      this.exportProgressDialog.updateProgress({
        phase: 'preparing',
        current: allTabs.length,
        total: allTabs.length,
      });
      const flushResults = await Promise.all(
        allTabs.map((tab) => tab.signedCheckpointService?.waitForFlush(SIGNING_FLUSH_TIMEOUT_MS, SIGNING_FLUSH_MAX_MS))
      );
      // ZIP に入れる proof.json の文字列 (ダウンロード後の自己検証にも同じものをかける。#586)。待った後に await を挟まず
      // 全タブ分を作るので、これより後に届いた署名はこの ZIP の proof を変えない (次の export に載る)
      const proofJsons = exportedTabs.map((exported) => JSON.stringify(exported.proof, null, 2));
      for (const [i, flushResult] of flushResults.entries()) {
        // 待ち行列が空でも断念した cp があれば署名不足なので、`flushed` ではなく結果の区分で警告する (export は止めない)
        const signingShortfall = flushResult ? describeSigningShortfall(flushResult) : null;
        if (signingShortfall) {
          console.warn(`[ProofExporter] tab ${allTabs[i]!.id}: ${signingShortfall}`);
        }
      }

      // ファイル名 (ソース / proof / 問題文) は shared が正本。同名・拡張子違いのタブの番号付けまで含めて、
      // 検証側 (`matchSubmissionSources`) が同じ手順で再現できるようにここで 1 か所から作る (#293)。
      // 番号は全タブの名前を避けて付けるので、全タブがそろってから決める (#1180)。
      const names = planExportFilenames(exportedTabs);
      const fileList = names.map((name) => name.source);
      const logList = names.map((name) => name.proof);
      /** 各 proof の仕様 (#937。`logList` と同じ順)。README を仕様ごとに書き分ける */
      const proofSpecs = exportedTabs.map((exported) => exported.spec);
      /** ZIP に入れた問題文 (#778。授業・課題で問題を読み込んだタブだけ) */
      const problemList: string[] = [];
      for (const [i, { content, statement }] of exportedTabs.entries()) {
        const { source, proof, problem } = names[i]!;
        zip.file(source, content);
        zip.file(proof, proofJsons[i]!);
        if (statement !== null) {
          zip.file(problem, statement);
          problemList.push(problem);
        }
      }

      // 教材の一覧と生成物 (ADR-0715 / #1258)。教材のある問題のタブが 1 つも無ければ何も足さない (ZIP の並びは今までと同じ)。
      // 生成物は合計の上限までタブの順に入れ、入り切らないタブの分は入れずに一覧と通知に残す (書き出しは止めない)
      const classPlan = planClassAttachments(
        exportedTabs.flatMap(({ classAttachment }, i) =>
          classAttachment ? [{ proof: names[i]!.proof, source: names[i]!.source, ...classAttachment }] : []
        )
      );
      /** ZIP に入れた一覧と生成物 (README に載せる) */
      const attachmentList: string[] = [];
      if (classPlan) {
        zip.file(CLASS_ATTACHMENTS_FILENAME, classPlan.json);
        attachmentList.push(CLASS_ATTACHMENTS_FILENAME);
        for (const { path, bytes } of classPlan.files) {
          zip.file(path, bytes);
          attachmentList.push(path);
        }
      }

      // スクリーンショットを追加
      this.exportProgressDialog.updatePhase('screenshots');
      const screenshotCount = await this.addScreenshotsToZip(
        zip,
        exportedTabs.map((exported) => exported.events)
      );

      // READMEファイルを追加
      const readmeParams = {
        timestamp: new Date().toISOString(),
        totalFiles: allTabs.length,
        totalScreenshots: screenshotCount,
        sourceFiles: fileList,
        proofFiles: logList,
        problemFiles: problemList,
        attachmentFiles: attachmentList,
        proofSpecs,
      };
      zip.file('README.md', generateReadmeEn(readmeParams));
      zip.file('README.ja.md', generateReadmeJa(readmeParams));

      // タブ間切替の監査証跡 (ADR-0007/0010)。複数タブ提出 (exam/class) で「いつどの問題に
      // 移ったか」を残す。各タブ proof は独立しているため、この情報は別ファイルで同梱する。
      const tabSwitches = this.tabManager?.getTabSwitches() ?? [];
      if (tabSwitches.length > 0) {
        zip.file('tab-switches.json', JSON.stringify(tabSwitches, null, 2));
      }

      // ZIPを生成してダウンロード（最大圧縮）
      this.exportProgressDialog.updatePhase('generating');
      console.log('[Export] Generating ZIP for all tabs...');
      const blob = await zip.generateAsync({
        type: 'blob',
        compression: 'DEFLATE',
        compressionOptions: {
          level: 9, // 最大圧縮レベル
        },
        streamFiles: true,
      });
      console.log('[Export] ZIP generated, size:', blob.size);

      // 進行状況ダイアログを非表示
      this.exportProgressDialog.hide();

      // ダウンロード実行。成功の通知はダウンロード後の自己検証の結果で 1 回だけ出す (#779)
      const zipFilename = `${this.zipBaseName(allTabs)}_TC${timestamp}.zip`;
      this.downloadBlob(blob, zipFilename);
      console.log('[Export] Download triggered:', zipFilename);
      downloadedProofJsons = proofJsons;
      omittedOutputs = classPlan?.omitted ?? [];
    } catch (error) {
      console.error('[TypedCode] ZIP export failed:', error);
      this.exportProgressDialog.hide();
      this.callbacks.onNotification?.(t('export.zipFailed'));
    } finally {
      this.isExporting = false;
      this.callbacks.onProofChanged?.();
    }

    if (downloadedProofJsons !== null) {
      await this.verifyAfterDownload(downloadedProofJsons, omittedOutputs);
    }
  }

  /**
   * ZIP 名の接頭辞。タブ 1 つなら中の proof と同じ名前 (`exportTabName` と `proofBaseName`)、2 つ以上なら `ALL`。
   * 練習で 1 ファイルだけ書く人の ZIP 名を、単一タブ版を取り除く前 (#779) と変えないため。
   */
  private zipBaseName(tabs: readonly TabState[]): string {
    const [only] = tabs;
    return tabs.length === 1 && only ? proofBaseName(exportTabName(only.filename)) : 'ALL';
  }

  /**
   * Blobをダウンロード
   */
  private downloadBlob(blob: Blob, filename: string): void {
    const url = URL.createObjectURL(blob);

    // アンカー要素を作成してDOMに追加（一部のブラウザで必要）
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.style.display = 'none';
    document.body.appendChild(a);

    // クリックイベントを発火
    a.click();

    // クリーンアップ（少し遅延させてダウンロードが開始されるのを待つ）
    setTimeout(() => {
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    }, 100);
  }

  /**
   * スクリーンショットをZIPに追加
   *
   * 入れるのは、書き出した proof のどれかが撮影を記録した画像と、その明細だけ (#1181)。記録が無ければ
   * `screenshots/` を作らない。
   * @param exportedEvents ZIP に入れた各 proof のイベント
   * @returns 追加されたスクリーンショット数
   */
  private async addScreenshotsToZip(zip: JSZip, exportedEvents: readonly (readonly StoredEvent[])[]): Promise<number> {
    console.log('[Export] addScreenshotsToZip called, screenshotTracker:', !!this.screenshotTracker);

    if (!this.screenshotTracker) {
      console.log('[Export] No screenshotTracker, skipping screenshots');
      return 0;
    }

    try {
      console.log('[Export] Getting screenshots for export...');
      const screenshots = await this.screenshotTracker.getScreenshotsForExport(collectRecordedCaptures(exportedEvents));
      console.log('[Export] Got screenshots:', screenshots.length);

      if (screenshots.length === 0) {
        console.log('[Export] No screenshots to export');
        return 0;
      }

      const screenshotsFolder = zip.folder('screenshots');
      if (!screenshotsFolder) {
        console.error('[Export] Failed to create screenshots folder');
        return 0;
      }

      // 画像ファイルを追加
      for (const { entry, imageBlob } of screenshots) {
        screenshotsFolder.file(entry.filename, imageBlob);
      }

      // マニフェストファイルを追加
      const manifest: ScreenshotManifest = {
        version: '1.0',
        exportedAt: new Date().toISOString(),
        totalScreenshots: screenshots.length,
        screenshots: screenshots.map(({ entry }) => entry),
      };
      screenshotsFolder.file('manifest.json', JSON.stringify(manifest, null, 2));

      console.log(`[Export] Added ${screenshots.length} screenshots to ZIP`);
      return screenshots.length;
    } catch (error) {
      console.error('[Export] Failed to add screenshots:', error);
      return 0;
    }
  }

  /**
   * リソースを解放
   */
  dispose(): void {
    this.tabManager = null;
    this.processingDialog = null;
    this.screenshotTracker = null;
    this.callbacks = {};
  }
}
