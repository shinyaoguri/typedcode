import { mkdtempSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import JSZip from 'jszip';
import type { BrowserContext, Download, Page } from '@playwright/test';
import { expect } from '@playwright/test';
import { isProofExportFilename } from '@typedcode/shared';
import { type DrainSample, formatDrainTrajectory, judgeDrain } from '../../scripts/drain-wait.mjs';

/**
 * EditorApp ページオブジェクトと、ZIP / proof の読み出しヘルパ。
 *
 * ZIP 内の proof の判定は、読み出しも `writeZipVariant` の書き換えも shared の `isProofExportFilename` をそのまま使う
 * (= `_proof.json` と、同名のタブの `_proof_N.json`。#1091 / #1108)。spec の中で proof の名前を選ぶときも同じ関数を使う。
 */

/**
 * アプリの起動待ち (Monaco の `.view-lines` が visible になるまで) の上限。待ちの既定は config の
 * `actionTimeout` (30 秒) だが、CI の各 shard の最初のテストは vite dev が Monaco を初めて変換する時間を含むので、
 * 起動待ちだけ長めに取る (#584)。
 */
export const BOOT_TIMEOUT_MS = 60_000;

/**
 * エディタを起動しない同じ origin のページ (未知パスの not-found 画面。#644)。保存データ (IndexedDB) を
 * 開かないので、閉じたセッションの保存データを外から書き換えるときの足場に使う (以前はランディングの `/`)。
 */
export const NEUTRAL_PATH = '/no-such-page';

/**
 * 合成した composition を使うテストを Chromium 以外で飛ばす理由 (#1048)。isTrusted=false の合成イベントで代用すると
 * IME の経路を通らないまま緑になるので、代わりは置かない。
 */
export const CDP_IME_ONLY =
  'composition を CDP の Input.imeSetComposition で作るので Chromium でしか動かない (WebKit の IME は実機で確かめる)';

/**
 * 実物の TypedCode エディタを Playwright から駆動するページオブジェクト。
 * 操作のセレクタは安定した既存 DOM id (#download-btn 等) を使い、状態の判定は editor の
 * 状態契約 (data-* と dev フック `__tcTestSnapshot`。packages/editor/AGENTS.md「状態契約」) だけを読む。
 */
export class EditorApp {
  constructor(public readonly page: Page) {}

  /**
   * クリーンな casual セッションで開く。各テストは新しいブラウザ context で始まり localStorage /
   * sessionStorage / IndexedDB が空なので、前回セッション復元モーダルは出ず、テストは互いに独立する
   * (URL を開くだけで保存データを消す仕組みは無い。#323)。同じ context でもう一度開き直すと前のセッションが
   * 残るので、列ごとに独立させたいときは context を作り直す (model/runner.ts)。
   */
  async openCasualFresh(): Promise<void> {
    await this.openModeFresh('casual');
  }

  /**
   * 任意のモードをクリーンなセッションで開く (モード共通の入口)。
   *
   * - `/<mode>` を開く (保存データは消さない。context が新しいので空の状態で起動する。`openCasualFresh` と同じ)
   * - 利用規約モーダル (class / assignment / exam で未同意なら出る。casual は出さない = ADR-0015) は
   *   `acceptTerms` で同意済みにして飛ばす。既定は casual 以外で true (casual の既存 spec の
   *   記録内容を変えないため、casual では何も足さない)
   * - 起動時の画面共有の選択ダイアログ (class と exam で出る) は `screenShare` で選ぶ ('optOut' は続く確認ダイアログも閉じる)。省略時は触らない
   * - class / exam 固有の操作 (問題の読み込み・試験ゲート) はここに入れない (試験は `openExam`)。エディタが
   *   その手前で止まるモードでは `waitReady: false` にして、呼び出し側で続きを駆動する
   */
  async openModeFresh(mode: EditorMode, opts: OpenModeOptions = {}): Promise<void> {
    const { acceptTerms = mode !== 'casual', screenShare, waitReady = true } = opts;
    if (acceptTerms) await installTermsAccepted(this.page);
    await this.page.goto(`/${mode}`);
    if (screenShare) await this.answerScreenShareChoice(screenShare);
    if (waitReady) await this.waitReady();
  }

  /** 起動時の画面共有の選択ダイアログが出るまで待ち、`choice` を選ぶ。 */
  async answerScreenShareChoice(choice: 'share' | 'optOut'): Promise<void> {
    const button = this.page.locator(`.screen-share-choice-dialog [data-choice="${choice}"]`);
    await button.waitFor({ state: 'visible', timeout: 30_000 });
    await button.click();
    if (choice === 'optOut') {
      // optOut は続けて確認ダイアログ (ScreenCaptureDialogs.ts) が出て、confirm を押すまで
      // 先へ進まない (#374)。ここで閉じる。
      const confirm = this.page.locator('[data-dialog="screen-share-optout-confirm"] [data-action="confirm"]');
      await confirm.waitFor({ state: 'visible', timeout: 30_000 });
      await confirm.click();
    }
  }

  /** 試験の入口 (`/exam`) をクリーンなセッションで開き、ファイルを選ぶ段 (#889) が出るまで待つ。 */
  async openExamEntry(): Promise<void> {
    await this.openModeFresh('exam', { waitReady: false });
    await this.waitExamGateStep('file');
  }

  /**
   * 試験ゲートに問題パッケージを渡し、その試験の作業スペース (`/w/exam/…`。#889) へ移って、監督コードを入れる段が
   * 出るまで待つ。画面共有の選択は移った先の起動で出る (既定は「共有」)。
   */
  async chooseExamPackage(packagePath: string, screenShare: 'share' | 'optOut' = 'share'): Promise<void> {
    const from = this.page.url();
    await this.page.locator('#exam-gate-file').setInputFiles(packagePath);
    await this.page.waitForURL((url) => url.href !== from && url.pathname.startsWith('/w/exam/'), { timeout: 60_000 });
    await this.answerScreenShareChoice(screenShare);
    await this.waitExamGateStep('unlock');
  }

  /** `/exam` で問題パッケージを選び、その試験の作業スペースで監督コードを入れる段まで進む (#889)。 */
  async openExam(packagePath: string): Promise<void> {
    await this.openExamEntry();
    await this.chooseExamPackage(packagePath);
  }

  /** 試験ゲートの段 (状態契約 `[data-dialog="exam-gate"][data-step]`) が出て、操作を待つ状態になるまで待つ。 */
  async waitExamGateStep(step: 'file' | 'unlock'): Promise<void> {
    await this.page
      .locator(`[data-dialog="exam-gate"][data-step="${step}"]`)
      .waitFor({ state: 'visible', timeout: BOOT_TIMEOUT_MS });
    await expect.poll(() => this.appState()).toBe('gate');
  }

  /** エディタとイベント記録 (#0 humanAttestation) が立ち上がるまで待つ。 */
  async waitReady(): Promise<void> {
    await this.page
      .locator('.monaco-editor .view-lines')
      .first()
      .waitFor({ state: 'visible', timeout: BOOT_TIMEOUT_MS });
    // #0 humanAttestation が記録されると event-count が 1 以上になる。
    await expect.poll(() => this.eventCount(), { timeout: 30_000 }).toBeGreaterThan(0);
  }

  /** 記録済みイベント総数 (アクティブなタブ。状態契約 `#event-count[data-count]`)。 */
  async eventCount(): Promise<number> {
    const raw = (await this.page.locator('#event-count').getAttribute('data-count')) ?? '0';
    return Number.parseInt(raw, 10) || 0;
  }

  /** アクティブな Monaco エディタにフォーカスする。 */
  async focusEditor(): Promise<void> {
    await this.page.locator('.monaco-editor .view-lines').first().click();
  }

  /**
   * IndexedDB 同期と PoSW キューの掃けを待つ。リロード前に呼ぶことで、未 flush の
   * イベントが取り残されてチェーンが途切れるのを防ぐ (打鍵直後の即リロード対策)。
   * timeout は workers: 2 の並列実行で PoSW Worker が CPU を分け合う分の余裕を含む
   * (同期は expect のポーリングで完了し次第すぐ抜けるので、健全時のコストは増えない)。
   */
  async waitForSynced(): Promise<void> {
    await expect(this.page.locator('#sync-status-item')).toHaveAttribute('data-state', 'synced', { timeout: 90_000 });
    // event-count が 2 回連続で同じ = PoSW キューが掃けてチェーン確定。
    // 上限までに安定しなければ throw する (#229)。以前は黙って return していたため、
    // チェーンが確定していないまま reload / export へ進み、原因の離れた所で落ちていた。
    const deadline = Date.now() + SYNC_STABLE_TIMEOUT_MS;
    const seen: number[] = [];
    let prev = -1;
    while (Date.now() < deadline) {
      const c = await this.eventCount();
      if (c === prev) return;
      seen.push(c);
      prev = c;
      await this.page.waitForTimeout(300);
    }
    throw new Error(
      `event-count did not settle within ${SYNC_STABLE_TIMEOUT_MS}ms (PoSW queue still draining?). ` +
        `observed: ${seen.slice(-10).join(' → ')}`
    );
  }

  /**
   * ページをリロードして前回セッションを復元する。リロード時は通常 sessionStorage 経由で
   * 自動復元されるが、復元モーダル (#session-recovery-overlay) が出た場合は「再開する」を押す。
   * リロード前に同期完了を待ち、未 flush イベントの取り残しを防ぐ。
   *
   * `url` を渡すとリロードの代わりにその URL を開き直す (同じタブなので sessionStorage は残る)。dev の上書き
   * (`?tcProofSpec=legacy`) で作ったタブを、上書きの無い editor で復元するとき (#937) に使う。
   * すべてのタブを閉じていたとき (#1311) は `noOpenTab` で、エディタの代わりに出る表示を待つ。
   */
  async reloadAndResume(opts: { url?: string; noOpenTab?: boolean } = {}): Promise<void> {
    await this.waitForSynced();
    if (opts.url) await this.page.goto(opts.url);
    else await this.page.reload();
    const resume = this.page.locator('#session-resume-btn');
    try {
      await resume.waitFor({ state: 'visible', timeout: 5_000 });
      await resume.click();
    } catch {
      /* 自動復元 (モーダル無し) */
    }
    if (opts.noOpenTab) {
      await expect(this.page.locator('#no-open-file')).toBeVisible({ timeout: BOOT_TIMEOUT_MS });
      return;
    }
    await this.page
      .locator('.monaco-editor .view-lines')
      .first()
      .waitFor({ state: 'visible', timeout: BOOT_TIMEOUT_MS });
    await expect.poll(() => this.eventCount(), { timeout: 30_000 }).toBeGreaterThan(0);
  }

  /**
   * エディタに実キーストロークで入力する。Playwright の keyboard は CDP 経由で
   * isTrusted=true の本物のイベントを発火するので、信頼打鍵として記録される。
   */
  async typeCode(text: string): Promise<void> {
    await this.focusEditor();
    await this.page.keyboard.type(text, { delay: 12 });
  }

  /**
   * 表示中エディタのソーステキスト (DOM の `.view-lines` から取得)。
   * monaco は ES モジュールで window に露出しないので DOM 経由で読む。
   */
  async editorValue(): Promise<string> {
    // Playwright の Locator.innerText() であり DOM の innerText ではない。行ごとの <div> を改行に変換して読むために必要 (textContent だと改行が落ちる)
    const text = await this.page.locator('.monaco-editor .view-lines').first().innerText();
    // Monaco は空白を non-breaking space でレンダリングするので通常スペースに正規化する。
    return text.replace(/[\u00a0\u200b]/g, ' ');
  }

  /** OS 依存のコピペ修飾キー (mac=Meta, それ以外=Control)。 */
  private get modifier(): 'Meta' | 'Control' {
    return process.platform === 'darwin' ? 'Meta' : 'Control';
  }

  /**
   * Monaco 自身が処理するキー (undo / redo など) の修飾キー。Monaco は OS を UA で決めるので、動かしている OS とは
   * 一致しないことがある: `Desktop Chrome` は Windows の UA で Control、WebKit の project (SEB) は Mac の UA で Meta。
   */
  async monacoModifier(): Promise<'Meta' | 'Control'> {
    return (await this.page.evaluate(() => navigator.userAgent.includes('Macintosh'))) ? 'Meta' : 'Control';
  }

  /** 新しいタブの本文の改行。修飾キーと同じく Monaco が UA で決める (Windows だけ CRLF) */
  async monacoNewline(): Promise<'\r\n' | '\n'> {
    return (await this.page.evaluate(() => navigator.userAgent.includes('Windows'))) ? '\r\n' : '\n';
  }

  /**
   * 外部由来テキストをクリップボードに置き、エディタに実ペースト (Cmd/Ctrl+V) する。
   * Monaco/InputDetector は DOM の paste イベントで検出するので insertFromPaste として記録される。
   */
  async pasteExternalText(text: string): Promise<void> {
    await this.page.evaluate((t) => navigator.clipboard.writeText(t), text);
    await this.focusEditor();
    await this.page.keyboard.press(`${this.modifier}+V`);
  }

  /** 全選択 → コピー → 末尾へ移動 → ペースト (内部ペースト = insertFromInternalPaste 経路)。 */
  async selectAllCopyPaste(): Promise<void> {
    await this.focusEditor();
    // Mac の UA を名乗る WebKit を Linux で動かすと、Monaco は Ctrl+A を行頭への移動にする。選択と移動は Monaco に合わせる
    const select = (await this.monacoModifier()) === 'Meta' ? 'Meta' : this.modifier;
    await this.page.keyboard.press(`${select}+A`);
    await this.page.keyboard.press(`${this.modifier}+C`);
    await this.page.keyboard.press(`${select}+ArrowDown`);
    await this.page.keyboard.press('End');
    await this.page.keyboard.press('Enter');
    await this.page.keyboard.press(`${this.modifier}+V`);
  }

  /**
   * 合成キーストローク (ADR-0018) を注入する。`page.evaluate` で `dispatchEvent` する
   * KeyboardEvent は `isTrusted=false` になるので、KeystrokeTracker が `data.isTrusted=false`
   * を載せて記録する。実際の文字入力は起きない (合成イベントは値を変えない)。
   */
  async injectSyntheticKeystroke(key: string): Promise<void> {
    await this.focusEditor();
    await this.page.evaluate((k) => {
      const target = document.querySelector('.monaco-editor textarea') ?? document.activeElement ?? document.body;
      for (const type of ['keydown', 'keyup'] as const) {
        target.dispatchEvent(new KeyboardEvent(type, { key: k, bubbles: true, cancelable: true }));
      }
    }, key);
  }

  /**
   * タブ切替によるフォーカス喪失→復帰を再現する。headless では別タブを前面化しても
   * window blur が発火しないため、ブラウザがタブ切替時に出すのと同じ `blur`/`focus`
   * イベントを window に発火させて VisibilityTracker の記録経路を検証する。
   */
  async simulateFocusLossAndReturn(): Promise<void> {
    await this.page.evaluate(() => window.dispatchEvent(new Event('blur')));
    await this.page.waitForTimeout(200);
    await this.page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await this.page.waitForTimeout(200);
  }

  /**
   * casual の「画面共有を有効にする」バナーを押して画面共有を開始する。
   * fake-media フラグ (playwright.config) により getDisplayMedia は monitor の
   * fake ストリームを返すので、ピッカー無しで本物のキャプチャ経路が回る。
   */
  async enableScreenShare(): Promise<void> {
    const btn = this.page.locator('#notice-bar[data-top="screen-share-opt-out"] #notice-bar-action');
    await btn.waitFor({ state: 'visible', timeout: 10_000 });
    await btn.click();
  }

  /**
   * Copilot/Cursor や snippet 展開のように「1 つの編集でコード全体を一気に投入する」挙動を
   * 再現する。dev 限定テストフック (__tcTestInsertBlock) 経由で Monaco の executeEdits を
   * 1 回だけ適用するので、複数行が単一の contentChange (insertParagraph) として記録される。
   * 通常のキー入力では Monaco が 1 文字ずつに分解してしまい再現できない。
   */
  async injectCodeBlock(code: string): Promise<void> {
    await this.focusEditor();
    await this.page.evaluate((text) => {
      const fn = (window as unknown as { __tcTestInsertBlock?: (t: string) => void }).__tcTestInsertBlock;
      if (!fn) throw new Error('__tcTestInsertBlock not available (dev hook missing)');
      fn(text);
    }, code);
  }

  /** 新規タブを追加する。 */
  async addTab(): Promise<void> {
    const before = await this.page.locator(TAB_SELECTOR).count();
    await this.page.locator('#add-tab-btn').click();
    await expect.poll(() => this.page.locator(TAB_SELECTOR).count()).toBeGreaterThan(before);
  }

  /** タブを押して切り替える (ファイル名の上を押す。閉じるボタンに当てない)。 */
  async switchToTab(tabId: string): Promise<void> {
    await this.tabLocator(tabId).locator('.tab-filename').click();
    await expect(this.tabLocator(tabId)).toHaveAttribute('data-active', 'true');
  }

  /**
   * タブをダブルクリックして改名し、Enter で確定する。`newName` は入力欄に入れる文字そのまま
   * (拡張子を除いた名前でも、言語の拡張子込みの名前でもよい。拡張子は言語で決まり、`data-filename` は
   * 拡張子が 1 つだけ付いた名前になる。#828)。
   */
  async renameTab(tabId: string, newName: string): Promise<void> {
    await this.tabLocator(tabId).locator('.tab-filename').dblclick();
    const input = this.page.locator(`${TAB_SELECTOR} .tab-filename-input`);
    await input.waitFor({ state: 'visible' });
    await input.fill(newName);
    await input.press('Enter');
    await input.waitFor({ state: 'detached' });
  }

  /** タブの閉じるボタンを押し、タブの列から消えるまで待つ (確認は出ず、ファイルは残る。#1311)。 */
  async closeTab(tabId: string): Promise<void> {
    await this.tabLocator(tabId).locator('.tab-close-btn').click();
    await expect(this.tabLocator(tabId)).toHaveCount(0);
  }

  /** アクティブなタブの言語をステータスバーの `#language-selector` で変える。 */
  async setLanguage(language: string): Promise<void> {
    await this.page.locator('#language-selector').selectOption(language);
  }

  private tabLocator(tabId: string) {
    return this.page.locator(`${TAB_SELECTOR}[data-tab-id="${tabId}"]`);
  }

  /** アプリの段階 (状態契約 `html[data-app-state]`)。 */
  appState(): Promise<string | null> {
    return this.page.locator('html').getAttribute('data-app-state');
  }

  /** dev フック `__tcTestSnapshot` で内部状態の写しを読む (dev ビルド限定。本番ビルドでは throw)。 */
  snapshot(): Promise<EditorSnapshot> {
    return this.page.evaluate(() => {
      const fn = (window as unknown as { __tcTestSnapshot?: () => unknown }).__tcTestSnapshot;
      if (!fn) throw new Error('__tcTestSnapshot not available (dev hook missing)');
      return fn() as EditorSnapshot;
    });
  }

  /** DOM のタブ (表示順)。状態契約 `.editor-tab` の data-* だけを読む。 */
  tabs(): Promise<DomTab[]> {
    return this.page.locator(TAB_SELECTOR).evaluateAll((els) =>
      (els as HTMLElement[]).map((el) => ({
        id: el.dataset.tabId ?? '',
        filename: el.dataset.filename ?? '',
        language: el.dataset.language ?? '',
        active: el.dataset.active === 'true',
        verification: el.dataset.verification ?? '',
      }))
    );
  }

  /**
   * タブに見える名前 (表示順)。各タブの `.tab-filename` と `.tab-extension` の textContent をつなげたもの (#828)。
   * ファイル名は翻訳されないので、文字のまま比べてよい。
   */
  visibleTabNames(): Promise<string[]> {
    return this.page
      .locator(TAB_SELECTOR)
      .evaluateAll((els) =>
        (els as HTMLElement[]).map(
          (el) =>
            `${el.querySelector('.tab-filename')?.textContent ?? ''}${el.querySelector('.tab-extension')?.textContent ?? ''}`
        )
      );
  }

  /** 開いているダイアログの名前。開いている = `[data-dialog]` が DOM にあって `.hidden` が付いていない。 */
  openDialogs(): Promise<string[]> {
    return this.page
      .locator('[data-dialog]')
      .evaluateAll((els) =>
        (els as HTMLElement[]).filter((el) => !el.classList.contains('hidden')).map((el) => el.dataset.dialog ?? '')
      );
  }

  /**
   * DOM の状態契約と内部状態 (`__tcTestSnapshot`) が一致することを確かめる。比べるのは
   * タブの順序と id、active (DOM でちょうど 1 つ ⇔ snapshot の activeTabId。タブ 0 本ならどちらも無し)、
   * filename、タブに見える名前 (`.tab-filename` + `.tab-extension` が `data-filename` と同じ。改名の編集中の
   * タブは除く。#828)、language、アクティブなタブの件数 (`#event-count[data-count]`) とハッシュ
   * (`#current-hash[data-hash]`)、`#language-selector` の値。
   *
   * 件数とハッシュは PoSW の非同期処理で動くので、アクティブなタブの pending が 0 になり DOM が
   * 追いつくまで待つ (DOM と snapshot は 1 回の evaluate で同時に読む)。待ちは進捗で決める (#892):
   * 確定件数が増えるか pending が減っている間は上限 (`CONSISTENT_CAP_MS`、`timeoutMs` で変えられる) まで待ち、
   * `CONSISTENT_STALL_MS` の間 1 件も進まなければ止まっているとみなす。揃わなければ、食い違いの一覧に
   * 諦めた理由 (stalled / cap) と pending・確定件数の推移を添えて落ちる (scripts/drain-wait.mjs)。
   */
  async expectConsistent(options: { timeoutMs?: number } = {}): Promise<void> {
    const limits = { stallMs: CONSISTENT_STALL_MS, capMs: options.timeoutMs ?? CONSISTENT_CAP_MS };
    const intervals = [100, 250, 500];
    const samples: DrainSample[] = [];
    const startedAt = Date.now();
    for (let i = 0; ; i++) {
      const { mismatches, pending, committed } = await this.page.evaluate(readContractMismatches, TAB_SELECTOR);
      if (mismatches.length === 0) return;
      samples.push({ atMs: Date.now() - startedAt, pending, committed });
      const verdict = judgeDrain(samples, limits);
      if (verdict !== 'wait') {
        const reason =
          verdict === 'stalled'
            ? `no progress for ${limits.stallMs} ms (stalled)`
            : `still progressing at the ${limits.capMs} ms cap`;
        expect(
          mismatches,
          `DOM and snapshot did not converge: ${reason}; active tab trajectory: ${formatDrainTrajectory(samples)}`
        ).toEqual([]);
      }
      await this.page.waitForTimeout(intervals[Math.min(i, intervals.length - 1)]!);
    }
  }

  /**
   * エクスポートをトリガしてダウンロード ZIP を一時ファイルに保存し、そのパスを返す。
   * casual の pre-export Turnstile はテストキーで自動 pass する。
   *
   * 導線は 2 つある: 左のダウンロードボタン (`#download-btn`。メニューを開かずに書き出す) と、問題パネルの
   * 「ログをダウンロード」(`#download-log-btn`。exam はこちらに一本化される)。どちらも全タブの ZIP (#779)。
   */
  private async exportAndSave(route: ExportRoute): Promise<string> {
    const downloadPromise = this.page.waitForEvent('download', { timeout: 90_000 });
    await this.page.locator(route === 'logButton' ? '#download-log-btn' : '#download-btn').click();
    // casual/class/assignment は提出前セルフレビュー (ADR-0022) が割り込むので続行する。
    // exam には無いので未出現でも握り潰す。
    await this.proceedSelfReviewIfPresent();
    const download: Download = await downloadPromise;
    const dir = mkdtempSync(join(tmpdir(), 'tc-e2e-dl-'));
    const dest = join(dir, download.suggestedFilename());
    await download.saveAs(dest);
    return dest;
  }

  /** セルフレビューダイアログが出ていれば「続行」する (出ていなければ何もしない)。 */
  private async proceedSelfReviewIfPresent(): Promise<void> {
    const proceed = this.page.locator('.self-review-btn-proceed');
    try {
      await proceed.waitFor({ state: 'visible', timeout: 15_000 });
      await proceed.click();
    } catch {
      /* セルフレビュー無しのモード、または既に閉じている */
    }
  }

  /**
   * 監督コードを入れて「開始」を押す (#229)。問題パッケージは入口で選んで届いているものを使う (#889)。
   * 解錠できたかどうかは見ない (誤コードの拒否を確かめるときにも使う)。
   *
   * 復号の Argon2id (64 MiB / 3 iters) はメインスレッドで同期に走るので、押した直後の数秒は
   * ページが固まる。ここでは押すところまでで、結果は `unlockExam` / 呼び出し側の assert が待つ。
   */
  async submitExamGate(code: string): Promise<void> {
    await this.page.locator('#exam-gate-code').fill(code);
    const start = this.page.locator('#exam-gate-start');
    await expect(start).toBeEnabled();
    await start.click();
  }

  /**
   * ゲートの人間確認 (Turnstile + session/start) が済むのを待つ。解錠は確認を待たないので、すぐ解錠すると署名用の token を
   * 取り直し、短い操作では書き出しまでに署名が付かない。署名付きチェックポイントを求める spec は、解錠の前にこれを呼ぶ
   */
  async waitExamAttestation(): Promise<void> {
    await expect(this.page.locator('#exam-gate-attestation')).toHaveAttribute('data-attestation-state', 'verified', {
      timeout: 30_000,
    });
  }

  /**
   * 試験ゲートを解錠して、エディタとイベント記録 (#0 と、束縛したチェーンの先頭) が立ち上がるまで待つ。
   * 解錠後はゲートが外れて `html[data-app-state]` が `ready` になる。
   */
  async unlockExam(code: string): Promise<void> {
    await this.submitExamGate(code);
    await this.waitExamUnlocked();
  }

  /** 監督コードなしの試験 (#1624) を「開始」だけで始めて、`unlockExam` と同じ所まで待つ。 */
  async startExamWithoutCode(): Promise<void> {
    await expect(this.page.locator('#exam-start-gate')).toHaveAttribute('data-proctor-code', 'none');
    await expect(this.page.locator('#exam-gate-code')).toBeHidden();
    await this.page.locator('#exam-gate-start').click();
    await this.waitExamUnlocked();
  }

  private async waitExamUnlocked(): Promise<void> {
    await expect.poll(() => this.appState(), { timeout: UNLOCK_TIMEOUT_MS }).toBe('ready');
    await expect(this.page.locator('#exam-start-gate')).toHaveCount(0);
    await this.waitReady();
  }

  /**
   * 左のダウンロードボタン (`#download-btn`) で全タブをエクスポートする。保存パスを返す。
   * ZIP 名はタブ 1 つなら `<name>_TC<ts>.zip`、2 つ以上なら `ALL_TC<ts>.zip` (#779)。
   */
  exportAllTabs(): Promise<string> {
    return this.exportAndSave('allTabs');
  }

  /**
   * 問題パネルの「ログをダウンロード」(`#download-log-btn`) で全タブ ZIP を出す。保存パスを返す。
   * class / assignment / exam の提出導線 (exam は左のメニューが隠れてこちらだけになる)。
   */
  exportViaLogButton(): Promise<string> {
    return this.exportAndSave('logButton');
  }
}

/** editor のタブ要素 (状態契約の data-* を持つ)。 */
const TAB_SELECTOR = '#editor-tabs .editor-tab';

/**
 * `expectConsistent` が「止まっている」とみなすまでの、1 件も進まない時間 (#892)。ブラウザを 1 コアに絞って他の
 * 負荷と並べた実測 (約 1.3 件/秒) で、進んだ観測どうしの間が最長 2.4 秒だったので、その 8 倍を取る。PoSW の Worker
 * が応答を落としたときにメインスレッドへ切り替えるまでの期限 (shared の `PoswManager` の 30 秒) より短いので、
 * 応答が失われた止まり方も見逃さない。
 */
const CONSISTENT_STALL_MS = 20_000;

/**
 * `expectConsistent` が進み続けていても諦める上限 (#892)。#783 の長い composition (約 164 件) を CI で掃く
 * ために延ばした値 (120 秒) と同じ。model の `Type` の最長 (約 36 文字 = 約 180 件) も、CI の約 5 件/秒なら
 * 40 秒弱で掃ける (以前の固定 30 秒はこの最長とほぼ同じで、nightly で `still has N pending` になった)。
 */
const CONSISTENT_CAP_MS = 120_000;

/** `__tcTestSnapshot` のタブ 1 本分 (editor の `core/stateContract.ts` の `TestSnapshotTab`)。 */
export interface EditorSnapshotTab {
  id: string;
  /** 拡張子込みの名前 (DOM の `data-filename` と同じ表現) */
  filename: string;
  language: string;
  /** タブの列にあるか (#1311。閉じたファイルは false) */
  open: boolean;
  content: string;
  totalEvents: number;
  pendingCount: number;
  currentHash: string | null;
  /** タブの記録の仕様 (#937。既定は typing-proof@2 = #1386。legacy は dev の上書きか、切り替えより前のタブ。試験は問題パッケージの形式が決める = #1144) */
  proofSpec: 'legacy' | 'typing-proof@2';
}

/** `__tcTestSnapshot` の戻り値 (editor の `core/stateContract.ts` の `TestSnapshot`)。 */
export interface EditorSnapshot {
  appState: string | null;
  activeTabId: string | null;
  tabs: EditorSnapshotTab[];
}

/** DOM から読んだタブ 1 本分 (`.editor-tab` の data-*)。 */
export interface DomTab {
  id: string;
  filename: string;
  language: string;
  active: boolean;
  /** 生の VerificationState (`pending` / `verified` / `failed` / `skipped`) */
  verification: string;
}

/**
 * ページ内で DOM の状態契約と snapshot を同時に読み、食い違いを文字列で返す (一致なら空)。あわせて、待ちの判定
 * (scripts/drain-wait.mjs) に使うアクティブなタブの処理待ち (`pending`) と確定件数 (`committed`) を返す
 * (アクティブなタブが無ければ null)。`page.evaluate` に渡すのでクロージャの外の値を参照しない。
 */
function readContractMismatches(tabSelector: string): {
  mismatches: string[];
  pending: number | null;
  committed: number | null;
} {
  const fn = (window as unknown as { __tcTestSnapshot?: () => EditorSnapshot }).__tcTestSnapshot;
  if (!fn) return { mismatches: ['__tcTestSnapshot not available (dev hook missing)'], pending: null, committed: null };
  const snap = fn();
  const tabEls = [...document.querySelectorAll<HTMLElement>(tabSelector)];
  const domTabs = tabEls.map((el) => ({
    id: el.dataset.tabId ?? '',
    filename: el.dataset.filename,
    language: el.dataset.language,
    active: el.dataset.active,
  }));
  const out: string[] = [];
  // タブに見える文字 (.tab-filename + .tab-extension) は data-filename と同じ (#828)。
  // 改名の編集中 (.tab-filename-input がある間) は名前の span が隠れて入力欄が出ているので見ない。
  for (const el of tabEls) {
    if (el.querySelector('.tab-filename-input')) continue;
    const visible = `${el.querySelector('.tab-filename')?.textContent ?? ''}${el.querySelector('.tab-extension')?.textContent ?? ''}`;
    if (visible !== el.dataset.filename) {
      out.push(`visible name: tab ${el.dataset.tabId} shows "${visible}" but data-filename="${el.dataset.filename}"`);
    }
  }
  const domIds = domTabs.map((t) => t.id);
  // 閉じたファイル (#1311) は snapshot にだけある
  const snapIds = snap.tabs.filter((t) => t.open).map((t) => t.id);
  if (JSON.stringify(domIds) !== JSON.stringify(snapIds)) {
    out.push(`tab order: dom=${JSON.stringify(domIds)} snapshot=${JSON.stringify(snapIds)}`);
  }
  const domActive = domTabs.filter((t) => t.active === 'true').map((t) => t.id);
  const badActive = domTabs.filter((t) => t.active !== 'true' && t.active !== 'false').map((t) => t.id);
  if (badActive.length > 0) out.push(`data-active is neither "true" nor "false" on ${JSON.stringify(badActive)}`);
  const expectedActive = snap.activeTabId === null ? [] : [snap.activeTabId];
  if (JSON.stringify(domActive) !== JSON.stringify(expectedActive)) {
    out.push(`active: dom=${JSON.stringify(domActive)} snapshot.activeTabId=${JSON.stringify(snap.activeTabId)}`);
  }
  for (const st of snap.tabs) {
    const dt = domTabs.find((t) => t.id === st.id);
    if (!dt) continue;
    if (dt.filename !== st.filename) out.push(`filename of ${st.id}: dom=${dt.filename} snapshot=${st.filename}`);
    if (dt.language !== st.language) out.push(`language of ${st.id}: dom=${dt.language} snapshot=${st.language}`);
  }
  const count = document.getElementById('event-count')?.dataset.count;
  const hash = document.getElementById('current-hash')?.dataset.hash;
  const activeTab = snap.tabs.find((t) => t.id === snap.activeTabId);
  if (activeTab) {
    if (activeTab.pendingCount !== 0)
      out.push(`active tab ${activeTab.id} still has ${activeTab.pendingCount} pending`);
    if (count !== String(activeTab.totalEvents)) {
      out.push(`event count: dom=${count} snapshot.totalEvents=${activeTab.totalEvents}`);
    }
    if (hash !== (activeTab.currentHash ?? ''))
      out.push(`hash: dom=${hash} snapshot.currentHash=${activeTab.currentHash}`);
    const selected = (document.getElementById('language-selector') as HTMLSelectElement | null)?.value;
    if (selected !== activeTab.language) {
      out.push(`#language-selector: dom=${selected} snapshot.language=${activeTab.language}`);
    }
  } else {
    if (count !== '0') out.push(`event count with no open tab: dom=${count} (expected 0)`);
    if (hash !== '') out.push(`hash with no open tab: dom=${hash} (expected empty)`);
  }
  const noOpenFile = document.getElementById('no-open-file')?.hidden === false;
  if (noOpenFile !== (snap.tabs.length > 0 && !activeTab)) {
    out.push(
      `#no-open-file: visible=${noOpenFile}, snapshot has ${snap.tabs.length} files, active=${snap.activeTabId}`
    );
  }
  return { mismatches: out, pending: activeTab?.pendingCount ?? null, committed: activeTab?.totalEvents ?? null };
}

/** エディタのモード (URL の 1 段目)。 */
export type EditorMode = 'casual' | 'class' | 'assignment' | 'exam';

/** export の導線。`allTabs` は左のダウンロードボタン (`#download-btn`)、`logButton` は問題パネルのボタン。どちらも全タブの ZIP (#779)。 */
export type ExportRoute = 'allTabs' | 'logButton';

export interface OpenModeOptions {
  /** 利用規約を同意済みにしてモーダルを飛ばす。既定: casual 以外で true。 */
  acceptTerms?: boolean;
  /** 起動時の画面共有の選択ダイアログ (class / exam) で選ぶ側。省略時はダイアログに触らない。 */
  screenShare?: 'share' | 'optOut';
  /** エディタと #0 の記録まで待つ。既定 true (問題読込・試験ゲートの手前で止まるモードは false)。 */
  waitReady?: boolean;
}

/** 試験ゲートの解錠 (署名検証 + Argon2id の復号 + セッション構築) を待つ上限。CI の遅いランナーでも収まる余裕を取る。 */
const UNLOCK_TIMEOUT_MS = 120_000;

/** `waitForSynced` が event-count の安定を待つ上限。 */
const SYNC_STABLE_TIMEOUT_MS = 30_000;

/**
 * 利用規約の同意フラグを、ページのスクリプトより先に localStorage へ入れる。
 * 形式は editor の `TermsHandler.markTermsAccepted` と同じ (`version` が一致しないと未同意扱い)。
 *
 * init script はページのスクリプトより先に走るので、規約チェック (起動フローの後段) の前に入っている。ページの中のリンクが開く
 * 別のウィンドウにも要るときは、先に context を渡す (開いた後のページに足しても間に合わない)。
 */
export async function installTermsAccepted(target: Page | BrowserContext): Promise<void> {
  await target.addInitScript(() => {
    const KEY = 'typedcode-terms-accepted';
    const now = Date.now();
    const value = JSON.stringify({ version: '1.4', timestamp: now, agreedAt: new Date(now).toISOString() });
    const put = () => {
      try {
        window.localStorage.setItem(KEY, value);
      } catch {
        /* 保存不可環境では諦める (モーダルが出るので呼び出し側の待ちで気付ける) */
      }
    };
    put();
  });
}

/**
 * ZIP 内の proof のエントリ名一覧 (ZIP の並び = export したタブの順)。`<name>_proof.json` と、同名のタブに付く
 * `<name>_proof_<N>.json` の両方を数える (#1091)。
 */
export async function listProofEntries(zipPath: string): Promise<string[]> {
  const buf = await readFileBuffer(zipPath);
  const zip = await JSZip.loadAsync(buf);
  return proofEntryNames(zip);
}

/**
 * ZIP 内の proof のエントリ名 (ZIP の並び)。判定は shared の `isProofExportFilename` (verify-cli の ZIP 抽出と verify Web の
 * 読込が使う規則) をそのまま使い、e2e に別の規則を持たない (#1091 / #1108)。かつての「名前が `_proof.json` で終わる」
 * 判定は同名のタブの `_proof_<N>.json` を見ず、ZIP 内の proof と CLI の判定の照合 (#1076) から外していた。
 */
function proofEntryNames(zip: JSZip): string[] {
  return Object.keys(zip.files).filter(isProofExportFilename);
}

/** ZIP 内の全エントリ名一覧 (screenshots/ の有無確認などに使う)。 */
export async function listZipEntries(zipPath: string): Promise<string[]> {
  const buf = await readFileBuffer(zipPath);
  const zip = await JSZip.loadAsync(buf);
  return Object.keys(zip.files);
}

/** ZIP 内の指定エントリをテキストとして読む (tab-switches.json など)。無ければ throw。 */
export async function readZipEntryText(zipPath: string, entryName: string): Promise<string> {
  const buf = await readFileBuffer(zipPath);
  const zip = await JSZip.loadAsync(buf);
  const entry = zip.files[entryName];
  if (!entry) throw new Error(`no ${entryName} in ${zipPath} (entries: ${Object.keys(zip.files).join(', ')})`);
  return entry.async('string');
}

/**
 * ZIP から最初の proof.json を取り出し、`mutate` で書き換えた JSON を一時ファイルに
 * 書き出してパスを返す。改ざん検出 (負のオラクル) シナリオ用。`mutate` を省くと
 * 無改ざんの proof.json をそのまま書き出す (positive control 用)。「最初の proof」は ZIP の並びで先頭の proof
 * (`proofEntryNames`)。export はタブの順に書くので、先頭の proof の名前には番号が付かない。
 */
export async function extractProofJson(
  zipPath: string,
  mutate?: (proof: Record<string, unknown>) => void
): Promise<string> {
  const buf = await readFileBuffer(zipPath);
  const zip = await JSZip.loadAsync(buf);
  const [entryName] = proofEntryNames(zip);
  if (!entryName) throw new Error(`no proof entry in ${zipPath}`);
  const raw = await zip.files[entryName]!.async('string');
  const proof = JSON.parse(raw) as Record<string, unknown>;
  if (mutate) mutate(proof);
  const dir = mkdtempSync(join(tmpdir(), 'tc-e2e-proof-'));
  const dest = join(dir, mutate ? 'tampered_proof.json' : 'clean_proof.json');
  await writeFile(dest, JSON.stringify(proof));
  return dest;
}

/**
 * export ZIP を読み、書き換えた ZIP を一時ファイルに書き出してパスを返す (verify Web に ZIP の
 * まま渡す改ざん / 破損シナリオ用。`extractProofJson` の ZIP 版)。
 *
 * - `mutateProof`: ZIP 内の全 proof (`listProofEntries` と同じ判定。同名のタブの `_proof_<N>.json` も含む) を
 *   JSON として書き換える (hash は再計算しない)
 * - `renameProof`: proof のエントリ名のベースを置き換える (`<base>_proof.json`。番号付きの名前は番号を保って
 *   `<base>_proof_<N>.json`。#1108)。同じ export から作った ZIP を 2 つ同時に verify Web へ入れると、表示名
 *   (`data-filename`) が同じになってどちらの行か区別できないため
 * - `extraEntries`: 追加するエントリ (名前 → 中身の文字列。壊れた proof の注入など)
 * - `dropEntry`: true を返したエントリを書き出さない (スクリーンショットの剥ぎ取りなど。#722)
 */
export async function writeZipVariant(
  zipPath: string,
  opts: {
    mutateProof?: (proof: Record<string, unknown>) => void;
    renameProof?: string;
    extraEntries?: Record<string, string>;
    dropEntry?: (name: string) => boolean;
    /** 出力ファイル名 (拡張子込み)。既定は `variant.zip`。verify Web のフォルダ名になる。 */
    outName?: string;
  }
): Promise<string> {
  const src = await JSZip.loadAsync(await readFileBuffer(zipPath));
  const out = new JSZip();
  for (const [name, entry] of Object.entries(src.files)) {
    if (entry.dir) continue;
    if (opts.dropEntry?.(name)) continue;
    if (isProofExportFilename(name)) {
      let raw = await entry.async('string');
      if (opts.mutateProof) {
        const proof = JSON.parse(raw) as Record<string, unknown>;
        opts.mutateProof(proof);
        raw = JSON.stringify(proof);
      }
      out.file(opts.renameProof ? renameProofEntry(name, opts.renameProof) : name, raw);
    } else {
      out.file(name, await entry.async('uint8array'));
    }
  }
  for (const [name, content] of Object.entries(opts.extraEntries ?? {})) out.file(name, content);
  const dir = mkdtempSync(join(tmpdir(), 'tc-e2e-zip-'));
  const dest = join(dir, opts.outName ?? 'variant.zip');
  await writeFile(dest, await out.generateAsync({ type: 'nodebuffer' }));
  return dest;
}

/**
 * proof のエントリ名のベースを `base` に置き換える。ディレクトリと番号 (`_proof_<N>`) は保つ (#1108)。番号を落とすと、
 * 同名のタブの 2 つの proof が同じ名前になり、後から書いた方が先の方を上書きする。
 */
function renameProofEntry(name: string, base: string): string {
  return name.replace(
    /[^/]*_proof(_\d+)?\.json$/i,
    (_match, suffix: string | undefined) => `${base}_proof${suffix ?? ''}.json`
  );
}

/**
 * proof を改ざんする (tamper-detection.spec と同じ手口): 中ほどの content-change イベントの
 * data にゼロ幅文字を足す。hash を再計算しないのでハッシュチェーンが切れ、検証は失敗するべき。
 */
export function tamperFirstContentChange(proof: Record<string, unknown>): void {
  const tp = (proof.proof ?? proof) as { events?: Array<Record<string, unknown>> };
  const target = (tp.events ?? []).find(
    (e) => e.type === 'contentChange' && typeof e.data === 'string' && (e.data as string).length > 0
  );
  if (!target) throw new Error('no content-change event with data to tamper');
  target.data = `\u200b${target.data as string}`;
}

/** proof イベント 1 件 (ホワイトボックス assert 用の緩い型)。 */
export interface ProofEvent {
  type: string;
  inputType?: string | null;
  data?: unknown;
  [k: string]: unknown;
}

/**
 * 署名済み checkpoint envelope (`/api/checkpoint/sign` の戻り) の緩い型。
 * 全フィールドを optional にしてあるのは、E2E が assert したいのが「envelope が実在して
 * 中身が空でない」ことだけだから (payload の厳密な検証は verify-cli と shared が担う)。
 */
export interface ProofSignedCheckpoint {
  payload?: { serverTimestamp?: string; [k: string]: unknown };
  signature?: string;
  keyId?: string;
  [k: string]: unknown;
}

/** proof の checkpoint 1 件 (署名 envelope の有無を見るための緩い型)。 */
export interface ProofCheckpoint {
  eventIndex?: number;
  signature?: ProofSignedCheckpoint;
  [k: string]: unknown;
}

/**
 * proof が root のサーバアンカー (session/start の token。ADR-0017) を名乗っているか (#937)。
 * legacy 1.2.0 は `rootAnchored: true` で、typing-proof@2 は `rootAnchored` を持たず `sessionStartToken`
 * (session-token@2) を持つことで名乗る。名乗りを見るだけで、token の署名と root への束縛は verify-cli が検証する
 * (`--result-json` の `rootAnchored` / `--require-root-anchor`)。
 */
export function claimsRootAnchor(proof: object): boolean {
  const fields = proof as {
    kind?: unknown;
    rootAnchored?: unknown;
    sessionStartToken?: { payload?: { kind?: unknown } };
  };
  if (fields.kind === 'typing-proof') return fields.sessionStartToken?.payload?.kind === 'session-token';
  return fields.rootAnchored === true;
}

/** ZIP 内の最初の proof.json 全体を読み出す (rootAnchored / sessionStartToken 等のトップレベル assert 用)。 */
export async function readProofJson(zipPath: string): Promise<Record<string, unknown>> {
  const buf = await readFileBuffer(zipPath);
  const zip = await JSZip.loadAsync(buf);
  const [entryName] = proofEntryNames(zip);
  if (!entryName) throw new Error(`no proof entry in ${zipPath}`);
  return JSON.parse(await zip.files[entryName]!.async('string')) as Record<string, unknown>;
}

/** ZIP 内の最初の proof.json から events 配列を読み出す (イベント種別/isTrusted の検証用)。 */
export async function readProofEvents(zipPath: string): Promise<ProofEvent[]> {
  const buf = await readFileBuffer(zipPath);
  const zip = await JSZip.loadAsync(buf);
  const [entryName] = proofEntryNames(zip);
  if (!entryName) throw new Error(`no proof entry in ${zipPath}`);
  const proof = JSON.parse(await zip.files[entryName]!.async('string')) as {
    proof?: { events?: ProofEvent[] };
  };
  return proof.proof?.events ?? [];
}

/**
 * ZIP 内の全 proof (`listProofEntries` と同じ判定。同名のタブの `_proof_<N>.json` も含む) から events 配列を
 * 読み出す (全タブ export の proof ごとの検査用)。キーは ZIP のエントリ名。
 */
export async function readAllProofEvents(zipPath: string): Promise<Map<string, ProofEvent[]>> {
  const buf = await readFileBuffer(zipPath);
  const zip = await JSZip.loadAsync(buf);
  const result = new Map<string, ProofEvent[]>();
  for (const entryName of proofEntryNames(zip)) {
    const proof = JSON.parse(await zip.files[entryName]!.async('string')) as {
      proof?: { events?: ProofEvent[] };
    };
    result.set(entryName, proof.proof?.events ?? []);
  }
  return result;
}

async function readFileBuffer(path: string): Promise<Buffer> {
  const { readFile } = await import('node:fs/promises');
  return readFile(path);
}

/** casual の session DB の名前 (editor の `storageKeys.sessionDbName()`。casual は名前空間なし) */
export const CASUAL_SESSION_DB = 'typedcode-session';

/**
 * casual の session DB で、ただ 1 つの tabs レコードの content の末尾に `suffix` を足す (#413)。
 * PoSW の処理待ちが残ったまま閉じた状態 (打鍵は content にだけ残り、チェーンに載っていない) を作る。
 *
 * 必ずエディタのページを**閉じた後**に、session DB を書かない入口 (`/`) の別ページから呼ぶ
 * (閉じる前に書くと、閉じるときの保存が content を戻す)。返り値は書き換える前と後の content。
 */
export function appendToStoredTabContent(page: Page, suffix: string): Promise<{ before: string; after: string }> {
  return page.evaluate(
    ({ dbName, suffix }) =>
      new Promise<{ before: string; after: string }>((resolve, reject) => {
        const open = indexedDB.open(dbName);
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const db = open.result;
          const tx = db.transaction(['tabs'], 'readwrite');
          const store = tx.objectStore('tabs');
          const all = store.getAll();
          let result: { before: string; after: string } | null = null;
          all.onsuccess = () => {
            const tabs = all.result as Array<{ content: string }>;
            if (tabs.length !== 1) {
              reject(new Error(`expected exactly one stored tab, found ${tabs.length}`));
              tx.abort();
              return;
            }
            const tab = tabs[0]!;
            result = { before: tab.content, after: tab.content + suffix };
            tab.content = result.after;
            store.put(tab);
          };
          tx.oncomplete = () => {
            db.close();
            if (result) resolve(result);
          };
          tx.onerror = () => reject(tx.error);
        };
      }),
    { dbName: CASUAL_SESSION_DB, suffix }
  );
}

/** session DB に保全された元のコード 1 つ (`unprovenContents` の行のうち、テストが見るもの。#413) */
export interface StoredUnprovenContent {
  tabId: string;
  content: string;
  chainContentLength: number;
}

/** casual の session DB に保全された元のコード (`unprovenContents`。#413) を追記順に読む */
export function readUnprovenContents(page: Page): Promise<StoredUnprovenContent[]> {
  return page.evaluate(
    (dbName) =>
      new Promise<StoredUnprovenContent[]>((resolve, reject) => {
        const open = indexedDB.open(dbName);
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const db = open.result;
          if (!db.objectStoreNames.contains('unprovenContents')) {
            db.close();
            resolve([]);
            return;
          }
          const req = db.transaction(['unprovenContents'], 'readonly').objectStore('unprovenContents').getAll();
          req.onsuccess = () => {
            db.close();
            const rows = req.result as Array<StoredUnprovenContent & { id: number }>;
            resolve(
              rows
                .sort((a, b) => a.id - b.id)
                .map(({ tabId, content, chainContentLength }) => ({ tabId, content, chainContentLength }))
            );
          };
          req.onerror = () => reject(req.error);
        };
      }),
    CASUAL_SESSION_DB
  );
}
