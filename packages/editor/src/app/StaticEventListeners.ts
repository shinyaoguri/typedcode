/**
 * StaticEventListeners - 静的イベントリスナーの設定
 * DOM要素への各種イベントリスナーを設定
 */

import type { AppContext } from '../core/AppContext.js';
import type { CursorPosition, RecordEventInput, DetectedEvent } from '@typedcode/shared';
import { attachExternalTextDrop } from '@typedcode/app-ui/external-text-drop';
import { refusesExternalText } from '../core/inputConditions.js';
import { unknownEdit } from '../editor/unknownEdit.js';
import { CopyDetector, type CopiedText } from '../tracking/CopyDetector.js';
import { InputDetector, type IgnoreTarget } from '../tracking/InputDetector.js';
import { externalPasteEvent } from '../tracking/externalPaste.js';
import { attachExternalTextGuard } from '../tracking/externalTextGuard.js';
import { ignoreWidgetInput, isTextDropOnOverlay } from '../tracking/findWidgetInput.js';
import { routePasteCommandThroughPasteEvent } from '../tracking/pasteCommand.js';
import { isTurnstileConfigured } from '../services/TurnstileService.js';
import { recordsFindReplace } from '../config/proofSpec.js';
import { t } from '../i18n/index.js';
import { showMergedNotification, showNotification } from './AppHelpers.js';
import { handleBeforeUnload } from './beforeUnloadGuard.js';
import { setupResetDialog } from './resetDialog.js';
import { handleTemplateDrop, isTemplateFile } from './TemplateHandler.js';
import { showLanguageDescriptionInTerminal } from './TerminalHandler.js';
import { reserveRunShortcut } from './runShortcut.js';
import { isLanguageSelectable } from '../config/SupportedLanguages.js';
import { stopSketch } from '../execution/stopSketch.js';

/**
 * クリップボードの文字列の改行を、本文の改行にそろえる (#1210)。Monaco は、本文が LF でも Windows ではクリップボードへ CRLF で
 * 書き、貼り付けでは本文の改行に直して入れる。検証側は、コピーした文字列をその時点の本文・貼った文字列と 1 文字ずつ比べる
 */
function withModelEol(text: string, model: { getEOL(): string } | null): string {
  return model ? text.replace(/\r\n|\r|\n/g, model.getEOL()) : text;
}

/**
 * 静的イベントリスナーを設定
 */
