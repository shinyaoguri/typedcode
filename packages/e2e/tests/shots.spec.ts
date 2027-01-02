import { spawnSync } from 'node:child_process';
import { webcrypto } from 'node:crypto';
import { copyFileSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { devices, expect, test, type BrowserContext, type Locator, type Page } from '@playwright/test';
import { CLANG_BUNDLE_SIZE } from '../../code-runtime/src/origins.js';
import { EditorApp, NEUTRAL_PATH, appendToStoredTabContent, listProofEntries, writeZipVariant } from './helpers/app.js';
import {
  moveSecondEditOutOfBounds,
  RETIRED_EXAM_PACKAGE_PATH,
  writeFrozenExamPackage,
  writeFrozenLegacyExam,
  writeFrozenProof,
  writeRetiredProof,
} from './helpers/frozenProofs.js';
import { ClangDelivery } from './helpers/clangDelivery.js';
import { markStoredTabsAsRetired } from './helpers/retiredTab.js';
import { FIRST_RUN_TIMEOUT_MS, replaceCode, replaceLines, runAndWait, startRun } from './helpers/cExecution.js';
import { explorerSources, openExplorer, requestDeleteFile } from './helpers/explorer.js';
import { centerOf } from './helpers/externalTextDrag.js';
import { openRunArgsDialog, saveRunArgs, showTerminal } from './helpers/runArgs.js';
import { openRunFiles, setRunFiles, textFile } from './helpers/runFiles.js';
import { openScreenshotLightbox, writeScreenshotSubmission } from './helpers/screenshotSubmission.js';
import {
  activeTabId,
  addNamedTab,
  nameActiveTab,
  openProgramSourcesDialog,
  saveProgramSources,
} from './helpers/programSources.js';
import {
  openStatusPage,
  publishBetaWithoutVersionFile,
  publishRevision,
  statusResponses,
} from './helpers/statusPage.js';
import { MIXED_SUBMISSIONS, writeSubmissionZips } from './helpers/submissionSet.js';
import { runTerminalCommand, terminalRows, typeTerminalLine } from './helpers/terminalCommands.js';
import { VerifyWebApp, type PanelViewName } from './helpers/verifyWeb.js';
import {
  appendToEditor,
  authorUrl,
  blockCodeRuntime,
  CHECK_PROBLEMS,
  CHECK_RESULTS,
  checkedCase,
  checksView,
  clickProblemAction,
  createOpfsFolder,
  deleteFolderFileExternally,
  editorGroup,
  examField,
  examForm,
  explorerItem,
  exportReasons,
  MAX_FAKE_RESULTS,
  MAX_PROBLEM,
  openAuthorFolder,
  openChecksView,
  openExamSettings,
  openFromExplorer,
  setFakeVerification,
  setNextPickedFolder,
  startVerifyFromExplorer,
  TWO_PROBLEMS,
  verifyCell,
  verifyPanel,
} from './helpers/author.js';
import { exportFromAuthor } from './helpers/examAuthoring.js';
import { loadExamFixture } from './helpers/examFixture.js';
import { failStorageProbe } from './helpers/faults.js';
import {
  CLASS_POLICIES,
  classPackageFile,
  loadClassPackage,
  sampleClassPackage,
  sampleClassPackageWithExamples,
  waitDialogClosed,
  waitDialogOpen,
} from './helpers/scenario.js';
import { hideAutomationSigns } from './helpers/automationSigns.js';
import { loseSavedExamPackage, sealExam, START_TOKEN } from './helpers/sealedExam.js';
import { chooseSebExamFile, installSebWithConfigKey, SEB_TOKENS } from './helpers/seb.js';
import { writeClassSebSubmissions } from './helpers/sebSubmission.js';

/**
 * 見た目・動きの証跡 (`@shots`, #391 / ADR-0036)。**何も assert しない**。人が見るための画像を吐くだけ。
 *
 * E2E は見た目を画素で比べない (ADR-0034) ので、見た目の正しさの担い手は人の目になる。UI を変えた
 * PR の本文に before/after を載せるための素材を、手元 (`npm run shots -w @typedcode/e2e`) と CI
 * (#393: base と head の両方で同じ spec を撮って並べる) で同じように撮れるようにする。
 *
 * - 通常の E2E (`npm run test -w @typedcode/e2e` / CI のシャード) からは playwright.config.ts の
 *   `grepInvert` で外してある。タイトルの `@shots` が目印
 * - 待ち合わせは data-* の状態契約と既存ヘルパの wait 系だけで行い、翻訳テキストは読まない
 *   (packages/e2e/AGENTS.md)。検証は fast (不変条件 4)
 * - 言語は locale で決める (context が新しく localStorage が空なので、言語設定は navigator.language →
 *   既定の順に落ちる)。時刻・配色・画面幅も固定し、base と head で同じ条件の画像を得る
 * - 撮影後の画像はリポジトリにコミットしない (shots/ は gitignore 済み)。Gyazo へ上げて URL を貼る
 * - 撮影 spec を増やすなら `*.shots.spec.ts` (require-tests がテストに数えない命名) にし、タイトルに `@shots` を付ける
 */

/** 置き場。gitignore 済み。 */
const OUT = fileURLToPath(new URL('../shots/', import.meta.url));
/** コマ撮りの一時置き場 (束ねた後に消す)。 */
const FRAMES = join(OUT, 'frames');

/** 1 コマの表示時間 (ms)。15fps 相当。 */
const FRAME_MS = 67;
/** Gyazo とプレビューで扱いやすい上限。超えたら近似可逆で作り直す。 */
const MAX_WEBP_BYTES = 4 * 1024 * 1024;

/**
 * 撮る画面と、その説明。**並び順・ファイル名・文言はここが正本**。
 *
 * CI (#393) は base と head でこの manifest を読み、同じ `file` 同士を並べる。ファイル名を変えると
 * before/after が対にならなくなるので、変えるときは連番ごと付け直す。実際に撮れたかどうかは
 * CI 側がファイルの有無で見る (撮れなかった画面があっても manifest は残す)。
 */
const SHOTS = [
  { file: '01-editor-typing.webp', caption: 'エディタ (通常モード): コードを打鍵していく様子' },
  { file: '02-editor.png', caption: 'エディタ (通常モード): 打ち終えた状態 (時計とハッシュは隠している)' },
  {
    file: '03-verify-result.png',
    caption: '検証 Web: export した ZIP の検証結果 (整合性・時刻の文と、灰色の「画面共有なし」の項目)',
  },
  {
    file: '04-verify-summary.png',
    caption:
      '検証 Web: 正常な proof と改ざんした proof の ZIP を同時に読んだときのステータスバーの集約 (確認した件数と、合わない所のある件数)',
  },
  {
    file: '06-verify-verifying.png',
    caption: '検証 Web (full モード): 検証中の proof の進捗表示とキャンセルボタン (経過時間は隠している)',
  },
  {
    file: '07-verify-cancelled.png',
    caption: '検証 Web: 検証をキャンセルした proof (未検証の表示と再検証ボタン、ステータスバーのキャンセル件数)',
  },
  {
    file: '08-verify-cancel.webp',
    caption: '検証 Web: 検証中の proof をキャンセルする操作 (キャンセル後に次の proof の検証が進む)',
  },
  {
    file: '09-unproven-content.png',
    caption:
      'エディタ: 処理待ちを残して閉じた後に再開したときの通知 (証明に載らなかった編集。元のコードと証明の文字数、差分とダウンロード)',
  },
  {
    file: '10-unproven-content-diff.png',
    caption: 'エディタ: 同じ通知で差分を開いた状態 (左が証明の版、右が元のコード。読み取り専用)',
  },
  {
    file: '11-verify-analysis-unavailable.png',
    caption:
      '検証 Web: 分析カードで、どの分析器も結果を返せなかった (失敗・時間切れ) ときの表示 (分析器を失敗させたレポートを差し込んで描画)',
  },
  {
    file: '12-verify-analysis-partial.png',
    caption:
      '検証 Web: 分析カードで、一部の分析器だけが結果を返せなかったときの表示 (分析器を失敗させたレポートを差し込んで描画)',
  },
  {
    file: '57-verify-analysis-not-evaluated.png',
    caption:
      '検証 Web: 検査していない証明 (対応していない版) の「プロセス分析」カード (手掛かりなしとは言わない。#1320)',
  },
  {
    file: '13-verify-anchoring.png',
    caption:
      '検証 Web: 時刻アンカーカードを開き、詳細を広げた状態 (post-hoc の判定に使う時刻の要約行と、時間スパン分析の欄)',
  },
  {
    file: '14-storage-low.png',
    caption:
      'エディタ: 起動時の空き容量の試験で書き込めなかったときの警告 (このまま続ける / もう一度確かめる。書き込みを容量切れにして表示)',
  },
  {
    // ファイル名は以前のランディングのまま (#644 の before/after を同じ `/` の画面で対にするため)
    file: '15-landing.png',
    caption: 'エディタ: `/` を開いたところ (練習のエディタが直接開き、上端に利用規約の通知が出る。#644)',
  },
  {
    file: '16-terms-bot-detection.png',
    caption: 'エディタ (授業モード): 利用規約の「Bot検出」を開いた状態 (Turnstile の説明)',
  },
  {
    file: '17-not-found.png',
    caption: 'エディタ: 未知のパス (`/exsm`) を開いたときの「このページはありません」画面 (エディタは起動しない。#644)',
  },
  {
    file: '18-terms-modal.png',
    caption:
      'エディタ (授業モード): 利用規約のモーダルを開いた直後 (冒頭の案内の直後に、どのモードでも証明しないことの注記。#240 / #644)',
  },
  {
    file: '19-problem-examples.png',
    caption:
      'エディタ (授業モード): 入出力例付きの問題を読んだときの問題パネル (問題文の下に「動作確認の例」。入力のコピーボタンと、入力の無い例の「入力なし」。#648)',
  },
  {
    file: '20-author-workspace.png',
    caption:
      '出題 (/author): 教材フォルダを開いた作業画面。左がエクスプローラー (問題・試験)、中央が左右に分けたエディタ (左で本文を編集、右でそのプレビュー)。本文は未保存の印つき (#796。監督コードは隠している)',
  },
  {
    file: '21-exam-gate-attestation-pending.png',
    caption:
      'エディタ (試験モード): 試験開始ゲートで人間確認 (Turnstile) を先行取得している最中。ゲートの中に widget (動くので灰色で塗っている) が出て、確認を待たずに開始できる旨の案内 (#236)。入口で選んだ問題パッケージが読み込まれている (#889)',
  },
  {
    file: '22-exam-gate-attestation-verified.png',
    caption: 'エディタ (試験モード): 試験開始ゲートで人間確認が済んだ状態 (解錠すると #0 が verified になる。#236)',
  },
  {
    file: '23-exam-gate-attestation.webp',
    caption: 'エディタ (試験モード): 試験開始ゲートを開いてから人間確認が済むまでの動き (#236)',
  },
  {
    file: '24-verify-exam-starter-pass.png',
    caption: '検証 Web: 試験束縛カードで、封印 starter と templateInjection が一致したときの Starter 行 (PASS。#718)',
  },
  {
    file: '25-verify-exam-starter-fail.png',
    caption:
      '検証 Web: 試験束縛カードで、封印 starter と違う内容を templateInjection で注入した proof の Starter 行 (FAIL と理由。#718)',
  },
  {
    file: '26-settings-menu.png',
    caption:
      'エディタ (通常モード): 設定メニューを開いた状態。救出 (証明ではない) はここにある。左のダウンロードはメニューを持たないボタン 1 つ (#779。時計とハッシュは隠している)',
  },
  {
    file: '27-author-welcome.png',
    caption: '出題 (/author): 教材フォルダを開く前の起動画面 (フォルダを開く / 新しいフォルダを作る。#796)',
  },
  {
    file: '20-author-workspace-en.png',
    caption: '出題 (/author): 20 と同じ作業画面を英語の画面で (#796)',
  },
  {
    file: '27-author-welcome-en.png',
    caption: '出題 (/author): 27 と同じ起動画面を英語の画面で (#796)',
  },
  {
    file: '28-author-exam-form.png',
    caption:
      '出題 (/author): 試験定義をフォームで開いた画面。3 問のうち 2 問を採用して出題順に並べ、左に配布のビュー (試験定義の一覧と、監督コード・署名鍵の欄。#797 / #1445。監督コードは隠している)',
  },
  {
    file: '29-author-student-preview.png',
    caption:
      '出題 (/author): 試験定義の学生プレビュー。採用した問題を出題順に、問題文・初期コード・公開ケースの入出力例で見せる (#797)',
  },
  {
    file: '28-author-exam-form-en.png',
    caption: '出題 (/author): 28 と同じ試験定義のフォームと配布のビューを英語の画面で (#797 / #1445)',
  },
  {
    file: '29-author-student-preview-en.png',
    caption: '出題 (/author): 29 と同じ学生プレビューを英語の画面で (#797)',
  },
  {
    file: '30-author-copy-conflict.png',
    caption:
      '出題 (/author): 問題を別のフォルダへコピーしようとして、コピー先に同じ名前のファイルがあったときの結果 (何も書かずに衝突したパスを並べる。#800)',
  },
  {
    file: '30-author-copy-conflict-en.png',
    caption: '出題 (/author): 30 と同じコピーの衝突の結果を英語の画面で (#800)',
  },
  {
    file: '31-author-cases-form.png',
    caption:
      '出題 (/author): ケースファイルをフォームで開いた画面。左にケースの一覧 (入出力例・完全一致の印)、右に選んだケースの名前・入出力例として配る・照合・入力・期待する出力と末尾の改行の個数 (#798)',
  },
  {
    file: '31-author-cases-form-en.png',
    caption: '出題 (/author): 31 と同じケースファイルのフォームを英語の画面で (#798)',
  },
  {
    file: '32-author-verify.png',
    caption:
      '出題 (/author): 問題の「検証」で下のパネルに出る解答例 × テストケースの結果表と、不一致のセルの差分 (期待 -2 / 実際 0)。実行の入口は偽物で作る (#799)',
  },
  {
    file: '32-author-verify-en.png',
    caption: '出題 (/author): 32 と同じ検証のパネルを英語の画面で (#799)',
  },
  {
    file: '33-class-tabs.png',
    caption:
      'エディタ (授業モード): 問題を読み込んだ直後のタブ。タブ名は配布した初期コードのファイル名のまま (`p1.c`)。拡張子が二重に付かない (#828)',
  },
  {
    file: '34-verify-spec.png',
    caption:
      '検証 Web: typing-proof@2 の proof (凍結 proof の試験。署名 cp と token 付き) の検証結果。仕様と言語の履歴のカードが出る。時刻アンカーは post-hoc の照合を通って anchored (#939)',
  },
  {
    file: '35-verify-spec-card.png',
    caption:
      '検証 Web: 34 の「仕様と言語の履歴」カード。仕様の識別子 (typing-proof@2) と、チェーンから導いた言語の履歴 (イベント番号付き。#934)',
  },
  {
    file: '36-verify-exam-package-before.png',
    caption:
      '検証 Web: typing-proof@2 の試験 proof (凍結 proof の exam) の試験束縛カード。問題パッケージ未提供なので root 束縛のみで、「問題パッケージ を読み込む」の導線が出る (#941)',
  },
  {
    file: '37-verify-exam-package-bound.png',
    caption:
      '検証 Web: 36 に exam-package@2 を読み込んだ後の試験束縛カード。束縛が検証され (署名・パッケージハッシュ・内容・starter・許可言語・時間枠)、時刻アンカーが exam-t0 になる (#941)',
  },
  {
    file: '38-exam-gate-legacy-format.png',
    caption:
      'エディタ (試験モード): 旧い形式 (legacy) の問題パッケージを選んだ試験開始ゲート。開かずに、出題者に作問画面で書き出し直したパッケージを依頼するよう案内する (#937)',
  },
  {
    file: '39-terminal-run-args-button.png',
    caption:
      'エディタ: ターミナルの見出しの「引数」ボタン。アクティブなタブに保存したプログラムの引数の数を出す (C / C++ だけ。#712)',
  },
  {
    file: '40-run-args-dialog.png',
    caption:
      'エディタ: プログラムの引数のダイアログ。1 つの欄が 1 つの引数で、空白・日本語・空の欄もそのまま渡す (シェルの解釈はしない。#712)',
  },
  {
    file: '41-verify-monitoring-captured.png',
    caption:
      '検証 Web: 画面を共有して撮影した proof の、下のパネルの「画面の記録」。「監視の記録」の行に撮影と共有の記録が出る (#722)',
  },
  {
    file: '42-verify-monitoring-stripped.png',
    caption:
      '検証 Web: 41 の ZIP から screenshots/ を除いたときの「監視の記録」の行 (撮影の記録はあるのに画像が無い。#722)',
  },
  {
    file: '43-verify-monitoring-opted-out.png',
    caption: '検証 Web: 授業モードで画面共有を断った proof の「監視の記録」の行 (共有なしの選択。#722)',
  },
  {
    file: '44-run-files-dialog.png',
    caption:
      'エディタ (自由利用): 実行で使うファイル。C の実行に渡す入力ファイルの一覧と、これまでの実行が書いたファイル (次の実行に渡る) のダウンロード。エクスプローラーに出す (#705 / #1395 / #1306)',
  },
  {
    file: '45-exam-file-step.png',
    caption:
      'エディタ (試験モード): `/exam` を開いたときの、受ける試験のファイルだけを選ぶ段。選ぶとその試験の作業スペースへ移り、監督コードは次の画面で入れる (#889)',
  },
  {
    file: '46-terminal-program-sources-button.png',
    caption:
      'エディタ (自由利用): ターミナルの見出しの「ソース」ボタン。入口の main.c と一緒にコンパイルするタブの数を出す。タブ列のヘッダは `add.h` のまま (C だけ。#713)',
  },
  {
    file: '47-program-sources-dialog.png',
    caption:
      'エディタ (自由利用): 一緒にコンパイルするファイルのダイアログ。候補はほかの C のタブで、選んだ集合は入口のタブごとに保存する (#713)',
  },
  {
    file: '48-verify-recorded-operations.png',
    caption:
      '検証 Web: typing-proof@2 の凍結 proof の「操作の記録」カード (編集の原因・検索と置換・撮影の失敗・実行環境の確認。#1145)',
  },
  {
    file: '49-verify-recorded-operations-legacy.png',
    caption: '検証 Web: legacy 1.2.0 の proof の「操作の記録」カード (この版では記録しない。0 件とは出さない。#1145)',
  },
  {
    file: '50-editor-about.png',
    caption: 'エディタ: バージョン情報 (About。証明フォーマットは新しいタブの仕様。#1336)',
  },
  {
    file: '50-editor-about-en.png',
    caption: 'エディタ: 50 と同じバージョン情報を英語の画面で (#1336)',
  },
  {
    file: '51-verify-about.png',
    caption: '検証 Web: バージョン情報 (About。証明フォーマットは検証できる仕様。#1336)',
  },
  {
    file: '51-verify-about-en.png',
    caption: '検証 Web: 51 と同じバージョン情報を英語の画面で (#1336)',
  },
  {
    file: '52-verify-lightbox.png',
    caption: '検証 Web: 統合グラフの点から開いた、スクリーンショットの拡大表示 (#1340)',
  },
  {
    file: '53-verify-lightbox-closed.png',
    caption: '検証 Web: 52 の拡大表示を Escape で閉じた直後の統合グラフ (#1340)',
  },
  {
    file: '54-author-runtime-load-failure.png',
    caption:
      '出題 (/author): 実行系を読み込めなかったときの「検証」のパネルと「実行」の知らせ。取得を失敗させて表示 (#1381)',
  },
  {
    file: '55-editor-explorer.png',
    caption: 'エディタ (自由利用): 左のバーのボタンで開いたエクスプローラー。開いているソースが並ぶ (#1394)',
  },
  {
    file: '84-editor-explorer-menu.png',
    caption: 'エディタ (自由利用): エクスプローラーの見出しの「…」。テンプレート読込と、削除したファイルが並ぶ (#1513)',
  },
  {
    file: '103-editor-explorer-resize.png',
    caption: 'エディタ (自由利用): エクスプローラーの右の境目を引いて、幅を広げている途中 (#1608)',
  },
  {
    file: '56-author-exam-input.png',
    caption:
      '出題 (/author): 試験の設定の「入力の条件」と「配布物の区分」。貼り付けを禁止し、補完だけを切ったところ (exam-package@2 の形式のときだけ出る。#1321 / #1445)',
  },
  {
    file: '56-author-exam-input-en.png',
    caption: '出題 (/author): 56 と同じ「入力の条件」を英語の画面で (#1321)',
  },
  {
    file: '57-exam-paste-denied-gate.png',
    caption: 'エディタ: 外からの貼り付けを禁止した試験の、監督コードを入れる画面 (#1322)',
  },
  {
    file: '57-exam-paste-denied-gate-en.png',
    caption: 'エディタ: 57 と同じ画面を英語で (#1322)',
  },
  {
    file: '58-exam-paste-refused.png',
    caption: 'エディタ: 貼り付けを禁止した試験で、外の文字列を貼ったところ (#1322)',
  },
  {
    file: '58-exam-paste-refused-en.png',
    caption: 'エディタ: 58 と同じ操作を英語の画面で (#1322)',
  },
  {
    file: '59-exam-conditions-unknown.png',
    caption: 'エディタ: 保存した問題パッケージを読めずに再開した試験 (保存領域を壊して表示。#1322)',
  },
  {
    file: '59-exam-conditions-unknown-en.png',
    caption: 'エディタ: 59 と同じ状態を英語の画面で (#1322)',
  },
  {
    file: '57-verify-replay-partial.png',
    caption:
      '検証 Web: 適用できない編集のある答案 (改ざん) を最後まで再生した位置。シークバーの下に、記録どおりに再現できていないことを出す (#812)',
  },
  {
    file: '58-explorer-closed-file.png',
    caption: 'エディタ (自由利用): タブを閉じたファイルが、エクスプローラーに残っている (#1311)',
  },
  {
    file: '59-delete-file-dialog.png',
    caption: 'エディタ (自由利用): エクスプローラーの「削除」の確認 (#1311)',
  },
  {
    file: '60-self-review-files.png',
    caption:
      'エディタ (自由利用): 書き出しの前の確認に、ZIP に入るファイルが並ぶ。閉じているファイルに印が付く (#1311)',
  },
  {
    file: '61-no-open-file.png',
    caption: 'エディタ (自由利用): ファイルは残っていて、開いているタブが無いときの表示 (#1311)',
  },
  {
    file: '62-exam-assist-off-gate.png',
    caption: 'エディタ: 補完と括弧の自動閉じを切った試験の、監督コードを入れる画面 (#1323)',
  },
  {
    file: '62-exam-assist-off-gate-en.png',
    caption: 'エディタ: 62 と同じ画面を英語で (#1323)',
  },
  {
    file: '63-exam-assist-off.png',
    caption: 'エディタ: 62 の試験の途中。切ってある補助が問題文の上に出る (#1323)',
  },
  {
    file: '63-exam-assist-off-en.png',
    caption: 'エディタ: 63 と同じ画面を英語で (#1323)',
  },
  {
    file: '64-retired-tab.png',
    caption:
      'エディタ: 読むのをやめた typing-proof@1 のタブが保存に残っていたときの通知。書いたコードを確かめて、ダウンロードできる (#1403)',
  },
  {
    file: '65-exam-gate-retired-format.png',
    caption: 'エディタ: 試験の入口が、読むのをやめた exam-package@1 を断った状態 (壊れたファイルとは別の案内。#1403)',
  },
  {
    file: '66-verify-retired-spec.png',
    caption: '検証 Web: 読むのをやめた typing-proof@1 の proof の結果 (対応していない版。改ざんとは扱わない。#1403)',
  },
  {
    file: '67-author-class-input.png',
    caption: '作問画面: 授業の試験の設定で、持ち帰りを選び、補完と自動インデントを切った状態 (#1315 / #1445)',
  },
  {
    file: '67-author-class-input-en.png',
    caption: '作問画面: 67 と同じ画面を英語で (#1315)',
  },
  {
    file: '68-class-assist-off.png',
    caption: 'エディタ: 補完と自動インデントを切った課題。切ってある補助が問題文の上に出る (#1315)',
  },
  {
    file: '68-class-assist-off-en.png',
    caption: 'エディタ: 68 と同じ画面を英語で (#1315)',
  },
  {
    file: '69-verify-class-assist.png',
    caption: '検証 Web: 補助が使えた答案を、補助を切る指定の配布物と照合したカード (違いは参考の表示。#1315)',
  },
  {
    file: '69-verify-class-assist-en.png',
    caption: '検証 Web: 69 と同じカードを英語で (#1315)',
  },
  {
    file: '70-verify-exam-input.png',
    caption:
      '検証 Web: 貼り付けの記録が残り、補助も使えた答案を、どちらも切る指定の試験と照合したカード (参考の表示。#1324)',
  },
  {
    file: '70-verify-exam-input-en.png',
    caption: '検証 Web: 70 と同じカードを英語で (#1324)',
  },
  {
    file: '71-exam-gate-environment.png',
    caption: 'エディタ: Safe Exam Browser を指定した試験を別のブラウザで開いた開始画面。解錠の前に直し方を出す (#1325)',
  },
  {
    file: '71-exam-gate-environment-en.png',
    caption: 'エディタ: 71 と同じ画面を英語で (#1325)',
  },
  {
    file: '72-exam-consultation.png',
    caption:
      'エディタ: Safe Exam Browser の外で開いた試験で、外からの貼り付けが 3 回受け付けられず、「監督者に見せる内容」を開いたところ (#1326)',
  },
  {
    file: '72-exam-consultation-en.png',
    caption: 'エディタ: 72 と同じ画面を英語で (#1326)',
  },
  {
    file: '73-verify-panel-process.png',
    caption:
      '検証 Web: 検証 1 件の画面。中央のコード、下のパネルの「書いた過程」(再生の操作と帯の図)、左のタイムライン、右のサイドバー (#1442)',
  },
  {
    file: '73-verify-panel-process-dark.png',
    caption: '検証 Web: 73 と同じ画面を暗いテーマで (#1442)',
  },
  {
    file: '74-verify-panel-operations.png',
    caption: '検証 Web: 下のパネルの「操作の記録」(#1442)',
  },
  {
    file: '74-verify-panel-operations-dark.png',
    caption: '検証 Web: 74 と同じ画面を暗いテーマで (#1442)',
  },
  {
    file: '75-verify-panel-evidence.png',
    caption: '検証 Web: 下のパネルの「確かめた根拠」(#1442)',
  },
  {
    file: '75-verify-panel-evidence-dark.png',
    caption: '検証 Web: 75 と同じ画面を暗いテーマで (#1442)',
  },
  {
    file: '76-verify-panel-screens.png',
    caption: '検証 Web: 下のパネルの「画面の記録」。撮影した画像が時刻の順に並ぶ (#1442)',
  },
  {
    file: '76-verify-panel-screens-dark.png',
    caption: '検証 Web: 76 と同じ画面を暗いテーマで (#1442)',
  },
  {
    file: '77-author-checks.png',
    caption:
      '作問画面: 「解答例の確認」ですべての問題を確かめ、合わないケースを選んで、下の「テスト結果」に期待と実際を並べたところ (#1444)',
  },
  {
    file: '77-author-checks-light.png',
    caption: '作問画面: 77 と同じ画面を明るいテーマの英語で (#1444)',
  },
  {
    file: '78-author-findings.png',
    caption: '作問画面: 教材のツリーに足りないものと確認の結果を出し、下の「指摘」に直す所を並べたところ (#1444)',
  },
  {
    file: '78-author-findings-light.png',
    caption: '作問画面: 78 と同じ画面を明るいテーマの英語で (#1444)',
  },
  {
    file: '79-author-checks-stale.png',
    caption: '作問画面: 確かめた後に解答例を直して、結果が古くなったところ (#1444)',
  },
  {
    file: '79-author-checks-stale-light.png',
    caption: '作問画面: 79 と同じ画面を明るいテーマの英語で (#1444)',
  },
  {
    file: '80-verify-submissions.png',
    caption:
      '検証 Web: 提出物の一覧 (#1443)。途切れた記録・対応していない版・読めないファイル・ファイルが複数ある提出物が並ぶ',
  },
  {
    file: '80-verify-submissions-dark.png',
    caption: '検証 Web: 80 と同じ画面を暗いテーマで (#1443)',
  },
  {
    file: '81-verify-submissions-filtered.png',
    caption: '検証 Web: 提出物の一覧を「途切れ・未確認だけ」で絞り込み、行を選んだところ (#1443)',
  },
  {
    file: '81-verify-submissions-filtered-dark.png',
    caption: '検証 Web: 81 と同じ画面を暗いテーマで (#1443)',
  },
  {
    file: '82-author-exam-settings.png',
    caption:
      '作問画面: 試験の設定のタブ (#1445)。左の目次と、基本・出題する問題・入力の条件・配布物の区分。貼り付けを禁止し、補完を切って、配慮の案内が出たところ',
  },
  {
    file: '82-author-exam-settings-light.png',
    caption: '作問画面: 82 と同じ画面を明るいテーマの英語で (#1445)',
  },
  {
    file: '83-author-export.png',
    caption:
      '作問画面: 配布のビュー (#1445)。試験定義の一覧と、選んだ試験をまだ書き出せない理由 (未保存の変更・欠けたファイル)、監督コードと署名鍵の欄 (監督コードは隠している)',
  },
  {
    file: '83-author-export-light.png',
    caption: '作問画面: 83 と同じ画面を明るいテーマの英語で (#1445)',
  },
  {
    file: '84-author-missing-file.png',
    caption: '作問画面: 開いている本文のファイルが、画面の外で消えたところ。タブに取り消し線が付く (#1510)',
  },
  {
    file: '85-author-file-menu.png',
    caption: '作問画面: 問題の行を右クリックしたところ (#1508)',
  },
  {
    file: '86-author-rename.png',
    caption: '作問画面: 解答例のファイル名を行の中で変えていて、同じ名前のファイルがあるところ (#1508)',
  },
  {
    file: '87-author-delete.png',
    caption: '作問画面: 問題の削除の確認。消えるファイルと、使っている試験が出る (#1508)',
  },
  {
    file: '88-author-name-error.png',
    caption: '作問画面: 新しい問題に「a:b」と名前を付けて OK を押したところ。base では作られる (#1511)',
  },
  {
    file: '89-author-explorer-tree.png',
    caption:
      '作問画面: 授業の回ごとのフォルダに分けた教材。base では、フォルダと、どの問題も使っていないファイルが見えない (#1509)',
  },
  {
    file: '90-author-explorer-folder-menu.png',
    caption: '作問画面: フォルダの行を右クリックしたところ (#1509)',
  },
  {
    file: '91-author-quick-open.png',
    caption: '作問画面: ファイル名で開く (Ctrl/Cmd+P)。base には無い (#1512)',
  },
  {
    file: '92-author-search.png',
    caption: '作問画面: 教材フォルダ全体の検索 (Ctrl/Cmd+Shift+F)。base には無い (#1512)',
  },
  {
    file: '93-verify-status-page.png',
    caption:
      '検証 Web: 開発者向けの状況ページ (#1506。応答はモック)。上から main の先頭にいる dev・beta・production。dev の API は取得できない、beta と production は配信の記録 (取得時刻は隠している)',
  },
  {
    file: '94-c-compiler-download.png',
    caption: 'エディタ: C の初回実行で、コンパイラの取得が 40% まで進んだところ (#1527。配信はモック)',
  },
  {
    file: '95-author-settings-menu.png',
    caption: '作問画面: 左端のバーの歯車から開く設定メニュー。base には無い (#1551)',
  },
  {
    file: '96-verify-settings-menu.png',
    caption: '検証 Web: 左端のバーの歯車から開く設定メニュー (#1551)',
  },
  {
    file: '97-author-narrow.png',
    caption: '作問画面: 幅 768px のときの左端のバー (#1570)',
  },
  {
    file: '98-verify-narrow.png',
    caption: '検証 Web: 幅 768px のときの左端のバー (#1570)',
  },
  {
    file: '99-author-tab-menu.png',
    caption: '作問画面: 分割したタブを右クリックしたところ。base にはメニューが無い (#1576)',
  },
  {
    file: '100-author-replace.png',
    caption: '作問画面: 正規表現で探して置き換えるところ。base には置き換えの欄が無い (#1577)',
  },
  {
    file: '101-author-multi-select.png',
    caption: '作問画面: 3 つの行を選んで右クリックしたところ。base では最後に押した行だけが選ばれる (#1578)',
  },
  {
    file: '102-author-export-result.png',
    caption:
      '作問画面: 試験を書き出した後の画面と「試験を開くリンク」。base にはリンクが無い (#1603。監督コードは隠している)',
  },
  {
    file: '102-author-export-result-en.png',
    caption: '作問画面: 102 と同じ画面を英語で (#1603)',
  },
  {
    file: '103-author-exam-seb.png',
    caption:
      '作問画面: 試験の設定の「Safe Exam Browser」。教材フォルダの .seb を選び、開始 URL・Config Key と警告が出たところ。左の書き出しのビューに警告の件数。base にはこの節が無い (#1605)',
  },
  {
    file: '103-author-exam-seb-en.png',
    caption: '作問画面: 103 と同じ画面を英語で (#1605)',
  },
  {
    file: '105-terms-proof-and-storage.png',
    caption:
      'エディタ (授業モード): 利用規約の「ハッシュチェーンと証明」と「データ保存」を開いた状態 (SEB の記録とサーバへ送るもの。#1602)',
  },
  {
    file: '122-terms-privacy.png',
    caption: 'エディタ (授業モード): 利用規約の「プライバシーと注意事項」を開いた状態 (アクセス解析と接続情報。#1674)',
  },
  {
    file: '106-editor-panels-open.png',
    caption: 'エディタ (自由利用): ターミナルとログを開いた状態。右上の角の開閉のボタンが塗りつぶしになる (#1613)',
  },
  {
    file: '107-explorer-help-link.png',
    caption:
      'エディタ (自由利用): 入力ファイルを足したエクスプローラーと、開いた設定メニュー。base は「使い方と上限」の開閉、head は使い方のページへのリンクと、メニューの「使い方」 (#1621)',
  },
  {
    file: '108-help-page.png',
    caption: '使い方のページ (`/help/`)。base にはこのページが無い (#1621)',
  },
  {
    file: '108-help-page-en.png',
    caption: '使い方のページ: 108 と同じページを英語で (#1621)',
  },
  {
    file: '109-editor-terminal-commands.png',
    caption:
      'エディタ (自由利用): C のタブのターミナルに gcc と ./main を打ったところ。base ではコマンドを打てない (#1619)',
  },
  {
    file: '110-exam-in-seb.png',
    caption:
      'エディタ: Safe Exam Browser を指定した試験を、その中で開いた画面。試験の赤の代わりに、下のバーが青、上端の線と左下の名前がオレンジになる (#1625)',
  },
  {
    file: '111-exam-gate-without-code.png',
    caption: 'エディタ (試験): 監督コードなしの試験の開始の画面。base では監督コードの欄が出る (#1624)',
  },
  {
    file: '111-exam-gate-without-code-en.png',
    caption: 'エディタ (試験): 111 と同じ画面を英語で (#1624)',
  },
  {
    file: '112-author-exam-without-code.png',
    caption:
      '作問画面: 監督コードを使わない試験の設定と、左の書き出しのビュー。置き場所の案内が出て、コードの欄が無い。base はコードの欄が出る (#1624)',
  },
  {
    file: '112-author-exam-without-code-en.png',
    caption: '作問画面: 112 と同じ画面を英語で (#1624)',
  },
  {
    file: '113-author-result-without-code.png',
    caption:
      '作問画面: 監督コードを使わない試験を書き出した後の画面。コードの所には「なし」と出る (撮影では、base のコードと一緒に隠している)。#1624',
  },
  {
    file: '114-verify-exam-without-code.png',
    caption: '検証 Web: 監督コードなしの試験の試験束縛カード。「監督コード」の行は base に無い (#1624)',
  },
  {
    file: '115-editor-run-button-commands.png',
    caption:
      'エディタ (自由利用): C のタブで実行ボタンを押したところ。ボタンの打ったコマンドがターミナルに出る。base では独自の案内の行が出る (#1628)',
  },
  {
    file: '116-editor-quick-open.png',
    caption: 'エディタ: 上端のバーの欄から、ファイル名で開くところ。閉じたファイルも候補に出る。base には無い (#1636)',
  },
  {
    file: '117-verify-quick-open.png',
    caption: '検証 Web: 上端のバーの欄から、ファイル名で開くところ。base には無い (#1636)',
  },
  {
    file: '118-author-class-seb.png',
    caption:
      '作問画面: 「教室で実施」の授業で Safe Exam Browser の .seb を選んだところ。画面共有と全画面の記録を省く案内と警告が出る。base の授業にはこの節が無い (#1051)',
  },
  {
    file: '118-author-class-seb-en.png',
    caption: '作問画面: 118 と同じ画面を英語で (#1051)',
  },
  {
    file: '119-class-seb-outside.png',
    caption:
      'エディタ (課題): Safe Exam Browser を指定した課題を、その外で開いたところ。上端に案内が出る。base ではこの配布物を開けない (#1051)',
  },
  {
    file: '120-verify-class-seb.png',
    caption:
      '検証 Web: Config Key と合わない SEB の記録がある答案を、SEB を指定した授業の配布物と照合したカード (参考の表示)。base では SEB の行が無い (#1639)',
  },
  {
    file: '120-verify-class-seb-en.png',
    caption: '検証 Web: 120 と同じカードを英語で (#1639)',
  },
  {
    file: '121-author-key-unregistered.png',
    caption:
      '作問画面: 配布のビューに、登録簿に無い keyId を入れたところ。受験者が試験を開けないことを、書き出す前に知らせる。base には知らせが無い (#1664)',
  },
] as const;

type ShotFile = (typeof SHOTS)[number]['file'];

/**
 * 打つコード。コマ撮りのため 1〜2 文字ずつ打つ。閉じ括弧は自動で入るものを使う。自分で `}` を打つと、行の字下げが戻るかが
 * Monaco の色分けの進み具合で変わり、撮るたびに中身が違う (#1520)
 */
const CODE = 'int main(void) {\nreturn 0;';
const CHARS_PER_FRAME = 2;

function out(file: ShotFile): string {
  return join(OUT, file);
}

/**
 * 撮るたびに変わる値 (時計・ハッシュ・イベントの件数など)。場所を残して値だけを見えなくする。Playwright の `mask` は、
 * ダイアログの背景のぼかしで値の縁が隠した範囲の外へにじみ、毎回違う画像になる (#1520)
 */
const VOLATILE_VALUES = [
  '#statusbar-clock',
  '#current-hash',
  '#event-count',
  '#author-sb-token',
  '#author-token',
  '.author-token-value',
  '.author-hash',
  '#vp-overall-time',
  '#status-fetched-at',
  // Monaco の右端の帯。起動の後に描かれるかどうかが、撮るたびに変わる
  '.decorationsOverviewRuler',
].join(', ');

async function hideVolatileValues(context: BrowserContext): Promise<void> {
  await context.addInitScript((selector) => {
    const sheet = new CSSStyleSheet();
    // 件数は桁の幅でも後ろの項目を動かすので、幅も決める
    sheet.replaceSync(
      `:is(${selector}) { visibility: hidden !important; } #event-count { display: inline-block; width: 3em; }`
    );
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
  }, VOLATILE_VALUES);
}

/** 続けて 2 回同じ画像になるまで撮り直す回数の上限 */
const SHOOT_TRIES = 15;

/** Monaco のカーソルは自前のタイマーで点滅し、Playwright の `animations` と `caret` では止まらない */
const HIDE_CURSOR = '.monaco-editor .cursors-layer { visibility: hidden !important; }';

/** 動き (枠の色の変化・重ね表示の出入り) が止まってから撮る。続けて撮った 2 枚が同じになれば止まっている (#1520) */
async function shoot(target: Page | Locator, file: ShotFile, options: { fullPage?: boolean } = {}): Promise<void> {
  const take = () => target.screenshot({ animations: 'disabled', style: HIDE_CURSOR, ...options });
  let shot = await take();
  for (let i = 0; i < SHOOT_TRIES; i++) {
    const next = await take();
    const settled = next.equals(shot);
    shot = next;
    if (settled) break;
  }
  writeFileSync(out(file), shot);
}

/** 撮るたびに変わる値が文の中にあって隠せないとき、その部分を決まった字に置き換える (#1520) */
async function pinText(target: Locator, pattern: RegExp, fixed: string): Promise<void> {
  await target.evaluate(
    (root, { source, flags, fixed }) => {
      const texts = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      while (texts.nextNode()) {
        texts.currentNode.nodeValue = texts.currentNode.nodeValue!.replace(new RegExp(source, flags), fixed);
      }
    },
    { source: pattern.source, flags: pattern.flags, fixed }
  );
}

/** 開始の画面の人間確認が済むまで待つ。確認中の widget は動き続け、撮るたびに違う画像になる (#1520) */
async function settleExamGate(page: Page): Promise<void> {
  await new EditorApp(page)
    .waitExamAttestation()
    .catch(() => console.warn('[shots] 人間確認が済まなかったので、開始の画面をそのまま撮る'));
}

/**
 * 撮る範囲: エディタ (タブ列を含む) からステータスバーまで。全画面だと WebP が大きくなるので
 * 動きのある所に絞る。
 */
async function typingClip(page: Page): Promise<{ x: number; y: number; width: number; height: number }> {
  const viewport = page.viewportSize() ?? { width: 1280, height: 800 };
  const tabs = await page.locator('#editor-tabs').boundingBox();
  const status = await page.locator('.statusbar').boundingBox();
  const top = Math.max(0, Math.floor(tabs?.y ?? 0));
  const bottom = Math.min(viewport.height, Math.ceil(status ? status.y + status.height : viewport.height));
  return { x: 0, y: top, width: viewport.width, height: bottom - top };
}

/**
 * コマを可逆のアニメーション WebP に束ねる (GIF は 256 色に落ちるので使わない)。大きすぎれば
 * 近似可逆 (`-near_lossless`) で作り直す。img2webp が無ければ警告して飛ばす (manifest は残す)。
 */
function bundleWebp(frames: string[], dest: string): void {
  const run = (extra: string[]) =>
    spawnSync('img2webp', ['-loop', '0', '-d', String(FRAME_MS), ...extra, ...frames, '-o', dest], {
      encoding: 'utf8',
    });
  let result = run([]);
  if (result.error && (result.error as NodeJS.ErrnoException).code === 'ENOENT') {
    console.warn(
      '[shots] img2webp が見つからないので WebP を飛ばす (macOS: brew install webp / Debian: apt-get install webp)'
    );
    return;
  }
  if (result.status === 0 && statSync(dest).size > MAX_WEBP_BYTES) {
    result = run(['-near_lossless', '60']);
  }
  if (result.status !== 0) {
    console.warn(`[shots] img2webp が失敗したので WebP を飛ばす: ${result.stderr || result.error}`);
    rmSync(dest, { force: true });
  }
}

/** /author の起動画面 (覚えているフォルダが無い新しい context) を撮る (#796) */
async function shootAuthorWelcome(page: Page, file: ShotFile): Promise<void> {
  await page.goto(authorUrl());
  await expect(page.locator('#author-root')).toHaveAttribute('data-workspace-state', 'welcome', { timeout: 60_000 });
  await shoot(page, file);
}

/** /author の作業画面を撮る (#796)。OPFS の教材フォルダを dev フックで開き、本文を左で編集・右でプレビューする */
async function shootAuthorWorkspace(page: Page, file: ShotFile): Promise<void> {
  await openAuthorFolder(page, 'shots-material-796', {
    ...TWO_PROBLEMS,
    'p1.md': [
      '# 最大値',
      '',
      '1 行目に個数 n、2 行目に n 個の整数が与えられる。最大値を出力せよ。',
      '',
      '## 入力例',
      '',
      '```',
      '3',
      '1 8 4',
      '```',
      '',
    ].join('\n'),
    '中間試験.exam.yaml':
      'format: tc-exam/1\nexamId: midterm\nkind: exam\nlanguages: [c]\nproblems: [p1.problem.yaml, p2.problem.yaml]\n',
  });
  await openFromExplorer(page, 'p1.md', 'statement');
  await page.locator('#author-split-btn').click();
  await editorGroup(page, 1).locator('[data-action="view-preview"]').click();
  await expect(editorGroup(page, 1)).toHaveAttribute('data-view', 'preview');
  await appendToEditor(page, '\n出力の末尾に改行を付けること。');
  await page.locator('body').click({ position: { x: 5, y: 5 } });
  await shoot(page, file);
}

/**
 * /author の検証のパネルを撮る (#799)。実行の入口は dev フックの偽物で、解答例 3 つ (一致 / 不一致 / 時間切れ) ×
 * ケース 2 つの表を作り、不一致のセルを選んで差分を出す
 */
async function shootAuthorVerify(page: Page, file: ShotFile): Promise<void> {
  await openAuthorFolder(page, 'shots-material-799', {
    ...MAX_PROBLEM,
    'max.problem.yaml':
      'format: tc-problem/1\nid: max\ntitle: 最大値\nstatement: max.md\nsolutions: [max-first.c, max-zero.c, max-loop.c]\ncases: max.cases.yaml\n',
    'max-loop.c': 'int main(void) {\n  for (;;) {}\n}\n',
  });
  await setFakeVerification(page, [...MAX_FAKE_RESULTS, { filename: 'max-loop.c', outcome: 'timeout' }]);
  await openFromExplorer(page, 'max-zero.c', 'solution');
  await startVerifyFromExplorer(page, 'max.problem.yaml');
  await expect(verifyPanel(page)).toHaveAttribute('data-verify-state', 'done');
  await verifyCell(page, 1, 1).click();
  await page.locator('body').click({ position: { x: 5, y: 5 } });
  await shoot(page, file);
}

/**
 * /author の解答例の確認・指摘・古くなった結果を撮る (#1444)。実行の入口は dev フックの偽物。base (確認のビューの無い版) では、
 * 教材フォルダを開いた画面だけが写る
 */
async function shootAuthorChecks(page: Page, files: readonly [ShotFile, ShotFile, ShotFile]): Promise<void> {
  // 確かめた時刻が画面に出る
  await page.clock.setFixedTime(new Date('2026-12-26T10:00:00+09:00'));
  await openAuthorFolder(page, 'shots-material-1444', {
    ...CHECK_PROBLEMS,
    'max.md': '# 最大値\n\n整数の列の最大値を出力してください。\n',
    'search.problem.yaml':
      'format: tc-problem/1\nid: search\ntitle: 線形探索\nstatement: search.md\nsolutions: [search.py]\ncases: search.cases.yaml\n',
    'search.py': 'print(input())\n',
    'search.cases.yaml': 'format: tc-cases/1\ncases: [\n',
    'draft.problem.yaml': 'format: tc-problem/1\nid: draft\ntitle: 下書き\n',
    'midterm.exam.yaml':
      'format: tc-exam/1\nexamId: midterm\nkind: exam\nlanguages: [c]\nproblems:\n  - max.problem.yaml\n  - twice.problem.yaml\n',
  });
  await setFakeVerification(page, CHECK_RESULTS);
  await openFromExplorer(page, 'max-zero.c', 'solution');
  const hasChecks = await page.locator('[data-action="view-checks"]').isVisible();
  if (hasChecks) {
    await openChecksView(page);
    await checksView(page).locator('[data-action="check-all"]').click();
    await expect(checksView(page)).toHaveAttribute('data-run-state', 'done');
    await checkedCase(page, 'max.problem.yaml', 1, 1).click();
  }
  await page.mouse.move(640, 5);
  await shoot(page, files[0]);
  if (hasChecks) {
    await page.locator('[data-action="view-explorer"]').click();
    await page.locator('#author-bottom [data-action="bottom-issues"]').click();
    await page.mouse.move(640, 5);
  }
  await shoot(page, files[1]);
  if (hasChecks) {
    await openChecksView(page);
    await page.locator('#author-bottom [data-action="bottom-verify"]').click();
    await appendToEditor(page, '// fixed');
    await expect(verifyPanel(page)).toHaveAttribute('data-stale', 'true');
  }
  await page.mouse.move(640, 5);
  await shoot(page, files[2]);
}

/** /author で開いている本文のファイルが、画面の外で消えたところを撮る (#1510)。base ではタブに印が付かない */
async function shootAuthorMissingFile(page: Page, file: ShotFile): Promise<void> {
  await openAuthorFolder(page, 'shots-material-1510', TWO_PROBLEMS);
  await openFromExplorer(page, 'p2.md', 'statement');
  await openFromExplorer(page, 'p1.md', 'statement');
  await deleteFolderFileExternally(page, 'shots-material-1510', 'p1.md');
  await page.locator('#author-explorer [data-action="refresh"]').click();
  await expect(explorerItem(page, 'p1.md', 'statement')).toHaveAttribute('data-missing', 'true');
  await page.mouse.move(640, 5);
  await shoot(page, file);
}

/** /author のファイルの操作 (行のメニュー・その場の改名・削除の確認) を撮る (#1508)。base には操作が無いので撮れない */
async function shootAuthorFileOperations(page: Page, files: readonly [ShotFile, ShotFile, ShotFile]): Promise<void> {
  await openAuthorFolder(page, 'shots-material-1508', {
    ...TWO_PROBLEMS,
    '中間.exam.yaml': 'format: tc-exam/1\nexamId: m\nkind: exam\nlanguages: [c]\nproblems: [p1.problem.yaml]\n',
  });
  const problem = explorerItem(page, 'p1.problem.yaml');
  await problem.click({ button: 'right' });
  await expect(page.locator('[data-menu="explorer"]')).toBeVisible();
  await shoot(page, files[0]);
  await page.keyboard.press('Escape');

  await explorerItem(page, 'p1-解答.c', 'solution').focus();
  await page.keyboard.press('F2');
  await page.locator('[data-inline-edit]').fill('p2.md');
  await page.keyboard.press('Enter');
  await expect(page.locator('[data-inline-error]')).toBeVisible();
  await shoot(page, files[1]);
  await page.keyboard.press('Escape');

  await problem.focus();
  await page.keyboard.press('Delete');
  await expect(page.locator('[data-dialog="delete-files"]')).toBeVisible();
  await shoot(page, files[2]);
}

/** /author で、授業の回ごとのフォルダに分けた教材 (#1509)。base (フォルダを出さない版) にはフォルダの行が無いので、2 枚目は撮らない */
async function shootAuthorExplorerTree(page: Page, treeFile: ShotFile, menuFile: ShotFile): Promise<void> {
  await openAuthorFolder(page, 'shots-material-1509', {
    '第1回/最大値.problem.yaml':
      'format: tc-problem/1\nid: 最大値\ntitle: 数列の最大値\nstatement: 最大値.md\nstarter: ../共通/util.h\nsolutions: [最大値-解答.c]\n',
    '第1回/最大値.md': '# 数列の最大値\n',
    '第1回/最大値-解答.c': 'int main(void) { return 0; }\n',
    '第2回/合計.problem.yaml': 'format: tc-problem/1\nid: 合計\ntitle: 合計\nstatement: 合計.md\nhints: [ヒント.md]\n',
    '第2回/合計.md': '# 合計\n',
    '第10回/メモ.txt': '次の回に使う案\n',
    '共通/util.h': '#define N 10\n',
    '中間.exam.yaml':
      'format: tc-exam/1\nexamId: m\nkind: exam\nlanguages: [c]\nproblems: [第1回/最大値.problem.yaml]\n',
  });
  await explorerItem(page, '第1回/最大値.md').click();
  await expect(editorGroup(page)).toHaveAttribute('data-active-path', '第1回/最大値.md');
  await shoot(page, treeFile);
  const folder = explorerItem(page, '第2回');
  if ((await folder.count()) === 0) return;
  await folder.click({ button: 'right' });
  await expect(page.locator('[data-menu="explorer"]')).toBeVisible();
  await shoot(page, menuFile);
}

/** /author のタブのメニュー (#1576)。base にはメニューが無いので撮れない */
async function shootAuthorTabMenu(page: Page, file: ShotFile): Promise<void> {
  await openAuthorFolder(page, 'shots-material-1576', { ...TWO_PROBLEMS, 'メモ.txt': '次の回に使う案\n' });
  for (const path of ['p1.problem.yaml', 'p2.problem.yaml', 'メモ.txt']) {
    await explorerItem(page, path).click();
    await expect(editorGroup(page)).toHaveAttribute('data-active-path', path);
  }
  await page.locator('#author-groups .editor-tab').nth(2).click({ button: 'middle' });
  await page.locator('#author-split-btn').click();
  await expect(page.locator('#author-groups .editor-tab')).toHaveCount(3);
  await page.locator('#author-groups .editor-tab').first().click({ button: 'right' });
  await expect(page.locator('[data-menu="tab"]')).toBeVisible();
  await shoot(page, file);
}

/** /author で、複数の行を選んで右クリックしたところ (#1578) */
async function shootAuthorMultiSelect(page: Page, file: ShotFile): Promise<void> {
  await openAuthorFolder(page, 'shots-material-1578', {
    ...TWO_PROBLEMS,
    '古い案/メモ.txt': '去年の案\n',
    '下書き.txt': '下書き\n',
    '予備.txt': '予備\n',
  });
  await explorerItem(page, '下書き.txt').click();
  await expect(editorGroup(page)).toHaveAttribute('data-active-path', '下書き.txt');
  await explorerItem(page, '予備.txt').click({ modifiers: ['Control'] });
  await explorerItem(page, '古い案', 'folder').click({ modifiers: ['Control'] });
  await explorerItem(page, '予備.txt').click({ button: 'right' });
  await expect(page.locator('[data-menu="explorer"]')).toBeVisible();
  await shoot(page, file);
}

/** /author の検索の条件と置き換え (#1577)。base には置き換えの欄が無いので撮れない */
async function shootAuthorReplace(page: Page, file: ShotFile): Promise<void> {
  await openAuthorFolder(page, 'shots-material-1577', {
    '第1回/最大値.c': 'int mx_value = a[0];\nfor (int i = 1; i < n; i++)\n  if (a[i] > mx_value) mx_value = a[i];\n',
    '第1回/最大値.md': '`mx_value` に最大値を入れてください。\n',
    '共通/util.h': 'extern int mx_count;\n',
  });
  await explorerItem(page, '第1回/最大値.c').click();
  await page.keyboard.press('Control+Shift+h');
  await page.locator('#author-search [data-field="query"]').fill('mx_(\\w+)');
  await page.locator('#author-search [data-field="replacement"]').fill('max_$1');
  await page.locator('#author-search [data-action="regex"]').click();
  await expect(page.locator('#author-search')).toHaveAttribute('data-match-count', '5');
  await page.locator('#author-search [data-line="1"]').first().hover();
  await shoot(page, file);
}

/** /author で、ファイル名で開く一覧と、教材フォルダ全体の検索 (#1512)。base には無いので、撮らない */
async function shootAuthorKeyboard(page: Page, quickFile: ShotFile, searchFile: ShotFile): Promise<void> {
  await openAuthorFolder(page, 'shots-material-1512', {
    '第1回/最大値.problem.yaml': 'format: tc-problem/1\nid: 最大値\ntitle: 数列の最大値\nstatement: 最大値.md\n',
    '第1回/最大値.md': '# 数列の最大値\n\n整数が N 個与えられます。最大値を求めてください。\n',
    '第2回/合計.problem.yaml': 'format: tc-problem/1\nid: 合計\ntitle: 合計と最大値\nstatement: 合計.md\n',
    '第2回/合計.md': '# 合計\n\n合計と、その中の最大値を求めてください。\n',
    '共通/util.h': '#define N 10\n',
  });
  await explorerItem(page, '第1回/最大値.md').click();
  await expect(editorGroup(page)).toHaveAttribute('data-active-path', '第1回/最大値.md');
  if ((await page.locator('#quick-open, #author-quick-open').count()) === 0) return;
  await page.keyboard.press('Control+p');
  await page.keyboard.type('最大');
  await shoot(page, quickFile);
  await page.keyboard.press('Escape');
  await page.keyboard.press('Control+Shift+f');
  await page.keyboard.type('最大値');
  await expect(page.locator('#author-search')).toHaveAttribute('data-search-state', 'done');
  await page.locator('#author-search [data-line="3"]').first().click();
  await shoot(page, searchFile);
}

/** /author で、使えない名前の問題を作ろうとする (#1511)。base (名前を確かめない版) では、本文と結びつかない問題ができる */
async function shootAuthorNameError(page: Page, file: ShotFile): Promise<void> {
  await openAuthorFolder(page, 'shots-material-1511', TWO_PROBLEMS);
  await page.locator('#author-explorer [data-action="new-problem"]').click();
  const add = page.locator('[data-dialog="new-problem"]');
  await add.locator('[data-field="name"]').fill('a:b');
  await add.locator('[data-action="ok"]').click();
  await expect(add.locator('[data-dialog-error]').or(explorerItem(page, 'a:b.problem.yaml'))).toBeVisible();
  await shoot(page, file);
}

/**
 * /author の配布のビューを出す (#1445)。base (右から書き出しのパネルが出る版) では、そのパネルを出す。出したのが配布の
 * ビューなら true
 */
async function showAuthorExport(page: Page, kind: 'exam' | 'class'): Promise<boolean> {
  const hasView = await page.locator('[data-action="view-export"]').isVisible();
  await page.locator(hasView ? '[data-action="view-export"]' : '#author-settings-toggle').click();
  await expect(page.locator('#author-build-btn')).toHaveAttribute('data-kind', kind);
  return hasView;
}

/** /author の試験定義をフォームと学生プレビューで撮る (#797)。3 問の教材で 2 問を採用した試験定義を開く */
async function shootAuthorExam(page: Page, formFile: ShotFile, previewFile: ShotFile): Promise<void> {
  await openAuthorFolder(page, 'shots-material-797', {
    ...TWO_PROBLEMS,
    'p1.problem.yaml':
      'format: tc-problem/1\nid: p1\ntitle: 最大値\nstatement: p1.md\nstarter: p1.c\nsolutions: [p1-解答.c]\ncases: p1.cases.yaml\n',
    'p1.md': '# 最大値\n\n1 行目に個数 n、2 行目に n 個の整数が与えられる。最大値を出力せよ。\n',
    'p1.c': '#include <stdio.h>\n\nint main(void) {\n  /* ここに書く */\n  return 0;\n}\n',
    'p1.cases.yaml':
      'format: tc-cases/1\ncases:\n  - name: 例1\n    stdin: "3\\n1 8 4\\n"\n    stdout: "8\\n"\n    public: true\n  - name: 非公開\n    stdin: "1\\n5\\n"\n    stdout: "5\\n"\n',
    'p3.problem.yaml': 'format: tc-problem/1\nid: p3\ntitle: 探索\nstatement: p3.md\n',
    'p3.md': '# 探索\n',
    '中間試験.exam.yaml':
      'format: tc-exam/1\n# 前期の中間試験\nexamId: midterm\nkind: exam\nlanguages: [c]\nproblems:\n  - p2.problem.yaml\n  - p1.problem.yaml\n',
  });
  await page.locator('#author-explorer [data-explorer-path="中間試験.exam.yaml"]').click();
  await expect(editorGroup(page).locator('[data-exam-form]')).toHaveAttribute('data-state', 'ok');
  const hasView = await showAuthorExport(page, 'exam');
  // ボタンの title (ツールチップ) を写さない
  await page.mouse.move(640, 790);
  await shoot(page, formFile);

  await page.locator(hasView ? '[data-action="view-explorer"]' : '#author-settings-toggle').click();
  await editorGroup(page).locator('[data-action="view-preview"]').click();
  await expect(editorGroup(page).locator('[data-exam-preview]')).toHaveAttribute('data-preview-state', 'ok');
  await shoot(page, previewFile);
}

/** /author の試験の設定の「入力の条件」を撮る (#1321)。base (条件を書き出しのパネルで選ぶ版) では、そのパネルだけが写る */
async function shootAuthorExamInput(page: Page, file: ShotFile): Promise<void> {
  await page.setViewportSize({ width: 1280, height: 1500 });
  await openAuthorFolder(page, 'shots-material-1321', {
    ...TWO_PROBLEMS,
    '中間試験.exam.yaml':
      'format: tc-exam/1\nexamId: midterm\nkind: exam\nlanguages: [c]\nproblems:\n  - p2.problem.yaml\n  - p1.problem.yaml\n',
  });
  if (!(await showAuthorExport(page, 'exam'))) return shootBaseExportPanel(page, file);
  await openExamSettings(page, '中間試験.exam.yaml');
  await setExamInput(page, 'A');
  await page.mouse.move(5, 5);
  await shoot(examForm(page), file);
}

/** 警告が 3 件 (アップロード・画面の取得・URL フィルタ) 出る Safe Exam Browser の設定ファイル */
const SEB_WITH_WARNINGS = `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>startURL</key><string>https://moodle.example.ac.jp/mod/quiz/view.php?id=1</string>
<key>browserWindowWebView</key><integer>3</integer>
<key>allowScreenCapture</key><true/>
<key>URLFilterEnable</key><true/>
<key>URLFilterRules</key><array/>
</dict></plist>
`;

/** /author の試験の設定で、Safe Exam Browser の設定ファイルを選んだ状態を撮る (#1605。授業は #1051)。節の無い版 (base) でもそのまま撮る */
async function shootAuthorExamSeb(page: Page, file: ShotFile, kind: 'exam' | 'class' = 'exam'): Promise<void> {
  await page.setViewportSize({ width: 1280, height: 1000 });
  const name = kind === 'exam' ? '期末試験' : '第7回';
  const lines =
    kind === 'exam' ? 'examId: final\nkind: exam\n' : 'examId: week-7\nkind: class\nclassPolicy: classroom\n';
  await openAuthorFolder(page, `shots-material-${kind === 'exam' ? '1605' : '1051'}`, {
    ...TWO_PROBLEMS,
    [`${name}.seb`]: SEB_WITH_WARNINGS,
    [`${name}.exam.yaml`]: `format: tc-exam/1\n${lines}languages: [c]\nproblems: [p1.problem.yaml]\nseb: ${name}.seb\n`,
  });
  await openExamSettings(page, `${name}.exam.yaml`);
  await showAuthorExport(page, kind);
  const toc = page.locator('[data-exam-toc="seb"]');
  if (await toc.isVisible()) {
    await toc.click();
    await expect(page.locator('[data-seb-warning]')).toHaveCount(3);
  }
  await page.mouse.move(640, 5);
  await shoot(page, file);
}

/** /author で試験を書き出した後の画面を撮る (#1603)。監督コードと packageHash は撮るたびに変わるので、値を隠す */
async function shootAuthorExportResult(page: Page, file: ShotFile, definition = 'examId: midterm\n'): Promise<void> {
  const pair = await webcrypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  await exportFromAuthor(
    page,
    {
      folder: 'shots-material-1603',
      files: {
        ...TWO_PROBLEMS,
        '中間試験.exam.yaml': `format: tc-exam/1\n${definition}kind: exam\nlanguages: [c]\nproblems:\n  - p2.problem.yaml\n  - p1.problem.yaml\n`,
      },
    },
    'shots-key',
    await webcrypto.subtle.exportKey('jwk', pair.privateKey)
  );
  const copyLink = page.locator('[data-exam-link="seb"]');
  if ((await copyLink.count()) > 0) {
    await copyLink.click();
    await expect(page.locator('.author-link [role="status"]')).toHaveAttribute('data-copied', 'seb');
  }
  await page.mouse.move(5, 5);
  await shoot(page.locator('.author-result'), file);
}

/** /author の配布のビューに、登録簿に無い keyId を入れたところを撮る (#1664) */
async function shootAuthorUnregisteredKey(page: Page, file: ShotFile): Promise<void> {
  await openAuthorFolder(page, 'shots-material-1664', {
    ...TWO_PROBLEMS,
    '中間試験.exam.yaml':
      'format: tc-exam/1\nexamId: midterm\nkind: exam\nlanguages: [c]\nproblems:\n  - p1.problem.yaml\n',
  });
  await showAuthorExport(page, 'exam');
  await page.locator('#author-keyid').fill('exam-202701-abcdef');
  await page.locator('#author-keyid').blur();
  await page.mouse.move(640, 5);
  await shoot(page, file);
}

/** /author で、監督コードを使わない試験の設定と書き出しのビューを撮る (#1624) */
async function shootAuthorExamWithoutCode(page: Page, file: ShotFile): Promise<void> {
  await openAuthorFolder(page, 'shots-material-1624', {
    ...TWO_PROBLEMS,
    '小テスト.exam.yaml':
      'format: tc-exam/1\nexamId: quiz\nkind: exam\nlanguages: [c]\nproblems: [p1.problem.yaml]\nproctorCode: false\n',
  });
  await openExamSettings(page, '小テスト.exam.yaml');
  await showAuthorExport(page, 'exam');
  await page.mouse.move(640, 5);
  await shoot(page, file);
}

/** 監督コードなしの試験 (#1624) を封印する。固定値を綴りで書くのは、定数の無い版 (base) でもこの spec を読み込めるようにするため */
function sealExamWithoutCode(page: Page) {
  return sealExam(page, {
    examId: 'shots-1624',
    seb: null,
    input: null,
    problems: [{ problemId: 'p1', statement: '# Problem 1\n' }],
    startToken: 'N0C0DE',
  });
}

/** 監督コードなしの試験と分かるまで待つ。分からない版 (base) では false */
function gateWithoutCode(page: Page): Promise<boolean> {
  return page
    .locator('#exam-start-gate[data-proctor-code="none"]')
    .waitFor({ state: 'visible', timeout: 5_000 })
    .then(
      () => true,
      () => false
    );
}

/** 監督コードなしの試験の開始の画面 (#1624) */
async function shootExamGateWithoutCode(page: Page, file: ShotFile): Promise<void> {
  await hideAutomationSigns(page);
  const exam = await sealExamWithoutCode(page);
  await new EditorApp(page).openExam(exam.path);
  await closeSharingGuide(page);
  await gateWithoutCode(page);
  await settleExamGate(page);
  await shoot(page.locator('#exam-start-gate .exam-gate-content'), file);
}

/** 監督コードなしの試験の答案の、試験束縛カード (#1624) */
async function shootVerifyExamWithoutCode(page: Page, file: ShotFile): Promise<void> {
  const exam = await sealExamWithoutCode(page);
  const app = new EditorApp(page);
  await app.openExam(exam.path);
  if (await gateWithoutCode(page)) await app.startExamWithoutCode();
  else await app.unlockExam('N0C0DE');
  await app.typeCode('int a;');
  await app.waitForSynced();
  const zipPath = await app.exportViaLogButton();

  const web = new VerifyWebApp(await page.context().newPage());
  await web.open('fast');
  await web.load([zipPath]);
  await web.loadExamPackage(exam.path);
  await expect(web.page.locator('#exam-starter-row')).toHaveAttribute('data-starter', /./);
  await web.waitSettled();
  await web.openPanelView('evidence');
  await web.growPanel();
  const card = web.page.locator('#card-exam-binding');
  if (!(await card.evaluate((el) => el.classList.contains('expanded')))) {
    await card.locator('.result-card-header').click();
  }
  await shoot(card, file);
}

/** 書き出しのパネルのある版 (base) で、56・67 の代わりにそのパネルを撮る */
async function shootBaseExportPanel(page: Page, file: ShotFile): Promise<void> {
  await page.mouse.move(5, 5);
  await shoot(page.locator('#author-settings-panel'), file);
}

/** 試験の設定で、貼り付けを禁止し、補完だけを切り、区分を入れる */
async function setExamInput(page: Page, variant: string): Promise<void> {
  await examField(page, 'external-text').selectOption('deny');
  await examField(page, 'assist').selectOption('specified');
  await page.locator('[data-assist="completion"]').uncheck();
  await examField(page, 'variant').fill(variant);
}

/** /author の試験の設定で、授業の入力の補助を選んだ状態を撮る (#1315)。base では書き出しのパネルが写る */
async function shootAuthorClassInput(page: Page, file: ShotFile): Promise<void> {
  await page.setViewportSize({ width: 1280, height: 1300 });
  await openAuthorFolder(page, 'shots-material-1315', {
    ...TWO_PROBLEMS,
    '第7回.exam.yaml':
      'format: tc-exam/1\nexamId: week-7\nkind: class\nlanguages: [c]\nproblems:\n  - p2.problem.yaml\n  - p1.problem.yaml\n',
  });
  if (!(await showAuthorExport(page, 'class'))) return shootBaseExportPanel(page, file);
  await openExamSettings(page, '第7回.exam.yaml');
  await examField(page, 'class-policy').selectOption('take-home');
  await examField(page, 'assist').selectOption('specified');
  await page.locator('[data-assist="completion"]').uncheck();
  await page.locator('[data-assist="indent"]').uncheck();
  await page.mouse.move(5, 5);
  await shoot(examForm(page), file);
}

/**
 * /author の試験の設定と配布のビューを撮る (#1445)。base (条件を書き出しのパネルで選ぶ版) では、条件の欄の無いフォームと、
 * そのパネルが写る
 */
async function shootAuthorExport(page: Page, settingsFile: ShotFile, exportFile: ShotFile): Promise<void> {
  await page.setViewportSize({ width: 1280, height: 1220 });
  await openAuthorFolder(page, 'shots-material-1445', {
    ...TWO_PROBLEMS,
    'p2.problem.yaml': 'format: tc-problem/1\nid: p2\ntitle: 合計\nstatement: p2.md\nstarter: p2.c\n',
    'p3.problem.yaml': 'format: tc-problem/1\nid: p3\ntitle: 探索\nstatement: p3.md\n',
    'p3.md': '# 探索\n',
    '期末試験.exam.yaml':
      'format: tc-exam/1\nexamId: final\nkind: exam\nlanguages: [c, python]\nproblems:\n  - p1.problem.yaml\n  - p2.problem.yaml\n',
    '第7回.exam.yaml':
      'format: tc-exam/1\nexamId: week-7\nkind: class\nlanguages: [c]\nproblems:\n  - p1.problem.yaml\n',
  });
  await openExamSettings(page, '期末試験.exam.yaml');
  if (await page.locator('[data-action="view-export"]').isVisible()) await setExamInput(page, 'B');
  await page.mouse.move(640, 5);
  await shoot(page, settingsFile);

  // 前の画面で選んだ条件が未保存のまま残り、p2 の初期コードのファイルは無い
  if (await showAuthorExport(page, 'exam')) await expect(exportReasons(page)).toHaveCount(2);
  await page.mouse.move(640, 5);
  await shoot(page, exportFile);
}

const CLASS_ASSIST_OFF = {
  ...sampleClassPackage(),
  schema: 'tcclass/3',
  policy: CLASS_POLICIES.takeHome,
  assist: { completion: false, brackets: true, indent: false },
};

/** 補完と自動インデントを切った課題を開いて打った状態を撮る (#1315)。base では「新しい版」と断るので写らない */
async function shootClassAssistOff(page: Page, file: ShotFile): Promise<void> {
  const app = new EditorApp(page);
  await app.openModeFresh('assignment', { waitReady: false });
  await waitDialogOpen(app, 'welcome');
  await loadClassPackage(app, classPackageFile(CLASS_ASSIST_OFF));
  await app.typeCode('int max(int a, int b) {\nreturn a > b ? a : b;');
  await app.waitForSynced();
  await shoot(page, file);
}

/** SEB を指定した課題を、その外で開いた状態を撮る (#1051)。base では「新しい版」と断るので写らない */
async function shootClassSebOutside(page: Page, file: ShotFile): Promise<void> {
  const app = new EditorApp(page);
  await app.openModeFresh('assignment', { waitReady: false });
  await waitDialogOpen(app, 'welcome');
  const seb = { configKeys: ['a'.repeat(64)] };
  await loadClassPackage(
    app,
    classPackageFile({ ...sampleClassPackage(), schema: 'tcclass/4', policy: CLASS_POLICIES.takeHome, seb })
  );
  await app.typeCode('int max(int a, int b) {\nreturn a > b ? a : b;');
  await app.waitForSynced();
  await shoot(page, file);
}

/** 補助が使えた答案を、補助を切る指定の配布物と照合したカードを撮る (#1315) */
async function shootVerifyClassAssist(page: Page, file: ShotFile): Promise<void> {
  const app = new EditorApp(page);
  await app.openModeFresh('assignment', { waitReady: false });
  await waitDialogOpen(app, 'welcome');
  await loadClassPackage(app, classPackageFile({ ...sampleClassPackage(), policy: CLASS_POLICIES.takeHome }));
  await app.typeCode(CODE);
  await app.waitForSynced();
  const zipPath = await app.exportViaLogButton();
  const packagePath = test.info().outputPath('week-7.tcclass');
  writeFileSync(packagePath, JSON.stringify(CLASS_ASSIST_OFF));

  const web = new VerifyWebApp(page);
  await web.open('fast');
  await web.load([zipPath]);
  await web.loadClassPackage(packagePath);
  const card = page.locator('#card-class-materials');
  await expect(card).toHaveAttribute('data-state', 'compared');
  await web.growPanel();
  await shoot(card, file);
}

/** Config Key と合わない SEB の記録がある答案を、SEB を指定した配布物と照合したカード (#1639)。行の無い版 (base) でもそのまま撮る */
async function shootVerifyClassSeb(page: Page, file: ShotFile): Promise<void> {
  const { packagePath, proofs } = await writeClassSebSubmissions(page, test.info().outputPath('class-seb'));
  const web = new VerifyWebApp(page);
  await web.open('fast');
  await web.load([proofs['other-config-key']]);
  await web.readVerdict(basename(proofs['other-config-key']));
  await web.loadClassPackage(packagePath);
  const card = page.locator('#card-class-materials');
  await expect(card).toHaveAttribute('data-state', 'compared');
  await web.growPanel();
  await shoot(card, file);
}

/** 条件が外れたまま続けた答案を、試験の入力条件と照合したカード (#1324) */
async function shootVerifyExamInput(page: Page, file: ShotFile): Promise<void> {
  const examId = 'shots-1324';
  const exam = await sealExam(page, {
    examId,
    seb: null,
    input: { externalText: 'deny', assist: { completion: false, brackets: true, indent: false } },
    problems: [{ problemId: 'p1', statement: '# Problem 1\n' }],
  });
  const app = new EditorApp(page);
  await app.openExam(exam.path);
  await app.unlockExam(START_TOKEN);
  await app.typeCode('int a;');
  await app.waitForSynced();
  await loseSavedExamPackage(page, examId);
  await page.reload();
  await app.answerScreenShareChoice('share');
  await app.waitReady();
  await app.pasteExternalText('int outside;');
  await app.waitForSynced();
  const zipPath = await app.exportViaLogButton();

  const web = new VerifyWebApp(page);
  await web.open('fast');
  await web.load([zipPath]);
  await web.loadExamPackage(exam.path);
  await expect.poll(async () => (await web.inputConditions())?.state).toBe('compared');
  await web.waitSettled();
  await web.openPanelView('evidence');
  await web.growPanel();
  const card = page.locator('#card-exam-binding');
  if (!(await card.evaluate((el) => el.classList.contains('expanded')))) {
    await card.locator('.result-card-header').click();
  }
  // 条件が外れたイベントの番号は、起動時の画面の変化の件数で変わる
  await pinText(card, /#\d+/g, '#50');
  await shoot(card, file);
}

/** SEB を指定した試験を、SEB の外の、自動操作の兆候もあるブラウザで開いた開始画面 (#1325) */
async function shootExamGateEnvironment(page: Page, file: ShotFile): Promise<void> {
  const exam = await sealExam(page, {
    examId: 'shots-1325',
    seb: { configKeys: ['a'.repeat(64)] },
    input: null,
    problems: [{ problemId: 'p1', statement: '# Problem 1\n' }],
  });
  const app = new EditorApp(page);
  await app.openExam(exam.path);
  await closeSharingGuide(page);
  // 確認の欄の無い版 (base) でも、開始画面を撮る
  await page
    .locator('#exam-gate-environment[data-state="found"]')
    .waitFor({ timeout: 10_000 })
    .catch(() => console.warn('[shots] 入力環境の確認の欄が出なかったので、開始画面をそのまま撮る'));
  await settleExamGate(page);
  const gate = page.locator('#exam-start-gate .exam-gate-content');
  await shoot(gate, file);
}

/** 画面共有を始めた直後の案内 (下のダイアログを閉じる手順) が出ていれば閉じる。撮りたい所に重なる */
async function closeSharingGuide(page: Page): Promise<void> {
  const guide = page.locator('.screen-share-guide');
  if (await guide.isVisible()) await guide.click();
  await guide.waitFor({ state: 'hidden' });
}

/** 外からの貼り付けを禁止した試験の、開始の画面・拒んだ案内・再開して条件を確かめられないときを撮る (#1322) */
async function shootExamPasteDenied(page: Page, files: { gate: ShotFile; refused: ShotFile; unknown: ShotFile }) {
  await hideAutomationSigns(page);
  const exam = await sealExam(page, {
    examId: 'shots-1322',
    seb: null,
    input: { externalText: 'deny', assist: null },
    problems: [{ problemId: 'p1', statement: '# Problem 1\n\nPrint the largest of three integers.\n' }],
  });
  const app = new EditorApp(page);
  await app.openExam(exam.path);
  await closeSharingGuide(page);
  await settleExamGate(page);
  await shoot(page.locator('#exam-start-gate .exam-gate-content'), files.gate);
  await app.unlockExam(START_TOKEN);
  // 案内は 1 行目に重なるので、コードを下げておく
  await app.typeCode('\n\n\nint a;');
  await app.pasteExternalText('/* pasted */');
  await page.locator('#block-notification:not(.hidden)').waitFor();
  await app.waitForSynced();
  // 待つ間に消えることがあるので、出し直す
  await page.locator('#block-notification').evaluate((el) => el.classList.remove('hidden'));
  await shoot(page, files.refused);

  await app.waitForSynced();
  await page.evaluate(() => {
    for (const key of Object.keys(localStorage)) if (key.includes('exam-packages')) localStorage.setItem(key, '{');
  });
  await page.reload();
  await app.answerScreenShareChoice('share');
  await app.waitReady();
  await closeSharingGuide(page);
  await app.waitForSynced();
  await shoot(page, files.unknown);
}

/** SEB の外で開いた試験で、外からの貼り付けが 3 回拒まれた画面 (#1326) */
async function shootExamConsultation(page: Page, file: ShotFile): Promise<void> {
  await hideAutomationSigns(page);
  const exam = await sealExam(page, {
    examId: 'shots-1326',
    seb: { configKeys: ['a'.repeat(64)] },
    input: { externalText: 'deny', assist: null },
    problems: [{ problemId: 'p1', statement: '# Problem 1\n\nPrint the largest of three integers.\n' }],
  });
  const app = new EditorApp(page);
  await app.openExam(exam.path);
  await closeSharingGuide(page);
  await app.unlockExam(START_TOKEN);
  await app.typeCode('\n\n\nint a;');
  for (let i = 0; i < 3; i++) await app.pasteExternalText('/* pasted */');
  // 帯の無い版 (base) でも、同じ操作の後の画面を撮る
  try {
    const notice = page.locator('[data-banner="external-text-refused"]');
    // 帯が 1 行になった版 (#1559) では、操作は一覧の中にある
    const list = page.locator('#notice-list-toggle');
    if ((await list.count()) > 0) await list.click();
    await notice.locator('[data-action="details"]').click({ timeout: 10_000 });
    // 時刻は撮るたびに変わるので、決まった値にする
    await notice.locator('pre').evaluate((pre) => {
      pre.textContent = pre.textContent!.replace(/: \d.*$/gm, ': 2026/12/26 10:00:00');
    });
  } catch {
    console.warn('[shots] 試験中の案内の帯が出なかったので、画面をそのまま撮る');
  }
  // 短い通知は、撮る時点で出ているかが決まらないので消しておく
  await page.locator('#block-notification').evaluate((el) => el.classList.add('hidden'));
  await app.waitForSynced();
  await shoot(page, file);
}

/** 補完と括弧の自動閉じを切った試験 (#1323): 監督コードを入れる画面と、試験中の画面 */
async function shootExamAssistOff(page: Page, files: { gate: ShotFile; editing: ShotFile }): Promise<void> {
  await hideAutomationSigns(page);
  const exam = await sealExam(page, {
    examId: 'shots-1323',
    seb: null,
    input: { externalText: null, assist: { completion: false, brackets: false, indent: true } },
    problems: [{ problemId: 'p1', statement: '# Problem 1\n\nPrint the largest of three integers.\n' }],
  });
  const app = new EditorApp(page);
  await app.openExam(exam.path);
  await closeSharingGuide(page);
  await settleExamGate(page);
  await shoot(page.locator('#exam-start-gate .exam-gate-content'), files.gate);
  await app.unlockExam(START_TOKEN);
  await app.typeCode('int max(int a, int b) {\nreturn a > b ? a : b;');
  await closeSharingGuide(page);
  await app.waitForSynced();
  await shoot(page, files.editing);
}

/** SEB を指定した試験を、SEB の中 (UA と JS API を足した Chromium) で開いた画面 (#1625) */
async function shootExamInSeb(page: Page, file: ShotFile): Promise<void> {
  const examId = 'shots-1625';
  await hideAutomationSigns(page);
  await installSebWithConfigKey(page, 'a'.repeat(64));
  const exam = await sealExam(page, {
    examId,
    seb: { configKeys: ['a'.repeat(64)] },
    input: null,
    problems: [{ problemId: 'p1', statement: '# Problem 1\n\nPrint the largest of three integers.\n' }],
  });
  const app = await chooseSebExamFile(page, '/seb/exam', { examId, path: exam.path });
  await app.waitExamGateStep('unlock');
  await app.unlockExam(START_TOKEN);
  await app.typeCode('int max(int a, int b) {\nreturn a > b ? a : b;');
  await app.waitForSynced();
  await shoot(page, file);
}

/**
 * /author の「別のフォルダへコピー」で、コピー先に同じ名前のファイルがあったときの結果のダイアログを撮る (#800)。
 * コピー先は OPFS の別のフォルダで、dev フックでピッカーの結果を差し替える
 */
async function shootAuthorCopyConflict(page: Page, file: ShotFile): Promise<void> {
  await openAuthorFolder(page, 'shots-material-800', {
    ...TWO_PROBLEMS,
    'p1.problem.yaml':
      'format: tc-problem/1\nid: p1\ntitle: 最大値\nstatement: p1.md\nstarter: p1.c\nsolutions: [p1-解答.c]\n',
    'p1.c': 'int main(void) {\n  return 0;\n}\n',
  });
  await createOpfsFolder(page, 'shots-shared-800', { 'p1.md': '# 最大値 (前年度)\n', 'p1.c': '/* 前年度 */\n' });
  await setNextPickedFolder(page, 'shots-shared-800');
  await clickProblemAction(page, 'p1.problem.yaml', 'copy-problem');
  const result = page.locator('.modal-overlay[data-dialog="copy-result"]:not(.hidden)');
  await expect(result).toHaveAttribute('data-copy-status', 'conflict');
  await page.mouse.move(640, 790);
  await shoot(page, file);
}

/** /author のケースファイルをフォームで撮る (#798)。公開・非公開・完全一致・CRLF の値を混ぜ、2 件目を選んだ状態 */
async function shootAuthorCases(page: Page, file: ShotFile): Promise<void> {
  await openAuthorFolder(page, 'shots-material-798', {
    ...TWO_PROBLEMS,
    'p1.problem.yaml':
      'format: tc-problem/1\nid: p1\ntitle: 最大値\nstatement: p1.md\nsolutions: [p1-解答.c]\ncases: p1.cases.yaml\n',
    'p1.cases.yaml': [
      'format: tc-cases/1',
      'cases:',
      '  - name: 例1',
      '    stdin: "3\\n1 8 4\\n"',
      '    stdout: "8\\n"',
      '    public: true',
      '  - name: 負の数',
      '    stdin: "4\\n  -3 -8\\n\\n-1 -5\\n\\n"',
      '    stdout: "-1\\n"',
      '    match: exact',
      '  - name: Windows の改行',
      '    stdin: "1\\r\\n5\\r\\n"',
      '    stdout: "5\\r\\n"',
      '',
    ].join('\n'),
  });
  await page.locator('#author-explorer [data-explorer-path="p1.cases.yaml"]').click();
  const form = editorGroup(page).locator('[data-cases-form]');
  await expect(form).toHaveAttribute('data-state', 'ok');
  await form.locator('[data-case-index="1"] [data-action="select-case"]').click();
  await expect(form.locator('[data-case-index="1"]')).toHaveAttribute('data-selected', 'true');
  // ボタンの title (ツールチップ) とフォーカスの枠を写さない
  await page.locator('body').click({ position: { x: 5, y: 5 } });
  await page.mouse.move(640, 790);
  await shoot(page, file);
}

/** 提出物の一覧 (#1443) を、読み込み直後と、絞り込んで行を選んだ状態で撮る */
async function shootSubmissions(page: Page, all: ShotFile, filtered: ShotFile): Promise<void> {
  const web = new VerifyWebApp(page);
  await web.open('fast');
  await web.addFiles(await writeSubmissionZips(test.info().outputPath('submissions'), MIXED_SUBMISSIONS));
  await expect.poll(() => web.submissionCounts()).toMatchObject({ total: 10, checking: 0 });
  await shoot(page, all);

  await page.locator('#submission-attention').click();
  await page.locator('#submission-filter').focus();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  await shoot(page, filtered);
}

/** 検証 1 件の画面を、下のパネルの 4 つのタブごとに撮る (#1442) */
async function shootPanelViews(page: Page, files: Record<PanelViewName, ShotFile>): Promise<void> {
  const web = new VerifyWebApp(page);
  await web.open('fast');
  await web.load([await writeScreenshotSubmission('submission', 640, { height: 360 })]);
  await web.readVerdict('submission_proof.json');
  await web.eachPanelView(async (view) => {
    await page.mouse.move(0, 0);
    await shoot(page, files[view]);
  });
}

/** editor と検証 Web のバージョン情報 (About) を撮る (#1336)。どちらも設定メニューから開く */
async function shootAbouts(page: Page, editorFile: ShotFile, verifyFile: ShotFile): Promise<void> {
  const shootAbout = async (file: ShotFile): Promise<void> => {
    await page.locator('#settings-btn').click();
    await page.locator('#about-btn').click();
    const about = page.locator('.modal-about');
    await about.waitFor({ state: 'visible' });
    // 版とコミットはコミットごとに、日時は起動ごとに変わる
    await pinText(about, /\b[0-9a-f]{7}\b/g, '0000000');
    await pinText(about, /^.*\d:\d\d.*$/, '2026/12/28 10:00');
    await shoot(about, file);
  };
  await new EditorApp(page).openCasualFresh();
  await shootAbout(editorFile);
  await new VerifyWebApp(page).open('fast');
  await shootAbout(verifyFile);
}

test.describe('見た目・動きの証跡 @shots', () => {
  test.use({
    locale: 'ja-JP',
    timezoneId: 'Asia/Tokyo',
    colorScheme: 'light',
    viewport: { width: 1280, height: 800 },
  });

  test.beforeAll(() => {
    // 前回の残骸 (今は撮らない画面の画像) が CI 側で拾われないよう作り直す。失敗した撮影の再試行は新しい worker で
    // 走り、ここをもう一度通るので、それまでに撮った画像を消さないように最初の worker だけで行う。
    if (test.info().workerIndex !== 0) return;
    rmSync(OUT, { recursive: true, force: true });
    mkdirSync(OUT, { recursive: true });
    // 撮る前に書く。撮れなかった画面があっても対応表は残す。
    writeFileSync(join(OUT, 'manifest.json'), `${JSON.stringify(SHOTS, null, 2)}\n`);
  });

  test.beforeEach(({ context }) => hideVolatileValues(context));

  test('エディタの打鍵から検証 Web の結果までを撮る @shots', async ({ page }) => {
    const app = new EditorApp(page);
    await app.openCasualFresh();
    await app.focusEditor();

    // 01: 打鍵の様子をコマ撮りしてアニメーション WebP に束ねる。
    mkdirSync(FRAMES, { recursive: true });
    const clip = await typingClip(page);
    const frames: string[] = [];
    const snap = async () => {
      const path = join(FRAMES, `frame.${String(frames.length + 1).padStart(4, '0')}.png`);
      await page.screenshot({ path, clip, animations: 'disabled', caret: 'initial' });
      frames.push(path);
    };
    await snap();
    for (let i = 0; i < CODE.length; i += CHARS_PER_FRAME) {
      await page.keyboard.type(CODE.slice(i, i + CHARS_PER_FRAME), { delay: 12 });
      await snap();
    }
    // 打ち終えた画面で少し止める (ループの切れ目で最後の状態が読めるように)。
    const last = frames.at(-1);
    if (last) for (let i = 0; i < 10; i++) frames.push(last);
    bundleWebp(frames, out('01-editor-typing.webp'));
    rmSync(FRAMES, { recursive: true, force: true });

    // 02: 打ち終えたエディタ全体。記録が落ち着いてから撮る。撮るたびに変わる時計とハッシュは隠す
    // (before/after で同じ所が違って見えないように)。
    await app.waitForSynced();
    await shoot(page, '02-editor.png');

    // 26 (#779): 設定メニュー。救出 (#rescue-download-btn) はダウンロードのメニューからここへ移った
    await page.locator('#settings-btn').click();
    await page.locator('#settings-dropdown').waitFor({ state: 'visible' });
    await shoot(page, '26-settings-menu.png');
    await page.locator('#settings-btn').click();

    // 03: export した ZIP を検証 Web (fast) に入れ、proof の結果画面を撮る。打鍵の間隔から描くグラフと数は、撮るたびに変わる。
    const zipPath = await app.exportAllTabs();
    const [proof] = (await listProofEntries(zipPath)).map((n) => basename(n));
    const web = new VerifyWebApp(page);
    await web.open('fast');
    await web.load([zipPath]);
    if (proof) {
      // readVerdict は data-* 属性が現れるまで待つ (判定が描画し終わった合図)。値は見ない。
      await web.readVerdict(proof);
      await shoot(page, '03-verify-result.png');
    } else {
      console.warn('[shots] ZIP に proof が無いので 03 を飛ばす');
    }

    // 04: 正常と改ざんの 2 proof を同時に読み、検証完了後のステータスバーの集約 (#282) を撮る。
    // その場で書き出した証明は一覧のグラフと時間が撮るたびに変わるので、凍結 proof から作った ZIP を使う (#1520)
    await web.open('fast');
    await web.load(
      await writeSubmissionZips(join(OUT, 'frozen-summary'), {
        clean: { clean: 'exam' },
        tampered: { tampered: 'broken' },
      })
    );
    // 集約は検証完了の次のタスクで描かれる。data-proof-* が付くのを待つ (値は見ない)。
    await expect.poll(() => web.proofSummary()).not.toBeNull();
    await shoot(page, '04-verify-summary.png');
  });

  // 09〜10 (#413): PoSW の処理待ちを残して閉じた状態 (tabs の content にだけ打鍵が残る) から再開したときの通知。
  // 処理待ちの状態は、閉じた後にエディタを起動しない別ページ (`NEUTRAL_PATH`) から tabs の content の末尾を書き足して作る (close-tab-recovery.spec.ts と同じ)。
  test('復元時に証明と食い違った元のコードの通知と差分を撮る @shots', async ({ page, context }) => {
    const app = new EditorApp(page);
    await app.openCasualFresh();
    await app.typeCode(CODE);
    await app.waitForSynced();
    await page.close();

    const neutral = await context.newPage();
    await neutral.goto(NEUTRAL_PATH);
    await appendToStoredTabContent(neutral, '// typed but not in the proof yet');
    await neutral.close();

    const resumed = await context.newPage();
    await resumed.goto('/casual');
    const resume = resumed.locator('#session-resume-btn');
    await resume.waitFor({ state: 'visible', timeout: 15_000 });
    await resume.click();
    await new EditorApp(resumed).waitReady();

    // 09: 通知 (差分を開く前)。
    const dialog = resumed.locator('[data-dialog="unproven-content"]');
    await dialog.locator('.unproven-item').waitFor({ state: 'visible', timeout: 30_000 });
    await new EditorApp(resumed).waitForSynced();
    await shoot(resumed, '09-unproven-content.png');

    // 10: 差分を開いた状態。Monaco の diff editor が行を描くまで待つ。
    await dialog.locator('[data-action="show-diff"]').click();
    await expect(dialog.locator('.unproven-diff')).toHaveAttribute('data-diff-tab-id', /.+/);
    await dialog.locator('.unproven-diff .editor.modified .view-line').first().waitFor({ state: 'visible' });
    await shoot(resumed, '10-unproven-content-diff.png');
  });

  // 64 (#1403): 保存に残った typing-proof@1 のタブを開いたときの通知。base (続きを記録する版) では、通知の無い画面が写る
  test('読むのをやめた仕様のタブを開いたときの通知を撮る @shots', async ({ page, context }) => {
    const app = new EditorApp(page);
    await app.openCasualFresh();
    await app.typeCode(CODE);
    await app.waitForSynced();
    await page.close();

    const neutral = await context.newPage();
    await neutral.goto(NEUTRAL_PATH);
    await markStoredTabsAsRetired(neutral);
    await neutral.close();

    const resumed = await context.newPage();
    await resumed.goto('/casual');
    await resumed.locator('#session-resume-btn').click({ timeout: 15_000 });
    await new EditorApp(resumed).waitReady();
    await resumed
      .locator('[data-dialog="unproven-content"] .unproven-item')
      .waitFor({ state: 'visible', timeout: 10_000 })
      .catch(() => console.warn('[shots] 読むのをやめた仕様の通知が出なかったので、画面をそのまま撮る'));
    // 再開のダイアログが後ろで閉じるのを待つ
    await resumed.locator('#session-recovery-overlay').waitFor({ state: 'hidden' });
    await new EditorApp(resumed).waitForSynced();
    await shoot(resumed, '64-retired-tab.png');
  });

  // 65 (#1403): 試験の入口で、読むのをやめた exam-package@1 を選ぶ。base (開く版) では、作業スペースの解錠の段が写る
  test('試験の入口が読むのをやめた形式を断った状態を撮る @shots', async ({ page }) => {
    await new EditorApp(page).openExamEntry();
    await page.locator('#exam-gate-file').setInputFiles(RETIRED_EXAM_PACKAGE_PATH);
    await page
      .locator('#exam-gate-error[data-reason="unsupported-format"]')
      .waitFor({ state: 'visible', timeout: 10_000 })
      .catch(() => console.warn('[shots] unsupported-format の拒否が出なかったので、画面をそのまま撮る'));
    await shoot(page, '65-exam-gate-retired-format.png');
  });

  // 66 (#1403): 読むのをやめた typing-proof@1 の proof の結果画面。base (検証できる版) では、検証に通った結果が写る
  test('検証 Web の対応していない版の結果を撮る @shots', async ({ page }) => {
    const web = new VerifyWebApp(page);
    await web.open('fast');
    await web.load([writeRetiredProof(join(OUT, 'frozen-retired'), 'retired_proof.json')]);
    await web.readVerdict('retired_proof.json');
    await shoot(page, '66-verify-retired-spec.png');
  });

  // 14 (#626): 起動時の空き容量の試験で書けなかったときの警告。試験用 DB への書き込みだけを容量切れにする
  test('起動時の空き容量不足の警告を撮る @shots', async ({ page }) => {
    await failStorageProbe(page);
    const app = new EditorApp(page);
    await page.goto('/casual');
    await expect.poll(() => app.openDialogs()).toEqual(['storage-low']);
    await shoot(page, '14-storage-low.png');
  });

  // 15 (#644): `/` は練習のエディタを直接開く。規約に未同意なので上端に利用規約の通知が出る
  test('/ を開いたところを撮る @shots', async ({ page }) => {
    const app = new EditorApp(page);
    await page.goto('/');
    await app.waitReady();
    await expect.poll(() => app.appState()).toBe('ready');
    await page.locator('[data-banner="terms"]').waitFor({ state: 'visible' });
    await shoot(page, '15-landing.png');
  });

  // 39 / 40 (#712): ターミナルの見出しの「引数」ボタンと、引数のダイアログ
  test('プログラムの引数のボタンとダイアログを撮る @shots', async ({ page }) => {
    const app = new EditorApp(page);
    await app.openCasualFresh();
    await saveRunArgs(page, ['hello world', '日本語', '']);
    await shoot(page, '39-terminal-run-args-button.png');
    await openRunArgsDialog(page);
    await shoot(page, '40-run-args-dialog.png');
  });

  // 46 / 47 (#713): ターミナルの見出しの「ソース」ボタンと、一緒にコンパイルするファイルのダイアログ
  test('一緒にコンパイルするファイルのボタンとダイアログを撮る @shots', async ({ page }) => {
    const app = new EditorApp(page);
    await app.openCasualFresh();
    await showTerminal(page);
    const main = await activeTabId(app);
    await nameActiveTab(
      app,
      main,
      'main.c',
      '#include <stdio.h>\n#include "add.h"\nint main(void) {\n    printf("%d\\n", add(2, 3));\n}\n'
    );
    const addC = await addNamedTab(app, 'add.c', '#include "add.h"\nint add(int a, int b) { return a + b; }\n');
    const addH = await addNamedTab(app, 'add.h', 'int add(int a, int b);\n');
    await addNamedTab(app, 'other.c', 'int main(void) { return 0; }\n');
    await app.switchToTab(main);
    await saveProgramSources(page, [addC, addH]);
    await shoot(page, '46-terminal-program-sources-button.png');
    await openProgramSourcesDialog(page);
    await shoot(page, '47-program-sources-dialog.png');
  });

  // 44 (#705 / #1395): エクスプローラーの入力ファイルと生成物。生成物は C を実行しないとできないので、ここだけ clang を外部から取る
  test('エクスプローラーの入力ファイルと生成物を撮る @shots', async ({ page }) => {
    const app = new EditorApp(page);
    await app.openCasualFresh();
    await showTerminal(page);
    await setRunFiles(page, [textFile('input.txt', '10\n20\n30\n'), textFile('日本語.csv', '名前,点\n')]);
    await replaceLines(app, [
      '#include <stdio.h>',
      'int main(void) {',
      '    FILE *log = fopen("log.txt", "w"), *out = fopen("output/result.txt", "w");',
      '    fprintf(log, "done\\n");',
      '    fprintf(out, "sum=%d\\n", 60);',
      '    return fclose(log) || fclose(out);',
      '}',
    ]);
    await runAndWait(page);
    await openRunFiles(page);
    // ボタンのツールチップを写さない
    await page.mouse.move(640, 500);
    await shoot(page, '44-run-files-dialog.png');
  });

  // 94 (#1527): C / C++ のコンパイラの取得中の表示。外部の配信の代わりに、40% で止めた本文を返す
  test('C のコンパイラの取得中の表示を撮る @shots', async ({ page }) => {
    const delivery = await ClangDelivery.start(page);
    try {
      const app = new EditorApp(page);
      await app.openCasualFresh();
      await startRun(page);
      await delivery.waitForStream(1);
      await delivery.sendUntil(Math.ceil(CLANG_BUNDLE_SIZE * 0.4));
      await expect(page.locator('#clang-loading-overlay')).toHaveAttribute('data-clang-percent', '40');
      await shoot(page, '94-c-compiler-download.png');
    } finally {
      await delivery.close();
    }
  });

  // 55 (#1394)・84 (#1513): エクスプローラー。言語の違うソースを 2 つ開いておく
  test('エクスプローラーを撮る @shots', async ({ page }) => {
    const app = new EditorApp(page);
    await app.openCasualFresh();
    await app.addTab();
    await app.setLanguage('python');
    await openExplorer(page);
    await expect(explorerSources(page)).resolves.toHaveLength(2);
    // ボタンのツールチップと、タブを作った知らせを写さない
    await page.mouse.move(640, 500);
    await expect(page.locator('#block-notification')).toBeHidden();
    await app.waitForSynced();
    await shoot(page, '55-editor-explorer.png');

    // 84 (#1513): 見出しの「…」のメニュー
    await page.locator('#explorer-more-btn').click();
    await expect(page.locator('#closed-tabs-btn')).toBeVisible();
    await page.mouse.move(640, 500);
    await shoot(page, '84-editor-explorer-menu.png');

    // 103 (#1608): 右の境目を引いている途中。境目に色が付く
    await page.keyboard.press('Escape');
    const { x, y } = await centerOf(page.locator('#explorer-sash'));
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 160, y, { steps: 5 });
    await shoot(page, '103-editor-explorer-resize.png');
    await page.mouse.up();
  });

  // 106 (#1613): ターミナルとログを開いた状態。ログの行は時刻が毎回違うので隠す
  test('パネルを開いたエディタを撮る @shots', async ({ page }) => {
    const app = new EditorApp(page);
    await app.openCasualFresh();
    await app.waitForSynced();
    await page.locator('#toggle-terminal-btn').click();
    await page.locator('#toggle-log-btn').click();
    await expect(page.locator('#log-viewer')).toHaveAttribute('data-open', 'true');
    await page.addStyleTag({ content: '#log-entries { visibility: hidden !important; }' });
    await page.mouse.move(400, 300);
    await shoot(page, '106-editor-panels-open.png');
  });

  // 116 (#1636): 上端のバーと、ファイル名で開く一覧。base には無いので、その回は撮らない
  test('エディタのファイル名で開く一覧を撮る @shots', async ({ page }) => {
    const app = new EditorApp(page);
    await app.openCasualFresh();
    if ((await page.locator('#quick-open').count()) === 0) return;
    for (const name of ['sort', 'search']) {
      await app.addTab();
      const id = (await app.snapshot()).activeTabId!;
      await app.renameTab(id, name);
      if (name === 'sort') await app.closeTab(id);
    }
    await page.locator('#toggle-sidebar-btn').click();
    await app.waitForSynced();
    await page.locator('#quick-open-btn').click();
    await page.keyboard.type('s');
    await page.locator('#block-notification').waitFor({ state: 'hidden' });
    await shoot(page, '116-editor-quick-open.png');
  });

  // 117 (#1636)
  test('検証 Web のファイル名で開く一覧を撮る @shots', async ({ page }) => {
    const web = new VerifyWebApp(page);
    await web.open('fast');
    if ((await page.locator('#quick-open').count()) === 0) return;
    await web.addFiles(
      await writeSubmissionZips(test.info().outputPath('submissions'), {
        K24001: { max: 'practice' },
        K24002: { max: 'practice' },
      })
    );
    await web.waitSettled();
    await page.locator('#quick-open-btn').click();
    await page.keyboard.type('max');
    await shoot(page, '117-verify-quick-open.png');
  });

  // 107 (#1621): 入力ファイルのあるエクスプローラーと設定メニュー
  test('使い方のページへの入口を撮る @shots', async ({ page }) => {
    const app = new EditorApp(page);
    await app.openCasualFresh();
    await setRunFiles(page, [textFile('input.txt', '10\n20\n30\n')]);
    await openRunFiles(page);
    await page.locator('#settings-btn').click();
    await page.locator('#settings-dropdown').waitFor({ state: 'visible' });
    await shoot(page, '107-explorer-help-link.png');
  });

  // 108 (#1621): 使い方のページ。base には無いので、その回は撮らない
  for (const { locale, file } of [
    { locale: 'ja-JP', file: '108-help-page.png' },
    { locale: 'en-US', file: '108-help-page-en.png' },
  ] as const) {
    test.describe(() => {
      test.use({ locale });
      test(`使い方のページを撮る (${locale}) @shots`, async ({ page }) => {
        await page.goto('/help/');
        if ((await page.locator('#help-main h1').count()) === 0) return;
        await shoot(page, file);
      });
    });
  }

  // 109 (#1619): コマンドを打ったターミナル。1 回目の gcc は実行系の取得の行を出すので、消してから打ち直す
  test('ターミナルのコマンド行を撮る @shots', async ({ page }) => {
    const app = new EditorApp(page);
    await app.openCasualFresh();
    await nameActiveTab(
      app,
      await activeTabId(app),
      'main.c',
      '#include <stdio.h>\n\nint main(void) {\n    int a, b;\n    printf("a b? ");\n    scanf("%d %d", &a, &b);\n    printf("%d\\n", a + b);\n    return 0;\n}\n'
    );
    await showTerminal(page);
    await runTerminalCommand(page, 'gcc main.c -o main', FIRST_RUN_TIMEOUT_MS);
    await runTerminalCommand(page, 'gcc main.c -o main', FIRST_RUN_TIMEOUT_MS);
    await typeTerminalLine(page, 'ls');
    await expect.poll(async () => (await terminalRows(page)).slice(-2)).toEqual(['main    main.c', '$']);
    await typeTerminalLine(page, './main');
    await expect.poll(async () => (await terminalRows(page)).at(-1)).toBe('a b?');
    await typeTerminalLine(page, '2 3');
    await expect.poll(async () => (await terminalRows(page)).slice(-2)).toEqual(['5', '$']);
    await shoot(page, '109-editor-terminal-commands.png');
  });

  // 110 (#1625): SEB の中で開いた、SEB を指定した試験
  test.describe(() => {
    test.use({ userAgent: `${devices['Desktop Chrome'].userAgent}${SEB_TOKENS}` });
    test('SEB の中で開いた試験を撮る @shots', async ({ page }) => {
      await shootExamInSeb(page, '110-exam-in-seb.png');
    });
  });

  // 115 (#1628): 実行ボタンを押したターミナル。1 回目は実行系の取得の行が出るので、警告の無い 2 回目の後を撮る
  test('実行ボタンの打つコマンドを撮る @shots', async ({ page }) => {
    const app = new EditorApp(page);
    await app.openCasualFresh();
    await nameActiveTab(
      app,
      await activeTabId(app),
      'main.c',
      '#include <stdio.h>\n\nint main(void) {\n    int count;\n    printf("hello\\n");\n    return 0;\n}\n'
    );
    await runAndWait(page);
    await replaceCode(app, '#include <stdio.h>\n\nint main(void) {\n    printf("hello\\n");\n    return 0;\n}\n');
    await runAndWait(page);
    // ボタンのツールチップを写さない
    await page.mouse.move(640, 300);
    await shoot(page, '115-editor-run-button-commands.png');
  });

  // 58〜61 (#1311): タブを閉じたファイルの見え方。言語の違うファイルを 2 つ作り、1 つ目から順に閉じる
  test('タブを閉じたファイルの画面を撮る @shots', async ({ page }) => {
    const app = new EditorApp(page);
    await app.openCasualFresh();
    await app.addTab();
    await app.setLanguage('python');
    const [first, second] = await app.tabs();
    await openExplorer(page);
    await app.closeTab(first!.id);
    const shootWorkspace = async (file: ShotFile) => {
      await page.mouse.move(640, 500);
      await expect(page.locator('#block-notification')).toBeHidden();
      await app.waitForSynced();
      await shoot(page, file);
    };
    await shootWorkspace('58-explorer-closed-file.png');

    await requestDeleteFile(app, first!.id);
    await shootWorkspace('59-delete-file-dialog.png');
    await page.keyboard.press('Escape');
    await waitDialogClosed(app, 'delete-file');

    await page.locator('#download-btn').click();
    await waitDialogOpen(app, 'self-review');
    await shootWorkspace('60-self-review-files.png');
    await page.locator('[data-dialog="self-review"] [data-action="cancel"]').first().click();
    await waitDialogClosed(app, 'self-review');

    await app.closeTab(second!.id);
    await expect(page.locator('#no-open-file')).toBeVisible();
    await shootWorkspace('61-no-open-file.png');
  });

  // 17 (#644): 未知のパスはエディタを起動せず、`/` へのリンクだけを出す
  test('未知のパスの not-found 画面を撮る @shots', async ({ page }) => {
    const app = new EditorApp(page);
    await page.goto('/exsm');
    await expect.poll(() => app.appState()).toBe('not-found');
    await shoot(page, '17-not-found.png');
  });

  // 16 (#240): 利用規約の Bot 検出の説明。規約は casual 以外で未同意なら出るので class で開く
  test('利用規約の Bot 検出の説明を撮る @shots', async ({ page }) => {
    const app = new EditorApp(page);
    await app.openModeFresh('class', { acceptTerms: false, waitReady: false });
    await waitDialogOpen(app, 'terms');
    const bot = page.locator('[data-dialog="terms"] details:has([data-i18n="terms.botDetectionTitle"])');
    await bot.locator('summary').click();
    await bot.locator('[data-i18n-html="terms.botDetectionDesc"]').scrollIntoViewIfNeeded();
    await shoot(page, '16-terms-bot-detection.png');
  });

  // 105 (#1602): 利用規約のうち、証明に残るものとサーバへ送るもの。長いので 2 つを開いて、モーダルを広げて撮る
  test('利用規約の証明とデータ保存の説明を撮る @shots', async ({ page }) => {
    const app = new EditorApp(page);
    await page.setViewportSize({ width: 1280, height: 1600 });
    await app.openModeFresh('class', { acceptTerms: false, waitReady: false });
    await waitDialogOpen(app, 'terms');
    for (const title of ['terms.hashChainTitle', 'terms.dataStorageTitle']) {
      await page.locator(`[data-dialog="terms"] details:has([data-i18n="${title}"]) summary`).click();
    }
    await page.locator('[data-dialog="terms"] [data-i18n-html="terms.dataStorageDesc"]').scrollIntoViewIfNeeded();
    await shoot(page, '105-terms-proof-and-storage.png');
  });

  // 122 (#1674): 規約の「プライバシーと注意事項」。アクセス解析と接続元の IP アドレスの項目がある
  test('利用規約のプライバシーの説明を撮る @shots', async ({ page }) => {
    const app = new EditorApp(page);
    await app.openModeFresh('class', { acceptTerms: false, waitReady: false });
    await waitDialogOpen(app, 'terms');
    await page.locator('[data-dialog="terms"] details:has([data-i18n="terms.privacyTitle"]) summary').click();
    await page.locator('[data-dialog="terms"] [data-i18n="terms.privacyNote"]').scrollIntoViewIfNeeded();
    await shoot(page, '122-terms-privacy.png');
  });

  // 18 (#240 / #644): 利用規約のモーダルの冒頭。どのモードでも証明しないことの注記が案内の直後にある
  test('利用規約のモーダルの冒頭を撮る @shots', async ({ page }) => {
    const app = new EditorApp(page);
    await app.openModeFresh('class', { acceptTerms: false, waitReady: false });
    await waitDialogOpen(app, 'terms');
    await shoot(page, '18-terms-modal.png');
  });

  // 19 (#648): 入出力例付きの .tcclass を読んだときの問題パネル。base (例を読まない版) では例の節が無い画面になる
  test('問題パネルの入出力例の節を撮る @shots', async ({ page }) => {
    const app = new EditorApp(page);
    await app.openModeFresh('class', { screenShare: 'share', waitReady: false });
    await waitDialogOpen(app, 'welcome');
    await loadClassPackage(app, classPackageFile(sampleClassPackageWithExamples()));
    await shoot(page.locator('#problem-panel'), '19-problem-examples.png');
  });

  // 33 (#828): .tcclass を読んだ直後のタブ列。base (#828 の修正前) では `p1.c.c` / `p2.c.c` と写る
  test('授業モードで問題を読み込んだ直後のタブ列を撮る @shots', async ({ page }) => {
    const app = new EditorApp(page);
    await app.openModeFresh('class', { screenShare: 'share', waitReady: false });
    await waitDialogOpen(app, 'welcome');
    await loadClassPackage(app);
    // タブ列の帯だけを撮る (時計・ハッシュは入らない)
    await shoot(page.locator('#editor-tabs'), '33-class-tabs.png');
  });

  // 27 (#796): /author の起動画面 (覚えているフォルダが無い新しい context)
  test('/author の起動画面を撮る @shots', async ({ page }) => {
    await shootAuthorWelcome(page, '27-author-welcome.png');
  });

  // 20 (#796): /author の作業画面。OPFS の教材フォルダを dev フックで開き、本文を左で編集・右でプレビューする
  test('/author の作業画面を撮る @shots', async ({ page }) => {
    await shootAuthorWorkspace(page, '20-author-workspace.png');
  });

  // 95 / 96 (#1551): 作問画面と検証 Web の設定メニュー (editor は 26)。base の作問画面には歯車が無いので撮らない
  test('作問画面と検証 Web の設定メニューを撮る @shots', async ({ page }) => {
    await new VerifyWebApp(page).open('fast');
    await page.locator('#settings-btn').click();
    await page.locator('#settings-dropdown').waitFor({ state: 'visible' });
    await shoot(page, '96-verify-settings-menu.png');

    await openAuthorFolder(page, 'settings-menu', CHECK_PROBLEMS);
    if ((await page.locator('#settings-btn').count()) === 0) return;
    await page.locator('#settings-btn').click();
    await page.locator('#settings-dropdown').waitFor({ state: 'visible' });
    await shoot(page, '95-author-settings-menu.png');
  });

  // 97 / 98 (#1570): 狭い画面の左端のバー
  test('作問画面と検証 Web の狭い画面を撮る @shots', async ({ page }) => {
    await page.setViewportSize({ width: 768, height: 800 });
    await new VerifyWebApp(page).open('fast');
    await shoot(page, '98-verify-narrow.png');

    await openAuthorFolder(page, 'narrow', CHECK_PROBLEMS);
    await shoot(page, '97-author-narrow.png');
  });

  // 28 / 29 (#797): /author の試験定義のフォームと学生プレビュー
  test('/author の試験定義のフォームと学生プレビューを撮る @shots', async ({ page }) => {
    await shootAuthorExam(page, '28-author-exam-form.png', '29-author-student-preview.png');
  });

  // 56 (#1321): /author の試験の設定の「入力の条件」
  test('/author の入力の条件の選択を撮る @shots', async ({ page }) => {
    await shootAuthorExamInput(page, '56-author-exam-input.png');
  });

  // 102 (#1603): /author で試験を書き出した後の画面
  test('/author の書き出した後の画面を撮る @shots', async ({ page }) => {
    await shootAuthorExportResult(page, '102-author-export-result.png');
  });

  // 121 (#1664): /author の配布のビューで、登録簿に無い鍵を入れたところ
  test('/author の登録簿に無い鍵の知らせを撮る @shots', async ({ page }) => {
    await shootAuthorUnregisteredKey(page, '121-author-key-unregistered.png');
  });

  // 111〜114 (#1624): 監督コードなしの試験の、開始の画面・作問・書き出した後・検証
  test('監督コードなしの試験の開始の画面を撮る @shots', async ({ page }) => {
    await shootExamGateWithoutCode(page, '111-exam-gate-without-code.png');
  });

  test('/author の監督コードを使わない試験の設定と書き出した後を撮る @shots', async ({ page }) => {
    await shootAuthorExamWithoutCode(page, '112-author-exam-without-code.png');
    await shootAuthorExportResult(page, '113-author-result-without-code.png', 'examId: quiz\nproctorCode: false\n');
  });

  test('検証 Web の監督コードなしの試験の束縛カードを撮る @shots', async ({ page }) => {
    await shootVerifyExamWithoutCode(page, '114-verify-exam-without-code.png');
  });

  // 103 (#1605): /author の試験の設定の Safe Exam Browser
  test('/author の Safe Exam Browser の設定を撮る @shots', async ({ page }) => {
    await shootAuthorExamSeb(page, '103-author-exam-seb.png');
  });

  // 118・119 (#1051): 授業の Safe Exam Browser の指定と、その外で開いた課題
  test('/author の授業の Safe Exam Browser の設定を撮る @shots', async ({ page }) => {
    await shootAuthorExamSeb(page, '118-author-class-seb.png', 'class');
  });

  test('SEB を指定した課題を外で開いたところを撮る @shots', async ({ page }) => {
    await shootClassSebOutside(page, '119-class-seb-outside.png');
  });

  // 57〜59 (#1322): 外からの貼り付けを禁止した試験
  test('貼り付けを禁止した試験を撮る @shots', async ({ page }) => {
    await shootExamPasteDenied(page, {
      gate: '57-exam-paste-denied-gate.png',
      refused: '58-exam-paste-refused.png',
      unknown: '59-exam-conditions-unknown.png',
    });
  });

  // 62・63 (#1323): 補完と括弧の自動閉じを切った試験
  test('補助を切った試験を撮る @shots', async ({ page }) => {
    await shootExamAssistOff(page, { gate: '62-exam-assist-off-gate.png', editing: '63-exam-assist-off.png' });
  });

  // 67 (#1315): /author の試験の設定で、授業の入力の補助を選んだ状態
  test('/author の授業の入力の補助の選択を撮る @shots', async ({ page }) => {
    await shootAuthorClassInput(page, '67-author-class-input.png');
  });

  // 68 (#1315): 補完と自動インデントを切った課題
  test('補助を切った課題を撮る @shots', async ({ page }) => {
    await shootClassAssistOff(page, '68-class-assist-off.png');
  });

  // 69 (#1315): 補助の指定との照合
  test('検証 Web の補助の照合を撮る @shots', async ({ page }) => {
    await shootVerifyClassAssist(page, '69-verify-class-assist.png');
  });

  // 120 (#1639): 授業の答案の SEB の記録との照合
  test('検証 Web の授業の SEB の照合を撮る @shots', async ({ page }) => {
    await shootVerifyClassSeb(page, '120-verify-class-seb.png');
  });

  // 70 (#1324): 試験の入力条件との照合
  test('検証 Web の入力条件の照合を撮る @shots', async ({ page }) => {
    await shootVerifyExamInput(page, '70-verify-exam-input.png');
  });

  // 71 (#1325): 解錠の前に確かめた入力環境
  test('入力環境を確かめた開始画面を撮る @shots', async ({ page }) => {
    await shootExamGateEnvironment(page, '71-exam-gate-environment.png');
  });

  // 72 (#1326): 試験中に、条件と合わない状態が続くときの帯
  test('試験中の案内を撮る @shots', async ({ page }) => {
    await shootExamConsultation(page, '72-exam-consultation.png');
  });

  // 30 (#800): /author の問題のコピーで、コピー先に同じ名前のファイルがあったときの結果
  test('/author の問題のコピーの衝突の結果を撮る @shots', async ({ page }) => {
    await shootAuthorCopyConflict(page, '30-author-copy-conflict.png');
  });

  // 31 (#798): /author のケースファイルのフォーム
  test('/author のケースファイルのフォームを撮る @shots', async ({ page }) => {
    await shootAuthorCases(page, '31-author-cases-form.png');
  });

  // 32 (#799): /author の検証のパネル (結果表と不一致のセルの差分)。実行の入口は dev フックの偽物
  test('/author の検証のパネルを撮る @shots', async ({ page }) => {
    await shootAuthorVerify(page, '32-author-verify.png');
  });

  // 54 (#1381): 実行系の取得を失敗させた「検証」と「実行」
  // 77〜79 (#1444): /author の解答例の確認・指摘・古くなった結果
  test('/author の解答例の確認と指摘を撮る @shots', async ({ page }) => {
    await shootAuthorChecks(page, ['77-author-checks.png', '78-author-findings.png', '79-author-checks-stale.png']);
  });

  // 82 / 83 (#1445): /author の試験の設定と、配布のビュー
  test('/author の試験の設定と配布のビューを撮る @shots', async ({ page }) => {
    await shootAuthorExport(page, '82-author-exam-settings.png', '83-author-export.png');
  });

  // 84 (#1510): 開いているファイルが画面の外で消えたときのタブ
  test('/author の消えたファイルのタブを撮る @shots', async ({ page }) => {
    await shootAuthorMissingFile(page, '84-author-missing-file.png');
  });

  // 85〜87 (#1508): 行のメニュー・その場の改名・削除の確認
  test('/author のファイルの操作を撮る @shots', async ({ page }) => {
    await shootAuthorFileOperations(page, ['85-author-file-menu.png', '86-author-rename.png', '87-author-delete.png']);
  });

  test('/author の使えない名前の知らせを撮る @shots', async ({ page }) => {
    await shootAuthorNameError(page, '88-author-name-error.png');
  });

  test('/author のファイル名で開く・検索を撮る @shots', async ({ page }) => {
    await shootAuthorKeyboard(page, '91-author-quick-open.png', '92-author-search.png');
  });

  test('/author のタブのメニューを撮る @shots', async ({ page }) => {
    await shootAuthorTabMenu(page, '99-author-tab-menu.png');
  });

  test('/author の置き換えを撮る @shots', async ({ page }) => {
    await shootAuthorReplace(page, '100-author-replace.png');
  });

  test('/author の複数の行の選択を撮る @shots', async ({ page }) => {
    await shootAuthorMultiSelect(page, '101-author-multi-select.png');
  });

  test('/author のフォルダのツリーを撮る @shots', async ({ page }) => {
    await shootAuthorExplorerTree(page, '89-author-explorer-tree.png', '90-author-explorer-folder-menu.png');
  });

  test('/author の実行系を読み込めなかったときの表示を撮る @shots', async ({ page }) => {
    await openAuthorFolder(page, 'shots-material-1381', MAX_PROBLEM);
    await blockCodeRuntime(page);
    await page.locator('#author-run-btn').click();
    await expect(page.locator('#author-notice')).toHaveAttribute('data-notice', 'run-load-failed');
    await startVerifyFromExplorer(page, 'max.problem.yaml');
    await expect(verifyPanel(page)).toHaveAttribute('data-verify-state', 'blocked');
    await shoot(page, '54-author-runtime-load-failure.png');
  });

  // 20-en / 27-en (#796)・28-en / 29-en (#797)・32-en (#799) ほか: 同じ画面を英語で (画面の言語はブラウザの言語から決まる)
  test.describe('英語', () => {
    test.use({ locale: 'en-US' });

    test('/author の起動画面を英語で撮る @shots', async ({ page }) => {
      await shootAuthorWelcome(page, '27-author-welcome-en.png');
    });

    test('/author の作業画面を英語で撮る @shots', async ({ page }) => {
      await shootAuthorWorkspace(page, '20-author-workspace-en.png');
    });

    test('/author の試験定義のフォームと学生プレビューを英語で撮る @shots', async ({ page }) => {
      await shootAuthorExam(page, '28-author-exam-form-en.png', '29-author-student-preview-en.png');
    });

    test('/author の入力の条件の選択を英語で撮る @shots', async ({ page }) => {
      await shootAuthorExamInput(page, '56-author-exam-input-en.png');
    });

    test('/author の書き出した後の画面を英語で撮る @shots', async ({ page }) => {
      await shootAuthorExportResult(page, '102-author-export-result-en.png');
    });

    test('/author の Safe Exam Browser の設定を英語で撮る @shots', async ({ page }) => {
      await shootAuthorExamSeb(page, '103-author-exam-seb-en.png');
    });

    test('/author の授業の Safe Exam Browser の設定を英語で撮る @shots', async ({ page }) => {
      await shootAuthorExamSeb(page, '118-author-class-seb-en.png', 'class');
    });

    test('監督コードなしの試験の開始の画面を英語で撮る @shots', async ({ page }) => {
      await shootExamGateWithoutCode(page, '111-exam-gate-without-code-en.png');
    });

    test('/author の監督コードを使わない試験の設定を英語で撮る @shots', async ({ page }) => {
      await shootAuthorExamWithoutCode(page, '112-author-exam-without-code-en.png');
    });

    test('貼り付けを禁止した試験を英語で撮る @shots', async ({ page }) => {
      await shootExamPasteDenied(page, {
        gate: '57-exam-paste-denied-gate-en.png',
        refused: '58-exam-paste-refused-en.png',
        unknown: '59-exam-conditions-unknown-en.png',
      });
    });

    test('補助を切った試験を英語で撮る @shots', async ({ page }) => {
      await shootExamAssistOff(page, { gate: '62-exam-assist-off-gate-en.png', editing: '63-exam-assist-off-en.png' });
    });

    test('/author の授業の入力の補助の選択を英語で撮る @shots', async ({ page }) => {
      await shootAuthorClassInput(page, '67-author-class-input-en.png');
    });

    test('補助を切った課題を英語で撮る @shots', async ({ page }) => {
      await shootClassAssistOff(page, '68-class-assist-off-en.png');
    });

    test('検証 Web の補助の照合を英語で撮る @shots', async ({ page }) => {
      await shootVerifyClassAssist(page, '69-verify-class-assist-en.png');
    });

    test('検証 Web の授業の SEB の照合を英語で撮る @shots', async ({ page }) => {
      await shootVerifyClassSeb(page, '120-verify-class-seb-en.png');
    });

    test('検証 Web の入力条件の照合を英語で撮る @shots', async ({ page }) => {
      await shootVerifyExamInput(page, '70-verify-exam-input-en.png');
    });

    test('入力環境を確かめた開始画面を英語で撮る @shots', async ({ page }) => {
      await shootExamGateEnvironment(page, '71-exam-gate-environment-en.png');
    });

    test('試験中の案内を英語で撮る @shots', async ({ page }) => {
      await shootExamConsultation(page, '72-exam-consultation-en.png');
    });

    test('/author の問題のコピーの衝突の結果を英語で撮る @shots', async ({ page }) => {
      await shootAuthorCopyConflict(page, '30-author-copy-conflict-en.png');
    });

    test('/author のケースファイルのフォームを英語で撮る @shots (#798)', async ({ page }) => {
      await shootAuthorCases(page, '31-author-cases-form-en.png');
    });

    test('/author の検証のパネルを英語で撮る @shots', async ({ page }) => {
      await shootAuthorVerify(page, '32-author-verify-en.png');
    });

    test('/author の解答例の確認と指摘を明るいテーマの英語で撮る @shots', async ({ page }) => {
      await page.addInitScript(() => localStorage.setItem('typedcode-theme', 'light'));
      await shootAuthorChecks(page, [
        '77-author-checks-light.png',
        '78-author-findings-light.png',
        '79-author-checks-stale-light.png',
      ]);
    });

    test('/author の試験の設定と配布のビューを明るいテーマの英語で撮る @shots', async ({ page }) => {
      await page.addInitScript(() => localStorage.setItem('typedcode-theme', 'light'));
      await shootAuthorExport(page, '82-author-exam-settings-light.png', '83-author-export-light.png');
    });

    test('バージョン情報を英語で撮る @shots', async ({ page }) => {
      await shootAbouts(page, '50-editor-about-en.png', '51-verify-about-en.png');
    });
  });

  // 21〜23 (#236): 試験開始ゲートの人間確認の欄。ゲートを出している間に Turnstile (公開テストキー) と
  // session/start を先行取得するので、確認欄 (`#exam-gate-attestation[data-attestation-state]`) が pending → verified と
  // 進む。ゲートは入口で選んだ試験の作業スペースで出る (#889)。その間をコマ撮りしてアニメーション WebP に束ね、
  // widget の出ている pending のコマ (その中ほど) と verified の画面を PNG でも残す。exam fixture が無いときは飛ばす。
  // base (確認欄の無い版) ではゲートだけを 21 に撮る。テストキーの widget は数秒で済むので、コマは止めずに撮り続ける。
  // 画面共有の開始で出る案内 (`.screen-share-guide`) は開始ボタンに重なるので、利用者と同じく押して閉じる。
  test('試験開始ゲートの人間確認の欄を撮る @shots', async ({ page }) => {
    const fixture = loadExamFixture();
    if (!fixture) {
      console.warn('[shots] exam fixture が無いので試験開始ゲートの撮影を飛ばす (npm run setup -w @typedcode/e2e)');
      return;
    }
    await hideAutomationSigns(page);
    const app = new EditorApp(page);
    await app.openExam(fixture.packagePath);
    const content = page.locator('#exam-start-gate .exam-gate-content');
    await content.waitFor({ state: 'visible' });
    const guide = page.locator('.screen-share-guide');
    if (await guide.isVisible()) await guide.click();

    const attestation = page.locator('#exam-gate-attestation');
    if ((await attestation.count()) === 0) {
      await shoot(page, '21-exam-gate-attestation-pending.png');
      return;
    }
    const state = () => attestation.getAttribute('data-attestation-state');
    const widgetShown = () =>
      page
        .locator('#exam-gate-turnstile')
        .evaluate(
          (el) =>
            !el.classList.contains('hidden') &&
            ((el.querySelector('#exam-gate-turnstile-widget > *') as HTMLElement | null)?.offsetHeight ?? 0) > 0
        );

    mkdirSync(FRAMES, { recursive: true });
    const frames: string[] = [];
    /** widget の出ている pending のコマ */
    const pendingFrames: string[] = [];
    const deadline = Date.now() + 30_000;
    while (Date.now() < deadline) {
      const path = join(FRAMES, `frame.${String(frames.length + 1).padStart(4, '0')}.png`);
      const current = await state();
      const shown = current === 'pending' && (await widgetShown());
      // ゲートの高さは確認欄の中身で変わるので、コマの大きさを揃えるため画面全体を撮る
      await page.screenshot({ path, animations: 'disabled' });
      frames.push(path);
      if (shown) {
        // 21 用。widget は動き続けるので、出ている場所だけを残して中を塗る
        const pendingPath = join(FRAMES, `pending.${String(pendingFrames.length + 1).padStart(4, '0')}.png`);
        await page.screenshot({
          path: pendingPath,
          animations: 'disabled',
          mask: [page.locator('#exam-gate-turnstile-widget')],
          maskColor: '#d0d0d0',
        });
        pendingFrames.push(pendingPath);
      }
      if (current !== 'pending') break;
      await page.waitForTimeout(FRAME_MS);
    }
    const pending = pendingFrames[Math.floor(pendingFrames.length / 2)];
    if (pending) copyFileSync(pending, out('21-exam-gate-attestation-pending.png'));
    else console.warn('[shots] widget の出ている pending を撮れなかったので 21 を飛ばす');
    await shoot(page, '22-exam-gate-attestation-verified.png');
    const last = frames.at(-1);
    if (last) for (let i = 0; i < 20; i++) frames.push(last);
    bundleWebp(frames, out('23-exam-gate-attestation.webp'));
    rmSync(FRAMES, { recursive: true, force: true });
  });

  // 44 (#889): `/exam` の入口の、ファイルだけを選ぶ段。監督コードの欄は次の画面 (21) に出る。
  test('試験の入口のファイルを選ぶ段を撮る @shots', async ({ page }) => {
    await new EditorApp(page).openExamEntry();
    await shoot(page, '45-exam-file-step.png');
  });

  // 38 (#937): 既定の editor は legacy の `.tcexam` を開かない (#916 の決定 3)。fixture の legacy のパッケージを選んだゲートを撮る。
  // base (拒否しない版) では、ファイルを受け付けたゲートが写る。exam fixture が無いときは飛ばす。
  test('試験開始ゲートが legacy の問題パッケージを拒否した状態を撮る @shots', async ({ page }) => {
    const fixture = loadExamFixture();
    if (!fixture) {
      console.warn(
        '[shots] exam fixture が無いので legacy の問題パッケージの拒否の撮影を飛ばす (npm run setup -w @typedcode/e2e)'
      );
      return;
    }
    const app = new EditorApp(page);
    await app.openExamEntry();
    await page.locator('#exam-gate-file').setInputFiles(fixture.legacyPackagePath);
    await page
      .locator('#exam-gate-error[data-reason="legacy-format"]')
      .waitFor({ state: 'visible', timeout: 10_000 })
      .catch(() => console.warn('[shots] legacy-format の拒否が出なかったので、ゲートをそのまま撮る'));
    await shoot(page.locator('#exam-start-gate .exam-gate-content'), '38-exam-gate-legacy-format.png');
  });

  // 11〜12 (#301): 分析器の失敗・時間切れを「シグナルなし」と区別する分析カード。同梱の分析器は通常の proof では
  // 失敗しないので、検証結果の画面を出した後、dev サーバが配る実物の AnalysisReportCard (`/src/...` はアプリと同じ
  // モジュール) に、分析器が失敗したレポートを渡して描き直す。proof は verify-cli の有効な fixture を使う。
  test('検証 Web の分析カードで分析できなかった分析器の表示を撮る @shots', async ({ page }) => {
    const fixtureProof = fileURLToPath(
      new URL('../../verify-cli/src/__tests__/fixtures/proofs/valid.json', import.meta.url)
    );
    const web = new VerifyWebApp(page);
    await web.open('fast');
    await web.load([fixtureProof]);
    await web.readVerdict(basename(fixtureProof));
    const card = page.locator('#card-analysis');
    await card.waitFor({ state: 'visible' });
    // カードは畳まれて出るので、見出しを押して中身を開く。
    await card.locator('.result-card-header').click();
    await expect(card).toHaveClass(/expanded/);

    const renderReport = async (report: unknown) => {
      await page.evaluate(
        async ({ modulePath, r }) => {
          const mod = await import(modulePath);
          new mod.AnalysisReportCard().render(r, { evaluated: true });
        },
        { modulePath: '/src/ui/AnalysisReportCard.ts', r: report }
      );
    };

    // 11: どの分析器も結果を返せなかった (signal 0 件でも「シグナルなし」ではない)。
    await renderReport({
      analyzerVersions: { automation: '0.1.0', 'focus-burst': '0.1.0' },
      analyzerStatus: {
        automation: { version: '0.1.0', status: 'failed', message: 'analyzer failure' },
        'focus-burst': { version: '0.1.0', status: 'timeout', message: 'did not settle within 10000 ms' },
      },
      signals: [],
      reviewPriority: 0,
    });
    await shoot(card, '11-verify-analysis-unavailable.png');

    // 12: 一部の分析器だけが結果を返せなかった (返せた分析器の signal は残る)。
    await renderReport({
      analyzerVersions: { automation: '0.1.0', 'focus-burst': '0.1.0' },
      analyzerStatus: {
        automation: { version: '0.1.0', status: 'ok' },
        'focus-burst': { version: '0.1.0', status: 'timeout', message: 'did not settle within 10000 ms' },
      },
      signals: [
        {
          analyzerId: 'automation',
          dimension: 'automation',
          score: 0.6,
          confidence: 0.8,
          severity: 'notice',
          evidence: [{ fromEventIndex: 3 }],
          summary: 'Synthetic keystrokes detected',
        },
      ],
      reviewPriority: 0.24,
    });
    await shoot(card, '12-verify-analysis-partial.png');
  });

  // 57 (#1320): 対応していない版の証明は検査しないので、分析のカードもほかのカードと同じ「未評価」にする。
  test('検証 Web の検査していない証明の分析カードを撮る @shots', async ({ page }) => {
    const valid = new URL('../../verify-cli/src/__tests__/fixtures/proofs/valid.json', import.meta.url);
    const proof = { ...JSON.parse(readFileSync(valid, 'utf8')), version: '9.9.9' };
    const proofPath = test.info().outputPath('unsupported_proof.json');
    writeFileSync(proofPath, JSON.stringify(proof));
    const web = new VerifyWebApp(page);
    await web.open('fast');
    await web.load([proofPath]);
    await web.readVerdict(basename(proofPath));
    const card = page.locator('#card-analysis');
    await card.waitFor({ state: 'visible' });
    await card.locator('.result-card-header').click();
    await expect(card).toHaveClass(/expanded/);
    await shoot(card, '57-verify-analysis-not-evaluated.png');
  });

  // 13 (#320): 時刻アンカーカード。署名チェックポイント付きの凍結 proof を検証 Web (fast) に入れる (その場で書き出すと、発行の時刻が
  // 撮るたびに変わる。#1520)。カードは畳まれて出るので見出しを押して開き、詳細 (<details>) も広げてから撮る。
  test('検証 Web の時刻アンカーカードを撮る @shots', async ({ page }) => {
    const proof = writeFrozenProof('exam', join(OUT, 'frozen-anchoring'), 'anchored_proof.json');
    const web = new VerifyWebApp(page);
    await web.open('fast');
    await web.load([proof]);
    await web.readVerdict('anchored_proof.json');
    await web.openPanelView('evidence');
    const card = page.locator('#card-anchoring');
    await card.waitFor({ state: 'visible' });
    await card.locator('.result-card-header').click();
    await expect(card).toHaveClass(/expanded/);
    const details = page.locator('#anchoring-details');
    if (await details.isVisible()) {
      await details.evaluate((el) => {
        (el as HTMLDetailsElement).open = true;
      });
    }
    // 詳細を広げたカードは 800px に収まらず、下端がステータスバーで切れる。この 1 枚だけ縦に広げて撮る。
    await page.setViewportSize({ width: 1280, height: 1800 });
    await web.growPanel();
    await shoot(card, '13-verify-anchoring.png');
  });

  // 34〜35 (#934): 署名のある typing-proof@2 の proof の結果画面。shared の凍結 proof (試験の答案。署名 cp と token 付き) を検証 Web
  // (fast) に入れる。凍結 proof のテスト鍵は dev サーバだけが信頼する (vite.verify.config.mjs)。カードは開いた状態で出る
  test('検証 Web の結果と言語の履歴を撮る @shots', async ({ page }) => {
    const proof = writeFrozenProof('exam', join(OUT, 'frozen-spec'), 'exam_proof.json');
    const web = new VerifyWebApp(page);
    await web.open('fast');
    await web.load([proof]);
    await web.readVerdict('exam_proof.json');
    await web.openPanelView('evidence');
    const card = page.locator('#card-spec');
    await card.waitFor({ state: 'visible' });
    // 「確かめた根拠」の全部は 800px に収まらない。この 1 枚だけ縦に広げ、パネルも広げて撮る
    await page.setViewportSize({ width: 1280, height: 1800 });
    await web.growPanel();
    await shoot(page, '34-verify-spec.png');
    await shoot(card, '35-verify-spec-card.png');
  });

  // 48〜49 (#1145): typing-proof@2 で増えた記録のカード。記録を持つ @2 と、この版では記録しない legacy の凍結 proof を入れ、開いて撮る
  test('検証 Web の操作の記録カードを撮る @shots', async ({ page }) => {
    const dir = join(OUT, 'frozen-recorded-operations');
    const web = new VerifyWebApp(page);
    await web.open('fast');
    await web.load([
      writeFrozenProof('casual', dir, 'v2_proof.json'),
      writeFrozenLegacyExam(dir, 'legacy_proof.json').proof,
    ]);
    await page.setViewportSize({ width: 1280, height: 1800 });
    const card = page.locator('#card-recorded-operations');
    for (const [name, file] of [
      ['v2_proof.json', '48-verify-recorded-operations.png'],
      ['legacy_proof.json', '49-verify-recorded-operations-legacy.png'],
    ] as const) {
      await web.readVerdict(name);
      await web.openPanelView('operations');
      await web.growPanel();
      await card.waitFor({ state: 'visible' });
      if (!(await card.evaluate((el) => el.classList.contains('expanded')))) {
        await card.locator('.result-card-header').click();
      }
      await shoot(card, file);
    }
  });

  // 50〜51 (#1336): editor と検証 Web のバージョン情報
  test('バージョン情報を撮る @shots', async ({ page }) => {
    await shootAbouts(page, '50-editor-about.png', '51-verify-about.png');
  });

  // 52〜53 (#1340): 撮影の入った提出物の、画像の拡大表示と、キーボードで閉じた直後のグラフ
  test('検証 Web のスクリーンショットの拡大表示を撮る @shots', async ({ page }) => {
    const web = new VerifyWebApp(page);
    await web.open('fast');
    await web.load([await writeScreenshotSubmission('shots', 640)]);
    await web.readVerdict('shots_proof.json');
    await web.clickChartTab('integrated');
    await expect.poll(() => web.chartDrawnEvents('integrated')).not.toBeNull();
    await openScreenshotLightbox(page);
    await shoot(page, '52-verify-lightbox.png');
    await page.keyboard.press('Escape');
    await page.locator('.lightbox-overlay').waitFor({ state: 'hidden' });
    await shoot(page, '53-verify-lightbox-closed.png');
  });

  // 73〜76 (#1442): 検証 1 件の画面の、下のパネルの 4 つのタブ
  test('検証 Web の下のパネルの 4 つのタブを撮る @shots', async ({ page }) => {
    await shootPanelViews(page, {
      process: '73-verify-panel-process.png',
      operations: '74-verify-panel-operations.png',
      evidence: '75-verify-panel-evidence.png',
      screens: '76-verify-panel-screens.png',
    });
  });

  test.describe('暗いテーマ', () => {
    test.use({ colorScheme: 'dark' });

    test('検証 Web の下のパネルの 4 つのタブを暗いテーマで撮る @shots', async ({ page }) => {
      await shootPanelViews(page, {
        process: '73-verify-panel-process-dark.png',
        operations: '74-verify-panel-operations-dark.png',
        evidence: '75-verify-panel-evidence-dark.png',
        screens: '76-verify-panel-screens-dark.png',
      });
    });
  });

  // 80・81 (#1443): 提出物の一覧
  test('検証 Web の提出物の一覧を撮る @shots', async ({ page }) => {
    await shootSubmissions(page, '80-verify-submissions.png', '81-verify-submissions-filtered.png');
  });

  test.describe('提出物の一覧の暗いテーマ', () => {
    test.use({ colorScheme: 'dark' });

    test('検証 Web の提出物の一覧を暗いテーマで撮る @shots', async ({ page }) => {
      await shootSubmissions(page, '80-verify-submissions-dark.png', '81-verify-submissions-filtered-dark.png');
    });
  });

  // 93 (#1506): 開発者向けの状況ページ。base (ページの無い版) では検証画面が写る
  test('検証 Web の状況ページを撮る @shots', async ({ page }) => {
    const responses = statusResponses();
    publishBetaWithoutVersionFile(responses);
    for (const index of [0, 1, 3]) publishRevision(responses, index);
    // 「取得できない」も写す
    delete responses['https://api-staging.example.workers.dev/health'];
    await openStatusPage(page, responses);
    if ((await page.locator('#status-page').count()) > 0) {
      await expect(page.locator('#status-page')).toHaveAttribute('data-state', 'ready');
    }
    // 間に入った変更と、その時点のアプリへのリンクも写す
    const gap = page.locator('.timeline-gap-details[data-count="4"]');
    if ((await gap.count()) > 0) {
      await gap.locator('> summary').click();
      await expect(gap).toHaveAttribute('data-state', 'ready');
      // リンクを確かめる要求が済むまで待つ (base の版は要求を出さない)
      await page.waitForLoadState('networkidle');
    }
    await shoot(page, '93-verify-status-page.png', { fullPage: true });
  });

  // 57 (#812): 編集の位置を文書の外へ動かした答案の、チャートとシークバー
  test('検証 Web の再現できていない再生の表示を撮る @shots', async ({ page }) => {
    const web = new VerifyWebApp(page);
    await web.open('fast');
    await web.load([
      writeFrozenProof('casual', join(OUT, 'frozen-replay'), 'range_proof.json', moveSecondEditOutOfBounds),
    ]);
    await web.readVerdict('range_proof.json');
    await expect.poll(async () => (await web.replayState()).state).toBe('partial');
    await page.setViewportSize({ width: 1280, height: 1800 });
    await shoot(page.locator('#chart-section'), '57-verify-replay-partial.png');
  });

  // 36〜37 (#941 / #916 D2b): typing-proof@2 の試験 proof に exam-package@2 を読み込む前後の試験束縛カード。
  // 凍結 proof の試験と、それに束縛される問題パッケージを使う。出題者鍵は dev サーバだけが信頼する (exam-keys/)。
  test('検証 Web の試験束縛カードに exam-package@2 を読み込む前後を撮る @shots', async ({ page }) => {
    const dir = join(OUT, 'frozen-exam');
    const proof = writeFrozenProof('exam', dir, 'exam_proof.json');
    const pkg = writeFrozenExamPackage(dir, 'exam.package.json');
    const web = new VerifyWebApp(page);
    await web.open('fast');
    await web.load([proof]);
    await web.readVerdict('exam_proof.json');
    await web.openPanelView('evidence');
    await web.growPanel();
    const card = page.locator('#card-exam-binding');
    await card.waitFor({ state: 'visible' });
    await shoot(card, '36-verify-exam-package-before.png');

    await web.loadExamPackage(pkg);
    await expect(async () => {
      const v = await web.readVerdict('exam_proof.json');
      expect(v.temporal).toBe('exam-t0');
    }).toPass({ timeout: 60_000 });
    await web.waitSettled();
    await card.waitFor({ state: 'visible' });
    // 束縛が検証されたカードは既定では畳まれているので、開いて撮る
    if (!(await card.evaluate((el) => el.classList.contains('expanded')))) {
      await card.locator('.result-card-header').click();
    }
    await shoot(card, '37-verify-exam-package-bound.png');
  });

  // 41〜43 (#722): 結果画面の「監視の記録」の行。監視の記録 (撮影・共有の開始・共有なしの選択) を持つ proof でだけ出るので、
  // 03 の proof (通常モード・共有なし) には写らない。作り方は verify-cli-monitoring.spec.ts と同じ
  test('検証 Web の監視の記録の行を撮る @shots', async ({ page }) => {
    const shootRow = async (zipPath: string, file: ShotFile) => {
      const [proof] = (await listProofEntries(zipPath)).map((n) => basename(n));
      if (!proof) {
        console.warn(`[shots] ZIP に proof が無いので ${file} を飛ばす`);
        return;
      }
      const web = new VerifyWebApp(page);
      await web.open('fast');
      await web.load([zipPath]);
      await web.readVerdict(proof);
      // 行は下のパネルの「画面の記録」にある
      await web.openPanelView('screens');
      await page.locator('#monitoring-evidence-row').waitFor({ state: 'visible' });
      await web.growPanel();
      const panel = page.locator('#result-panel');
      await pinText(panel, /計 \d+ 秒/g, '計 1 秒');
      await pinText(panel, /最大 [\d.]+ 秒/g, '最大 4.4 秒');
      await pinText(panel, /^\d+:\d\d$/, '0:04');
      await shoot(panel, file);
    };

    // 41〜42: 通常モードで画面共有を始めて打ち、撮影を載せて export する。42 はその ZIP から screenshots/ を除いたもの
    const app = new EditorApp(page);
    await app.openCasualFresh();
    await app.enableScreenShare();
    await app.typeCode(CODE);
    await app.waitForSynced();
    const captured = await app.exportAllTabs();
    await shootRow(captured, '41-verify-monitoring-captured.png');
    const stripped = await writeZipVariant(captured, {
      dropEntry: (name) => name.startsWith('screenshots/'),
      outName: 'stripped.zip',
    });
    await shootRow(stripped, '42-verify-monitoring-stripped.png');

    // 43: 授業モードの起動時に画面共有を断る
    await app.openModeFresh('class', { screenShare: 'optOut', waitReady: false });
    await page.locator('#welcome-new-file').click();
    await app.waitReady();
    await app.typeCode(CODE);
    await app.waitForSynced();
    await shootRow(await app.exportAllTabs(), '43-verify-monitoring-opted-out.png');
  });

  // 06〜08 (#331): 検証中の進捗表示 (キャンセルボタン) と、キャンセルした後の表示。キャンセルは処理中の項目への
  // 操作なので full で流す (fast は一瞬で終わり、処理中を撮れない)。打鍵は verify-web-ui.spec.ts のキャンセルの
  // spec と同じく、コメント 1 行を足して検証の時間を稼ぐ。
  test('検証 Web の検証中とキャンセル後の画面を撮る @shots', async ({ page }) => {
    const app = new EditorApp(page);
    // 既定の typing-proof@2 は PoSW が無く full でも一瞬で終わるので、legacy (10,000 反復) の proof を作る (#1386)
    await page.goto('/casual?tcProofSpec=legacy');
    await app.waitReady();
    await app.typeCode(`// padding line for a slower full verification\n${CODE}`);
    const zipPath = await app.exportAllTabs();
    const first = await writeZipVariant(zipPath, { renameProof: 'first', outName: 'first.zip' });
    const second = await writeZipVariant(zipPath, { renameProof: 'second', outName: 'second.zip' });
    const web = new VerifyWebApp(page);
    await web.open('full');
    await web.addFiles([first, second]);

    const verifying = page.locator('#file-list .file-item[data-status="verifying"]');
    await verifying.first().waitFor({ state: 'attached', timeout: 60_000 });
    const target = await verifying.first().getAttribute('data-filename');
    if (!target) {
      console.warn('[shots] 検証中の行を掴めなかったので 06〜08 を飛ばす');
      return;
    }
    await web.selectFile(target);

    // 06: 検証中 (キャンセルボタンが見える)。
    // 動きが止まるのを待つと検証が終わるので、1 回で撮る
    await page.screenshot({ path: out('06-verify-verifying.png'), animations: 'disabled' });

    // 08: キャンセルの前後をコマ撮りする。
    mkdirSync(FRAMES, { recursive: true });
    const frames: string[] = [];
    const snap = async () => {
      const path = join(FRAMES, `frame.${String(frames.length + 1).padStart(4, '0')}.png`);
      await page.screenshot({ path, animations: 'disabled' });
      frames.push(path);
    };
    for (let i = 0; i < 4; i++) await snap();
    await web.cancelVerification();
    for (let i = 0; i < 6; i++) await snap();

    // 07: もう 1 件の検証が済み、ステータスバーに集約 (キャンセル件数を含む) が出てから撮る。
    await web.waitSettled(2, 240_000);
    await expect.poll(() => web.proofSummary()).not.toBeNull();
    await snap();
    const last = frames.at(-1);
    if (last) for (let i = 0; i < 10; i++) frames.push(last);
    bundleWebp(frames, out('08-verify-cancel.webp'));
    rmSync(FRAMES, { recursive: true, force: true });
    await shoot(page, '07-verify-cancelled.png');
  });

  // 24〜25 (#718): 試験束縛カードの Starter 行。正規に解錠した proof (PASS) と、改造クライアントの再現で
  // 封印 starter と違う内容を templateInjection として注入した proof (FAIL) を、同じ操作で verify Web に入れて撮る。
  // base (Starter 行の無い版) ではカードの他の行だけが写る。exam fixture が無いときは飛ばす。
  const examStarterShot = async (page: Page, file: ShotFile, forged: string | null): Promise<void> => {
    const fixture = loadExamFixture();
    if (!fixture) {
      console.warn('[shots] exam fixture が無いので試験束縛カードの撮影を飛ばす (npm run setup -w @typedcode/e2e)');
      return;
    }
    const app = new EditorApp(page);
    await app.openExam(fixture.packagePath);
    await app.waitExamAttestation();
    await app.unlockExam(fixture.code);
    if (forged !== null) {
      await page.evaluate(async (content) => {
        const forge = (window as unknown as { __tcTestForgeTemplateInjection?: (c: string) => Promise<void> })
          .__tcTestForgeTemplateInjection;
        if (!forge) throw new Error('__tcTestForgeTemplateInjection is not available (dev build only)');
        await forge(content);
      }, forged);
    }
    await app.typeCode('// done\n');
    await app.waitForSynced();
    const zipPath = await app.exportViaLogButton();

    // 試験中の editor から離れると beforeunload の確認が出うるので、verify Web は別 page で開く。
    const verifyPage = await page.context().newPage();
    const web = new VerifyWebApp(verifyPage);
    await web.open('fast');
    await web.load([zipPath]);
    const [proof] = (await listProofEntries(zipPath)).map((n) => basename(n));
    if (!proof) {
      console.warn('[shots] ZIP に proof が無いので試験束縛カードの撮影を飛ばす');
      return;
    }
    await web.readVerdict(proof);
    await web.loadExamPackage(fixture.packagePath);
    // 束縛の再検証が済むと Starter 行が出る (data-starter は matched / mismatch / not-evaluated)。base では出ない。
    const card = verifyPage.locator('#card-exam-binding');
    const row = verifyPage.locator('#exam-starter-row[data-starter]');
    await row.waitFor({ state: 'visible', timeout: 120_000 }).catch(() => {
      console.warn('[shots] Starter 行が出なかったので、カードをそのまま撮る');
    });
    await web.waitSettled();
    await card.waitFor({ state: 'visible' });
    await web.growPanel();
    if (!(await card.evaluate((el) => el.classList.contains('expanded')))) {
      await card.locator('.result-card-header').click();
    }
    // 提出期間の始まりは、fixture を作った時刻
    await pinText(card, /\d{4}-\d\d-\d\dT[\d:.]+Z(?= …)/g, '2026-12-01T00:00:00.000Z');
    await shoot(card, file);
  };

  test('検証 Web の試験束縛カードの Starter 行 (PASS) を撮る @shots', async ({ page }) => {
    await examStarterShot(page, '24-verify-exam-starter-pass.png', null);
  });

  test('検証 Web の試験束縛カードの Starter 行 (FAIL) を撮る @shots', async ({ page }) => {
    await examStarterShot(page, '25-verify-exam-starter-fail.png', CODE);
  });
});