export function setupStaticEventListeners(ctx: AppContext): void {
  // テンプレートファイルのドラッグ＆ドロップ
  const editorArea = document.querySelector('.workbench');
  let dropOverlay: HTMLElement | null = null;

  // ドロップオーバーレイを作成
  const createDropOverlay = (): HTMLElement => {
    const overlay = document.createElement('div');
    overlay.className = 'template-drop-overlay';
    overlay.innerHTML = `
      <div class="template-drop-content">
        <i class="fas fa-file-import"></i>
        <h3>${t('template.dropTitle') ?? 'テンプレートをドロップ'}</h3>
        <p>${t('template.dropHint') ?? 'YAMLファイルをここにドロップして読み込み'}</p>
      </div>
    `;
    document.body.appendChild(overlay);
    return overlay;
  };

  /** 外からの貼り付けとドロップを受け付けない試験か (#1322)。試験のタブを開くまで決まらないので、操作のたびに見る */
  const refusesExternal = (): boolean => refusesExternalText(ctx.inputConditions);

  // オーバーレイを表示
  const showDropOverlay = (): void => {
    if (!dropOverlay) {
      dropOverlay = createDropOverlay();
    }
    dropOverlay.classList.remove('hidden');
  };

  // オーバーレイを非表示
  const hideDropOverlay = (): void => {
    dropOverlay?.classList.add('hidden');
  };

  if (editorArea) {
    // ドラッグ開始時（ウィンドウ全体で検知）
    document.addEventListener('dragenter', (e) => {
      if (refusesExternal()) return;
      const event = e as DragEvent;
      const items = event.dataTransfer?.items;

      // エクスプローラーの上では、教材ファイルの取り込みにならない (自由利用では入力ファイルになる。#1395)
      if (event.target instanceof Element && event.target.closest('#explorer')) {
        hideDropOverlay();
        return;
      }

      // ファイルがドラッグされている場合のみ
      if (items && items.length > 0) {
        for (const item of Array.from(items)) {
          if (item.kind === 'file') {
            showDropOverlay();
            break;
          }
        }
      }
    });

    // ドラッグ終了時（ウィンドウから離れた時と、受け付けない場所 (エクスプローラーなど) で離した時）。
    // dragenter は要素をまたぐたびに起きるので、数では数えない (#1394)
    document.addEventListener('dragleave', (e) => {
      const event = e as DragEvent;
      if (!(event.relatedTarget instanceof Node)) hideDropOverlay();
    });

    // ドラッグオーバー時のデフォルト動作を防止（ドロップを許可）
    editorArea.addEventListener('dragover', (e) => {
      const event = e as DragEvent;
      // ファイルがドラッグされている場合のみドロップを許可
      const items = event.dataTransfer?.items;
      if (items && items.length > 0) {
        for (const item of Array.from(items)) {
          if (item.kind === 'file') {
            event.preventDefault();
            event.dataTransfer!.dropEffect = 'copy';
            break;
          }
        }
      }
    });

    // ドロップ時の処理
    editorArea.addEventListener('drop', async (e) => {
      const event = e as DragEvent;
      const files = event.dataTransfer?.files;

      // オーバーレイを非表示
      hideDropOverlay();

      if (files && files.length > 0) {
        const file = files[0]!;
        // テンプレートファイルかチェック
        if (isTemplateFile(file)) {
          event.preventDefault();
          event.stopPropagation();

          try {
            await handleTemplateDrop(ctx, file);
          } catch (error) {
            console.error('[TemplateImport] Drop error:', error);
            showNotification(t('template.error'));
          }
        }
        // テンプレートファイル以外は取り込まない。外部入力 (externalInput / insertFromDrop) としての記録は、
        // この要素に capture で付けた drop 用の InputDetector (下の「入力検出器の初期化」) が先に行っている
      }
    });

    // ドロップがキャンセルされた場合（ESCキーなど）
    document.addEventListener('drop', hideDropOverlay);
  }

  // 言語切り替え
  const languageSelector = document.getElementById('language-selector') as HTMLSelectElement | null;
  languageSelector?.addEventListener('change', (e) => {
    const target = e.target as HTMLSelectElement;
    const activeTab = ctx.tabManager?.getActiveTab();
    if (activeTab) {
      // 新しく選べない言語 (#953) と試験の許可言語 (#727)。選択肢を隠しても値は直接書き換えられるので、
      // 変更の境界 (TabManager の言語 guard) で判定する
      const requested = target.value;
      const previousLanguage = activeTab.language;
      if (!ctx.tabManager?.setTabLanguage(activeTab.id, requested)) {
        target.value = activeTab.language;
        const message = isLanguageSelectable(requested)
          ? t('notifications.languageNotAllowed', { language: requested })
          : t('notifications.languageNotSelectable', { language: requested });
        showNotification(message, 'language-not-allowed');
        return;
      }
      // このタブで描いているスケッチ (#1295) を止める (結果は言語の変更より先に記録する)
      if (requested !== previousLanguage) stopSketch(ctx.codeExecution, activeTab.id);
      // typing-proof@2 のタブは言語の変更を languageSet として記録する (#935。guard を通った後。legacy は何もしない)
      if (requested !== previousLanguage) ctx.eventRecorder?.recordLanguageSet(activeTab.id, requested);
      ctx.tabUIController?.updateUI();
      showLanguageDescriptionInTerminal(ctx, target.value);
      ctx.runtime.updateIndicator(target.value);
      ctx.runArgsButton?.refresh();
      ctx.programSourcesButton?.refresh();
    }
  });

  // 新規タブ追加ボタン
  const addTabBtn = document.getElementById('add-tab-btn');
  addTabBtn?.addEventListener('click', async () => {
    if (ctx.capabilities.tabLock) return; // タブ固定モード (試験) では新規タブ不可 (ADR-0010/0011)
    if (!ctx.tabManager) return;

    if (isTurnstileConfigured()) {
      showNotification(t('notifications.authRunning'));
    }

    const num = ctx.tabUIController?.getNextUntitledNumber() ?? 1;
    const newTab = await ctx.tabManager.createTab(`Untitled-${num}`, 'c', '');

    if (!newTab) {
      showNotification(t('notifications.authFailed'));
      return;
    }

    await ctx.tabManager.switchTab(newTab.id);
    showNotification(t('notifications.newTabCreated'));
  });

  // 禁止した試験で、拒む処理をすり抜けて外からの文字列が入った (Monaco の変更などで起きうる。#1326)
  const reportIfNotRefused = (text: string): void => {
    if (refusesExternal()) ctx.examConsultation?.externalTextInserted(text);
  };

  // 入力検出器の初期化 (#697)
  const onDetected = async (detectedEvent: DetectedEvent) => {
    console.log('[TypedCode] Detected operation:', detectedEvent);

    if (detectedEvent.type === 'paste') {
      const position: CursorPosition | null = ctx.editor.getPosition();
      const pastedText = detectedEvent.data.text;

      // 内部コンテンツかどうかをチェック
      const isInternal = ctx.contentRegistry.isInternalContent(pastedText);

      if (isInternal) {
        // 内部ペースト - 許可される
        showNotification(t('notifications.internalPasteDetected', { length: detectedEvent.data.length }));

        if (position) {
          // Monaco の変更イベントを通らない編集なので、ここで番号を取る (#1175)
          const group = ctx.tabManager?.getActiveProof()?.nextEditGroup();
          const event: RecordEventInput = {
            type: 'contentChange',
            inputType: 'insertFromInternalPaste',
            data: pastedText,
            rangeLength: detectedEvent.data.length,
            range: {
              startLineNumber: position.lineNumber,
              startColumn: position.column,
              endLineNumber: position.lineNumber,
              endColumn: position.column,
            },
            description: t('notifications.internalPasteDetected', { length: detectedEvent.data.length }),
            ...(group !== undefined && { edit: unknownEdit(group) }),
          };

          ctx.eventRecorder?.record(event);
        }
      } else {
        // 外部ペースト - 禁止される
        showNotification(detectedEvent.message);

        if (position) ctx.eventRecorder?.record(externalPasteEvent(pastedText, position));
        reportIfNotRefused(pastedText);
      }
    } else if (detectedEvent.type === 'drop') {
      // ドロップは常に外部入力として扱う
      showNotification(detectedEvent.message);

      const position: CursorPosition | null = ctx.editor.getPosition();
      if (position) {
        const event: RecordEventInput = {
          type: 'externalInput',
          inputType: 'insertFromDrop',
          data: detectedEvent.data.text,
          rangeLength: detectedEvent.data.length,
          range: {
            startLineNumber: position.lineNumber,
            startColumn: position.column,
            endLineNumber: position.lineNumber,
            endColumn: position.column,
          },
          description: t('notifications.dropDetected', { length: detectedEvent.data.length }),
        };

        ctx.eventRecorder?.record(event);
      }
      reportIfNotRefused(detectedEvent.data.text);
    }
  };

  // コードのコピーと切り取り (#1210)。どちらも `copyOperation` に残す (どちらだったかは、続く編集の原因に出る)
  const onCopied = ({ text, position }: CopiedText) => {
    // 内部の貼り付けの判定に使う
    ctx.contentRegistry.registerCopiedContent(text);
    if (!position) return;

    const data = withModelEol(text, ctx.editor.getModel());
    ctx.eventRecorder?.record({
      type: 'copyOperation',
      data,
      rangeLength: data.length,
      range: {
        startLineNumber: position.lineNumber,
        startColumn: position.column,
        endLineNumber: position.lineNumber,
        endColumn: position.column,
      },
      description: t('notifications.copyDetected', { length: data.length }),
    });
  };

  // 置換の編集に、置換の文字列の出どころを残せるか (#1143)。残せるタブでは、置換欄へ貼った・落とした時点では記録しない。
  // 検索の窓を読めないときは出どころが `unknown` になるので、その時点で記録する (どこにも残らないのを避ける)。
  // 貼った・落としたタブと違うタブで置換したときの記録は `FindReplaceTracker` がする (#1195)
  const recordsReplacementSource = (): boolean => {
    const proof = ctx.tabManager?.getActiveProof();
    return !!proof && recordsFindReplace(proof.spec) && ctx.trackers.findReplace.isTracking;
  };
  const ignoreTarget: IgnoreTarget = (eventType, target) =>
    ignoreWidgetInput(eventType, target, recordsReplacementSource());

  const editorContainer = ctx.editor.getContainerDomNode();
  const dropZone = editorArea instanceof HTMLElement ? editorArea : editorContainer;
  // 禁止した試験では、下の検出器・検索の窓の追跡・Monaco より先に止める (#1322)
  attachExternalTextGuard({
    dropZone,
    editorContainer,
    refuses: refusesExternal,
    isInternalContent: (text) => ctx.contentRegistry.isInternalContent(text),
    onRefused: () => {
      showMergedNotification(t('exam.inputConditions.externalTextDenied'), 'external-text-refused');
      ctx.examConsultation?.externalTextRefused();
    },
  });
  // `paste` イベントを通らない貼り付けは、上の処理にも検出器にも届かない (#1326)。入った後なので、本文にあるかでは見分けられない
  ctx.editor.onDidPaste(({ range, clipboardEvent }) => {
    const pasted = ctx.editor.getModel()?.getValueInRange(range) ?? '';
    if (!clipboardEvent && !ctx.contentRegistry.wasCopied(pasted)) reportIfNotRefused(pasted);
  });

  // paste は Monaco に渡したコンテナ (#editor。Monaco 以外は入らない) で拾う。target は Monaco の
  // 入力要素 (EditContext の div か textarea) でコンテナの子孫になる。document.body で拾うと、ターミナル
  // (xterm の textarea) やエディタ外のフォームへの貼り付けまでコードへの外部入力としてカーソル位置に
  // 記録してしまう (stdin は terminalInput の経路で別に記録される)。
  // コンテナの中でも、検索・置換ウィジェットの検索欄とコマンドパレットへの paste はコードを変えないので拾わない。置換欄への
  // paste は「すべて置換」でコードに入りうるので拾う。詳細は findWidgetInput.ts (#732)
  new InputDetector(editorContainer, onDetected, ['paste'], { ignoreTarget });
  // メニューとコマンドパレットからの貼り付けは、そのままだと paste イベントを起こさず、上の検出器に届かない (#1219)
  routePasteCommandThroughPasteEvent();
  // Ctrl+Enter は実行に使うので、Monaco に空行を入れさせない (#1309)
  reserveRunShortcut();
  // コピーと切り取りは、コードの入力欄からのものだけを拾う。切り取りの記録は、本文から消す編集より前に並べる
  const copyDetector = new CopyDetector(ctx.editor, onCopied);
  ctx.editorController.setRecordPendingCutCallback(() => copyDetector.reportPendingCut());
  // drop はファイルのドロップを受け付けている領域 (editorArea = .workbench。テンプレートの取込とオーバーレイの
  // 範囲) で拾う。検出漏れは証明の信頼性を下げるので、Monaco の外への drop も外部入力として残す。
  // 1 つの検出器だけが drop を聞くので、Monaco の中への drop も 1 回だけ記録される。検索・置換ウィジェットの欄への
  // drop はコードではなく欄に入るので、paste と同じ規則で拾う (#1217)。コードに重なって出るほかの部品への文字列の drop は、
  // コードに入らないので拾わない (#1244)
  new InputDetector(dropZone, onDetected, ['drop'], {
    ignoreTarget: (eventType, target, data) =>
      ignoreTarget(eventType, target, data) || isTextDropOnOverlay(target, data, editorContainer),
  });
  // Monaco の中への文字列のドロップをコードに入れる。上の検出器が記録するドロップだけが入るように、一緒に付ける (#1167)
  attachExternalTextDrop(ctx.editor, () => !refusesExternal());

  // リセット機能 (ダイアログの開閉・確定。a11y は resetDialog.ts)
  setupResetDialog(ctx);

  // ページ離脱時の確認ダイアログ
  // (セッションの isActive は書き換えない。リロードとタブ閉じの区別は下の sessionStorage フラグで行う)
  window.addEventListener('beforeunload', (e) => handleBeforeUnload(ctx, e));

  // bfcache から戻ったとき (作業スペースへの移動・言語切替の後に履歴で戻った場合など) は、確認の抑止を解除して
  // 以後のタブ閉じでは確認が出るようにする
  window.addEventListener('pageshow', (e) => {
    if (e.persisted) ctx.skipUnloadConfirm = false;
  });

  // 全タブの証明 ZIP を書き出す (書き出しは 1 系統・ボタン 1 つ。#779)。タブが無いときの通知は
  // exportAllTabsAsZip が出す
  document.getElementById('download-btn')?.addEventListener('click', () => {
    void ctx.proofExporter.exportAllTabsAsZip();
  });
}
