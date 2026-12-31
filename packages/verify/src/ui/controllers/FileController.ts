/**
 * FileController - ファイル処理を担当するコントローラー
 */
import type { FileProcessor, FileProcessResult, ParsedFileData } from '../../services/FileProcessor';
import type { VerifyTabManager } from '../../state/VerifyTabManager';
import type { UIStateManager } from '../../state/UIStateManager';
import type { VerificationQueue } from '../../state/VerificationQueue';
import { uniqueFileName, uniqueName } from '../../state/uniqueName';
import type { Sidebar } from '../Sidebar';
import type { StatusBarUI } from '../StatusBarUI';
import type { ProofFile, VerifyScreenshot, ContentMismatchInfo, VerifyTabState, SubmissionRef } from '../../types';
import { t } from '../../i18n/index';
import { DiffService } from '../../services/DiffService';
import { readExamPackageText, type ExamPackageInput } from '../../services/examPackageInput';
import { readClassPackageText } from '../../services/classMaterials';
import { getLanguageFromExtension, isImageFile } from '../../services/fileUtils';
import { FolderSubmission, type FolderReadState, type FolderSettlement } from '../../services/folderSubmission';
import {
  SCREENSHOT_MANIFEST_PATH,
  readSubmissionInput,
  type SubmissionFormat,
  type SubmissionReading,
  type SubmissionReadingFile,
} from '../../services/submissionReading';
import { sameScreenshotVerdicts, screenshotsOfReading, startTimestampOf } from '../../services/submissionScreenshots';
import {
  checkClassAttachments,
  isAppleDoubleFile,
  isProofExportFilename,
  isProofFile,
  isSubmissionSourceEntry,
  normalizeProofLanguage,
  submissionSeverity,
  type SubmissionReport,
} from '@typedcode/shared';
import type { SubmissionInput } from '@typedcode/verifier';
import type { FileStatus } from '../Sidebar';
import type { TabStatus } from '../TabBar';

export type { FolderReadState } from '../../services/folderSubmission';

/** 隠し file input を開いて 1 ファイルを返す (キャンセルは null)。 */
function pickFile(accept: string): Promise<File | null> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = accept;
    input.style.display = 'none';
    let settled = false;
    const done = (f: File | null): void => {
      if (settled) return;
      settled = true;
      input.remove();
      resolve(f);
    };
    input.addEventListener('change', () => done(input.files?.[0] ?? null));
    // キャンセル検出 (フォーカス復帰時に change が来なければ null)
    window.addEventListener('focus', () => setTimeout(() => done(null), 300), { once: true });
    document.body.appendChild(input);
    input.click();
  });
}

/** proof として読めたか (#292)。読めなければ、タブ / 行に出すエラー文言を持つ。 */
type ProofReading = { ok: true; proofData: ProofFile } | { ok: false; error: string };

/** rawData を proof として読む。JSON 破損と proof 構造なしを区別したエラー文言にする (#292)。 */
function readProof(filename: string, rawData: string): ProofReading {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawData);
  } catch {
    // JSON.parse の例外は原文 (答案) の断片を文言に含むので、console に渡さない (#1337)
    console.error(`[FileController] The proof is not valid JSON (${rawData.length} chars)`);
    return { ok: false, error: t('errors.jsonParseError', { filename }) };
  }
  if (!isProofFile(parsed)) return { ok: false, error: t('errors.proofNotAProof', { filename }) };
  return { ok: true, proofData: parsed as unknown as ProofFile };
}

/** `proof` の欄を持つ JSON か (切り替え前の JSON の見分け方。証明として読めるかは問わない) */
function claimsProof(text: string): boolean {
  try {
    return Boolean((JSON.parse(text) as { proof?: unknown } | null)?.proof);
  } catch {
    return false;
  }
}

/** verifier が証明として読めたファイルの proof (表示の材料。読めなければ undefined)。エラーは出さない */
function readProofQuietly(rawData: string): ProofFile | undefined {
  try {
    const parsed: unknown = JSON.parse(rawData);
    return isProofFile(parsed) ? (parsed as unknown as ProofFile) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * コンテナ (ZIP・フォルダ) が渡した入力。proof の中身からは決まらないので、外部更新で同じタブを取り込み直すときは
 * これを使い回し、proof 由来の状態だけを取り直す (#695)。フォルダの照合を付け直したら、ここも書き換える (#1281)
 */
interface ImportInput {
  /** 取り込んだときのファイル名 (照合の path・エラー文言・キューの filename) */
  filename: string;
  folderId?: string;
  screenshots?: VerifyScreenshot[];
  /** コンテナが渡した記録開始時刻。無ければ proof から計算する */
  startTimestamp?: number;
  /** 授業の教材の照合の材料 (#1258) */
  classSubmission?: VerifyTabState['classSubmission'];
}

/**
 * proof タブの状態のうち、取り込んだ proof (と取り込みの入力) から決まるもの一式。
 * 初回取り込みも外部更新もこれで組み立てる (#695)。一部だけ差し替えると、表示する本文と
 * 検証した証明が別物になる (古い proofData と新しい検証結果が混ざる)。
 */
function proofSnapshot(input: ImportInput, reading: ProofReading): Omit<VerifyTabState, 'id' | 'filename'> {
  const reset = {
    progress: 0,
    progressDetails: undefined,
    verificationResult: null,
    examManifest: undefined,
    sealedExamPackage: undefined,
    associatedSourceMismatch: undefined,
    classSubmission: input.classSubmission,
    classMaterials: undefined,
    classPackage: undefined,
  };
  if (!reading.ok) {
    return {
      ...reset,
      language: 'unknown',
      status: 'error',
      proofData: null,
      error: reading.error,
      screenshots: undefined,
      startTimestamp: undefined,
    };
  }
  const { proofData } = reading;
  return {
    ...reset,
    // proof.json は攻撃者が組み立てられる入力。自己申告の language をそのまま状態に入れると
    // 表示層の className に届く (#248)。取り込み口で allowlist に落とす。
    language: normalizeProofLanguage(proofData.language),
    status: 'pending',
    proofData,
    error: undefined,
    screenshots: input.screenshots,
    startTimestamp: input.startTimestamp || computeStartTimestamp(proofData),
  };
}

/** 提出物の材料にする中身。照合はバイト厳密なので、BOM を落とさない生バイトを使う (#293)。画像はタブと同じ Blob */
function submissionContentOf(fileData: ParsedFileData): Uint8Array | Blob {
  return fileData.rawBytes ?? fileData.imageBlob ?? new TextEncoder().encode(fileData.rawData);
}

/** コンテナが記録開始時刻を渡さなかったとき、export 時刻から最後のイベントの経過時間を引いて求める。 */
function computeStartTimestamp(proofData: ProofFile): number | undefined {
  const events = proofData.proof?.events;
  if (!proofData.metadata?.timestamp || !(events?.length > 0)) return undefined;
  const totalTime = events[events.length - 1]?.timestamp ?? 0;
  return new Date(proofData.metadata.timestamp).getTime() - totalTime;
}

/**
 * 提出物 (ZIP・JSON 単体・フォルダのファイルの一覧) を読む関数 (#1264 / #1281)。本番は Worker が読み (`VerificationQueue.readSubmission`)、読めた提出物を Worker が
 * 持つ (`id` が `SubmissionRef.id` になる)。`id` が無ければ Worker は提出物を持たず、proof は `rawData` で検証する
 */
export type SubmissionReader = (
  input: SubmissionInput,
  format: SubmissionFormat
) => Promise<{ id?: string; reading: SubmissionReading }>;

/** 既定の読み込み: メインスレッドで同じ関数 (`readSubmissionInput`) を呼ぶ。Worker の無い組み立て (テスト) 用 */
const readInProcess: SubmissionReader = async (input, format) => ({
  reading: (await readSubmissionInput(input, { format })).reading,
});

/** 提出物として読む形式 (拡張子で決める。切り替え前の Web と verify-cli と同じ)。どちらでもなければ null */
function submissionFormatOf(filename: string): 'zip' | 'json' | null {
  if (filename.endsWith('.zip')) return 'zip';
  if (filename.endsWith('.json')) return 'json';
  return null;
}

function basenameOf(path: string): string {
  return path.split('/').pop() ?? path;
}

/** 読めなかった proof の行の文言。verifier の理由 (`invalid-json` / `not-a-proof`) で分ける (#292) */
function unreadableProof(filename: string, code: 'invalid-json' | 'not-a-proof'): ProofReading {
  return {
    ok: false,
    error: t(code === 'invalid-json' ? 'errors.jsonParseError' : 'errors.proofNotAProof', { filename }),
  };
}

/** ZIP の行 (この下に、ZIP の中のフォルダとファイルの行を並べる) */
export interface ZipRow {
  folderId: string;
  /** フォルダの中の ZIP の行のパス (`a/sub.zip` なら `a/sub`)。中の行・タブのパスはこの下になる。ZIP をそのまま開いたら空 */
  path: string;
}

/** 読めたフォルダの中の ZIP。`importInto` か `discard` を 1 回だけ呼ぶ (呼ばないと Worker が提出物を持ち続ける) */
export interface OpenedZip {
  /** 一覧に出せないときの理由 (壊れた ZIP・空の ZIP) */
  error?: string;
  /** ZIP の行の下に、ZIP をそのまま開いたときと同じ取り込みをする。await を挟まない */
  importInto(row: ZipRow): void;
  /** 使わずに手放す */
  discard(): void;
}

/** proof の行の取り込み方 */
interface ProofImport {
  /** 読み方が決まっていれば (verifier が読めないと決めたファイル)。無ければ `rawData` を読む */
  reading?: ProofReading;
  submission?: SubmissionRef;
}

/** 同梱ソースの照合の結果をタブに付ける材料。`content` は proof の自己申告 (未検証) */
interface ReportProof {
  tabId: string;
  path: string;
  content: unknown;
}
interface ReportSource {
  tabId: string;
  path: string;
  text: string;
}

/** proof の無い提出物の照合 (対になる相手が無いので、ソースには何も付けない) */
const NO_PROOF_REPORT: SubmissionReport = { pairs: [], orphanSources: [], sourceCount: 0 };

/** ZIP の読み込みの結果のうち、一覧に出すもの。出すものが無ければ、その理由 */
type ZipListing =
  { ok: true; reading: SubmissionReading; files: SubmissionReadingFile[] } | { ok: false; error: string };

/** 証明が 1 件も無い ZIP も、表示するファイル (同梱ソースなど) があれば平文タブとして開ける */
function listZip(reading: SubmissionReading): ZipListing {
  if (reading.status === 'unreadable' && reading.code !== 'no-proof') {
    return { ok: false, error: t('errors.zipLoadFailed', { message: reading.message }) };
  }
  // macOS が足す AppleDouble は平文として並べない (画像は名前で選ばれるので、中身では見ない。切り替え前と同じ)
  const files = reading.files.filter((f) => isImageFile(basenameOf(f.path)) || !isAppleDoubleFile(f.path, f.bytes));
  if (reading.status === 'unreadable' && files.length === 0) return { ok: false, error: t('errors.zipEmpty') };
  return { ok: true, reading, files };
}

export interface FileControllerDependencies {
  fileProcessor: FileProcessor;
  tabManager: VerifyTabManager;
  uiState: UIStateManager;
  /**
   * `remove` は外部更新で取り込み直すとき、旧 proof の検証を止めるのに使う (#695)。`endSubmission` は Worker が読んだ提出物の
   * proof をすべて渡し終えたときに呼ぶ (Worker が提出物を手放せるように。#1264)
   */
  verificationQueue: Pick<
    VerificationQueue,
    'enqueue' | 'remove' | 'reverifyWithManifest' | 'reverifyWithSealedExamPackage' | 'endSubmission'
  >;
  /** 提出物 (ZIP・JSON 単体・フォルダのファイルの一覧) を読む。既定はメインスレッドで読む (#1264) */
  readSubmission?: SubmissionReader;
  sidebar: Sidebar;
  statusBar: StatusBarUI;
  generateId: () => string;
  onStatusBarUpdate?: () => void;
  /** 開いているタブの見た目を更新する (照合結果が後から付いたとき用。タブが開いていなければ何もしない) */
  tabBar?: { hasTab(id: string): boolean; updateTabStatus(id: string, status: TabStatus, progress?: number): void };
  /**
   * 検証済みの proof タブに提出物の照合結果が付いた / 変わったときの通知。status の出所は
   * VerificationController なので、再計算はそちらに任せる (ここで status を導出し直さない)。
   */
  onSubmissionChange?: (tabId: string) => void;
  /** 外部更新でタブを取り込み直したときの通知 (表示中なら描き直す。#695) */
  onFileReplaced?: (tabId: string) => void;
  /** 授業の教材の照合の結果がタブに付いたときの通知 (表示中なら描き直す。#1258) */
  onClassMaterialsChange?: (tabId: string) => void;
}

export class FileController {
  private deps: FileControllerDependencies;

  /** 開いたフォルダ (ルートの行の ID) -> 提出物の材料と、最後に付けた照合 (#1281) */
  private folders: Map<string, FolderSubmission> = new Map();

  /** タブ ID -> 取り込み時のコンテナ由来の入力。外部更新 (`replaceFile`) で使い回す (#695) */
  private importInputs: Map<string, ImportInput> = new Map();

  constructor(deps: FileControllerDependencies) {
    this.deps = deps;
  }

  /**
   * 試験モード (ADR-0006): 当該タブの exam proof に問題パッケージ (.tcexam / exam-package@2) を読み込み、
   * 完全束縛検証 (署名/復号/内容) を含めて再検証する。grader 用。
   */
  async loadExamManifestForTab(tabId: string): Promise<void> {
    const tab = this.deps.tabManager.getTab(tabId);
    if (!tab?.proofData?.exam) return;

    const file = await pickFile('.tcexam,application/json');
    if (!file) return;

    let input: ExamPackageInput;
    try {
      input = readExamPackageText(await file.text());
    } catch {
      this.deps.statusBar.setError(t('errors.examInvalidPackage'));
      return;
    }
    if (!input.ok) {
      // #223: 「壊れている」と「この検証器より新しい / もう対応しない形式」を出し分ける
      this.deps.statusBar.setError(t(input.errorKey));
      return;
    }

    // タブを再検証状態にして、問題パッケージ付きで再検証する。形式 (従来の .tcexam / exam-package@2) は中身で分けてあり、
    // タブにはどちらか片方だけを残す (#941)。キューは完了した proof を手放しているので、タブの持つ proof を渡す (#331)。
    const reset = { status: 'pending', progress: 0, verificationResult: null } as const;
    if (input.format === 'tcexam') {
      this.deps.tabManager.updateTab(tabId, { ...reset, examManifest: input.manifest, sealedExamPackage: undefined });
      this.deps.verificationQueue.reverifyWithManifest(tabId, input.manifest, tab.proofData);
    } else {
      this.deps.tabManager.updateTab(tabId, { ...reset, examManifest: undefined, sealedExamPackage: input.json });
      this.deps.verificationQueue.reverifyWithSealedExamPackage(tabId, input.json, tab.proofData);
    }
  }

  /**
   * 授業の教材の照合 (ADR-0715 / #1258): 配布物の原本 (.tcclass) を読み込み、当該タブと同じ提出物の proof すべてを照合する
   * (verify-cli の `--class-package` と同じ関数・同じ材料)。grader 用。
   *
   * 結果はタブに付けるだけで、再検証もせず、status も信頼度も変えない。原本が読めなければ、前の結果を残してエラーを出す
   */
  async loadClassPackageForTab(tabId: string): Promise<void> {
    if (!this.deps.tabManager.getTab(tabId)?.classSubmission) return;

    const file = await pickFile('.tcclass,application/json');
    if (!file) return;

    let input: ReturnType<typeof readClassPackageText>;
    try {
      input = readClassPackageText(await file.text());
    } catch {
      this.deps.statusBar.setError(t('errors.classInvalidPackage'));
      return;
    }
    if (!input.ok) {
      this.deps.statusBar.setError(t(input.errorKey));
      return;
    }

    // 選んでいる間に一覧から外れていれば何もしない
    const attachments = this.deps.tabManager.getTab(tabId)?.classSubmission?.attachments;
    if (!attachments) return;
    const tabs = this.deps.tabManager
      .getAllTabs()
      .filter((tab) => tab.proofData && tab.classSubmission?.attachments === attachments);
    const checks = checkClassAttachments({
      proofs: tabs.map((tab) => ({ path: tab.classSubmission?.path, proof: tab.proofData })),
      attachments,
      classPackage: input.classPackage,
    });
    checks.forEach((check, i) => {
      const { id } = tabs[i]!;
      this.deps.tabManager.updateTab(id, { classMaterials: check, classPackage: input.classPackage });
      this.deps.onClassMaterialsChange?.(id);
    });
  }

  /**
   * ファイルを処理
   */
  async processFile(file: File): Promise<void> {
    try {
      // ZIP と JSON 単体は verifier で 1 回だけ読み、その結果で一覧・タブ・検証を組む (#1264)
      const format = submissionFormatOf(file.name);
      if (format) {
        // JSON 単体は切り替え前と同じくテキストとして読む (UTF-8 の復号で BOM を落とす)。verifier にはその符号化を渡す
        const text = format === 'json' ? await file.text() : undefined;
        const bytes = text === undefined ? new Uint8Array(await file.arrayBuffer()) : new TextEncoder().encode(text);
        const { id, reading } = await (this.deps.readSubmission ?? readInProcess)(bytes, format);
        this.deps.sidebar.batch(() => this.importReading(file, format, bytes, reading, id));
        return;
      }

      const result = await this.deps.fileProcessor.process(file);

      if (!result.success) {
        this.deps.statusBar.setError(result.error || t('errors.fileReadError'));
        return;
      }

      // 読み終えた中身を 1 件ずつ足すたびに一覧全体を描き直さない (#1079)。行・状態はその場で登録し、
      // 描画だけを照合の後の 1 回にまとめる
      this.deps.sidebar.batch(() => this.importProcessed(result));
    } catch (error) {
      console.error('Error processing file:', error);
      this.deps.statusBar.setError(`${t('errors.fileReadError')}: ${file.name}`);
    }
  }

  /**
   * Worker が読んだ提出物 (ZIP・JSON 単体) を一覧・タブ・検証に登録する (#1264)。proof の行と読めない proof の行は verifier の
   * 読み方 (`reading.proofs` / `reading.unreadable`) で決め、同梱ソースの照合は verifier の結果 (`reading.report`) を付ける
   */
  private importReading(
    file: File,
    format: SubmissionFormat,
    bytes: Uint8Array,
    reading: SubmissionReading,
    submissionId: string | undefined
  ): void {
    try {
      if (format === 'json') this.importJsonReading(file, bytes, reading, submissionId);
      else this.importZipReading(file, reading, submissionId);
    } finally {
      // Worker が持つ提出物の proof は、ここで全部キューに渡した (途中で投げても、渡した分が済めば手放させる)
      if (submissionId !== undefined) this.deps.verificationQueue.endSubmission(submissionId);
    }
  }

  /**
   * JSON 単体。証明として読めなければ、証明の名前か、`proof` の欄を持てば error の行 (#292・#702。verifier は JSON 単体に
   * `typingProofHash` も求めるので、切り替え前は検証して失敗にしていた JSON も error に残す)。そうでなければ通常の JSON の平文タブ
   */
  private importJsonReading(
    file: File,
    bytes: Uint8Array,
    reading: SubmissionReading,
    submissionId: string | undefined
  ): void {
    const text = new TextDecoder('utf-8').decode(bytes);
    if (reading.status === 'readable') {
      const submission = submissionId === undefined ? undefined : { id: submissionId, index: 0 };
      const classSubmission = { attachments: reading.classAttachments };
      this.addProof({ filename: file.name, classSubmission }, text, undefined, { submission });
      return;
    }
    if (reading.code !== 'invalid-json' && reading.code !== 'not-a-proof') {
      this.deps.statusBar.setError(t('errors.fileLoadFailed', { message: reading.message }));
      return;
    }
    if (isProofExportFilename(file.name) || claimsProof(text)) {
      this.addProof({ filename: file.name }, text, undefined, {
        reading: unreadableProof(file.name, reading.code),
      });
    } else {
      this.addPlaintextFile({ filename: file.name, type: 'plaintext', language: 'json', rawData: text });
    }
  }

  /**
   * フォルダ (FSA) の中の ZIP を読む (#1399)。ZIP をそのまま開いたときと同じ読み込みと取り込みで、違うのは行の置き場だけ。
   * 読み取りの例外 (Worker の障害) は投げる
   */
  async openZip(bytes: Uint8Array): Promise<OpenedZip> {
    const { id, reading } = await (this.deps.readSubmission ?? readInProcess)(bytes, 'zip');
    const discard = (): void => {
      if (id !== undefined) this.deps.verificationQueue.endSubmission(id);
    };
    const listing = listZip(reading);
    if (!listing.ok) return { error: listing.error, importInto: discard, discard };
    return {
      importInto: (row) => {
        try {
          this.importZipListing(listing, row, id);
        } finally {
          discard();
        }
      },
      discard,
    };
  }

  /**
   * ZIP。ルートのフォルダの下に、提出物のファイルのフォルダ階層・proof の行 (ZIP の順)・表示するファイルの行 (ZIP の順) を作る
   */
  private importZipReading(file: File, reading: SubmissionReading, submissionId: string | undefined): void {
    const listing = listZip(reading);
    if (!listing.ok) {
      this.deps.statusBar.setError(listing.error);
      return;
    }
    this.importZipListing(listing, { folderId: this.createFolderForZip(file.name), path: '' }, submissionId);
  }

  /** 読めた ZIP の中身を、ZIP の行 (`row`) の下に登録する。フォルダの中の ZIP (#1399) もここを通る */
  private importZipListing(
    { reading, files }: Extract<ZipListing, { ok: true }>,
    row: ZipRow,
    submissionId: string | undefined
  ): void {
    const folderMap = this.createZipFolders(row, reading.paths);
    const folderOf = (path: string): string => {
      const parentPath = path.split('/').slice(0, -1).join('/');
      return folderMap.get(parentPath) ?? row.folderId;
    };
    const rowPathOf = (path: string): string => (row.path === '' ? path : `${row.path}/${path}`);
    const decoder = new TextDecoder('utf-8');
    const textOf = new Map(
      files.filter((f) => !isImageFile(basenameOf(f.path))).map((f) => [f.path, decoder.decode(f.bytes)])
    );

    const readable = reading.status === 'readable' ? reading : undefined;
    const proofIndex = new Map((readable?.proofs ?? []).map((proof, index) => [proof.path!, index]));
    const unreadableCode = new Map((readable?.unreadable ?? []).map((u) => [u.path, u.code]));

    // スクリーンショットは verifier の照合を表示の形にしたもの。提出物の全 proof のタブに同じ一覧を渡す
    const screenshots = readable ? screenshotsOfReading(readable, textOf.get(SCREENSHOT_MANIFEST_PATH)) : [];

    // 記録開始時刻は ZIP の順で最初の proof から求める
    const firstProof = reading.paths.find((path) => proofIndex.has(path));
    const firstReading = firstProof === undefined ? undefined : readProofQuietly(textOf.get(firstProof) ?? '');
    const startTimestamp = firstReading ? computeStartTimestamp(firstReading) : undefined;

    // パス1: proof の行 (読めない proof も error の行として残す。#292)。キューに渡すのはここ
    const proofTabs = new Map<string, { tabId: string; content: unknown }>();
    for (const path of reading.paths) {
      const index = proofIndex.get(path);
      const code = unreadableCode.get(path);
      if (index === undefined && code === undefined) continue;
      const filename = basenameOf(path);
      const rawData = textOf.get(path) ?? '';
      const input: ImportInput = { filename, folderId: folderOf(path), screenshots, startTimestamp };
      // 授業の一覧 (#1258) は提出物で 1 つ。同じ配列を持つことが「同じ提出物の proof」の印になる
      if (readable) input.classSubmission = { path, attachments: readable.classAttachments };
      const tabId = this.addProof(input, rawData, rowPathOf(path), {
        ...(code === undefined ? {} : { reading: unreadableProof(filename, code) }),
        ...(index === undefined || submissionId === undefined ? {} : { submission: { id: submissionId, index } }),
      });
      if (index !== undefined) proofTabs.set(path, { tabId, content: readProofQuietly(rawData)?.content });
    }

    // パス2: 表示するファイル (画像・平文)
    const sources: ReportSource[] = [];
    for (const shown of files) {
      if (proofIndex.has(shown.path) || unreadableCode.has(shown.path)) continue;
      const folderId = folderOf(shown.path);
      const filename = basenameOf(shown.path);
      if (isImageFile(filename)) {
        this.addImageFile({ ...this.imageFileOf(shown), relativePath: rowPathOf(shown.path) }, folderId);
        continue;
      }
      const text = textOf.get(shown.path)!;
      const fileData = { ...this.plaintextFileOf(shown, text), relativePath: rowPathOf(shown.path) };
      const tabId = this.addPlaintextFile(fileData, folderId);
      if (isSubmissionSourceEntry(shown.path)) sources.push({ tabId, path: shown.path, text });
    }

    // 同梱ソースの照合 (verifier の結果) をタブに付ける
    if (readable?.report) {
      const proofs = readable.proofs.map(({ path }) => ({ path: path!, ...proofTabs.get(path!)! }));
      this.applySubmissionReport(readable.report, proofs, sources);
    }
  }

  /** 提出物のファイルの親のフォルダ階層の行を、ZIP の行の下に作る (ZIP の中のパス -> フォルダ ID)。親は ZIP の中のパスだけで引く (#836) */
  private createZipFolders(row: ZipRow, paths: readonly string[]): Map<string, string> {
    const folderMap = new Map<string, string>([['', row.folderId]]);
    const folderPaths = new Set<string>();
    for (const path of paths) {
      const parts = path.split('/');
      for (let i = 1; i < parts.length; i++) folderPaths.add(parts.slice(0, i).join('/'));
    }
    // フォルダパスをソート（親フォルダが先に処理されるように）
    for (const folderPath of [...folderPaths].sort((a, b) => a.localeCompare(b))) {
      this.addZipFolder(folderMap, row, folderPath);
    }
    return folderMap;
  }

  /**
   * ZIP の中のフォルダの行を 1 つ作る。screenshots フォルダは閉じる。ほかは、ZIP をそのまま開いたら深さ 1 まで、フォルダの中の
   * ZIP なら開いたフォルダから数えて深さ 2 までを開く
   */
  private addZipFolder(folderMap: Map<string, string>, row: ZipRow, folderPath: string): void {
    const folderId = this.deps.generateId();
    const folderName = basenameOf(folderPath);
    const parentPath = folderPath.split('/').slice(0, -1).join('/');
    const nested = row.path !== '';
    const path = nested ? `${row.path}/${folderPath}` : folderPath;
    const depth = path.split('/').length;

    // screenshotsフォルダはデフォルトで閉じた状態
    const isScreenshotsFolder = folderName === 'screenshots' || folderPath.startsWith('screenshots/');
    const expanded = isScreenshotsFolder ? false : depth <= (nested ? 2 : 1);

    this.deps.sidebar.addHierarchicalFolder({
      id: folderId,
      name: folderName,
      path,
      parentId: folderMap.get(parentPath) ?? row.folderId,
      expanded,
      depth,
      ...(nested ? { sourceType: 'zip' as const } : {}),
    });
    folderMap.set(folderPath, folderId);
  }

  /** 表示する画像のファイル */
  private imageFileOf(shown: SubmissionReadingFile): ParsedFileData {
    return {
      filename: basenameOf(shown.path),
      type: 'image',
      language: 'image',
      rawData: '',
      imageBlob: new Blob([shown.bytes as BlobPart]),
    };
  }

  /**
   * 表示する平文のファイル。JSON (manifest を含む) は通常の JSON (proof の行は verifier が決めた。ここに来るのは証明でないもの)。
   * 同梱ソースの候補は生のバイト列も残す (照合はバイト単位で、テキスト復号は BOM を落とす。#293)
   */
  private plaintextFileOf(shown: SubmissionReadingFile, text: string): ParsedFileData {
    const filename = basenameOf(shown.path);
    const language = filename.endsWith('.json') ? 'json' : getLanguageFromExtension(filename);
    return {
      filename,
      type: 'plaintext',
      language,
      rawData: text,
      ...(isSubmissionSourceEntry(shown.path) ? { rawBytes: shown.bytes } : {}),
    };
  }

  /**
   * 提出物として読まないファイル (ZIP・JSON 以外。平文) を一覧・タブに登録する。ZIP と JSON 単体は `importReading` が
   * 登録する (#1264)
   */
  private importProcessed(result: FileProcessResult): void {
    for (const fileData of result.files) this.addPlaintextFile(fileData);
  }

  /**
   * ZIP用フォルダを作成
   */
  private createFolderForZip(zipFilename: string): string {
    const folderId = this.deps.generateId();
    // ZIPファイル名から拡張子を除去してフォルダ名とする
    const folderName = uniqueName(zipFilename.replace(/\.zip$/i, ''), this.deps.sidebar.getRootFolderNames());

    this.deps.sidebar.addFolder({
      id: folderId,
      name: folderName,
      expanded: true, // デフォルトで展開
    });

    return folderId;
  }

  /**
   * プレーンテキストファイルを追加（読み取り専用）し、タブの ID を返す
   *
   * proof の有無・照合の結果によらず、ソースは常に平文タブとして開ける (#293)。
   */
  private addPlaintextFile(fileData: ParsedFileData, folderId?: string): string {
    const id = this.deps.generateId();
    const displayName = uniqueFileName(fileData.filename, this.deps.sidebar.getFileNamesIn(folderId));
    this.importInputs.set(id, { filename: fileData.filename, folderId });

    // Add to tab manager (plaintext file - no verification)
    this.deps.tabManager.addTab({
      id,
      filename: displayName,
      language: fileData.language,
      status: 'success',
      progress: 100,
      proofData: null,
      verificationResult: null,
      isPlaintext: true, // プレーンテキストフラグ
      plaintextContent: fileData.rawData,
    });

    // Add to sidebar (file list)
    this.deps.sidebar.addFile({
      id,
      filename: displayName,
      status: 'success',
      folderId,
      // FSA フォルダの監視が外部更新・削除をパスで引く (#695。無いと同梱ソースの更新が届かない)
      relativePath: fileData.relativePath,
      isProof: false, // プレーンテキストファイル
    });

    this.deps.onStatusBarUpdate?.();
    return id;
  }

  /**
   * 画像ファイルを追加（プレビュー表示用）し、タブの ID を返す
   */
  private addImageFile(fileData: ParsedFileData, folderId?: string): string {
    const id = this.deps.generateId();
    const displayName = uniqueFileName(fileData.filename, this.deps.sidebar.getFileNamesIn(folderId));
    this.importInputs.set(id, { filename: fileData.filename, folderId });

    // Add to tab manager (image file - no verification)
    this.deps.tabManager.addTab({
      id,
      filename: displayName,
      language: 'image',
      status: 'success', // 画像ファイルは常に「成功」状態
      progress: 100,
      proofData: null,
      verificationResult: null,
      isImage: true,
      imageBlob: fileData.imageBlob,
    });

    // Add to sidebar (file list)
    this.deps.sidebar.addFile({
      id,
      filename: displayName,
      status: 'success',
      folderId,
      relativePath: fileData.relativePath, // FSA フォルダの監視がパスで引く (#695)
      isProof: false,
      isImage: true, // 画像ファイル
    });

    this.deps.onStatusBarUpdate?.();
    return id;
  }

  /**
   * proof の行とタブを足し、読めればキューに渡す。タブの ID を返す
   *
   * proof として読めないファイルは黙って捨てず、error のタブ/行として残す (#292)。
   * 壊れた proof を消すと、そのタブが未検証のまま全体が通ったように見える。検証キューには載せない。
   */
  private addProof(
    input: ImportInput,
    rawData: string,
    relativePath: string | undefined,
    how: ProofImport = {}
  ): string {
    const { filename, folderId, screenshots, startTimestamp } = input;
    console.log('[FileController] addProof:', {
      filename,
      screenshotsCount: screenshots?.length ?? 0,
      startTimestamp,
    });

    const id = this.deps.generateId();
    // 表示名を生成（重複がある場合は番号を付ける）
    const displayName = uniqueFileName(filename, this.deps.sidebar.getFileNamesIn(folderId));
    this.importInputs.set(id, input);

    const reading = how.reading ?? readProof(filename, rawData);
    const snapshot = proofSnapshot(input, reading);

    this.deps.tabManager.addTab({ id, filename: displayName, ...snapshot });
    this.deps.sidebar.addFile({
      id,
      filename: displayName,
      status: snapshot.status as FileStatus,
      folderId, // フォルダに属する場合
      relativePath, // File System Access API用のパス
      isProof: true, // 検証用ファイル
    });

    this.deps.uiState.incrementTotal();
    if (reading.ok) {
      this.deps.verificationQueue.enqueue({
        id,
        filename,
        rawData,
        ...(how.submission ? { submission: how.submission } : {}),
      });
    } else {
      // 読めない proof は総数と完了数の両方に数える (handleError と同じ。片方だけだと進捗表示が終わらない)。
      this.deps.uiState.incrementCompleted();
      this.deps.statusBar.setError(reading.error);
    }

    this.deps.onStatusBarUpdate?.();
    return id;
  }

  /** 開いたフォルダ (`rootId` はルートの行) を 1 つの提出物として登録する (#1281) */
  registerFolder(rootId: string, readState: () => FolderReadState): void {
    this.folders.set(rootId, new FolderSubmission(readState));
  }

  /**
   * フォルダに直接あるファイルを、一覧・タブと提出物の材料に足す (#1281)。照合は `settleSubmission` が、ファイルが揃ってから行う。
   * proof には、最後に付けた画像の結論を渡しておく (まだ無ければ未検査。この proof を入れた照合がすぐ付け直す)
   */
  addFolderFile(rootId: string, fileData: ParsedFileData, folderId: string = rootId): void {
    const folder = this.folders.get(rootId);
    const path = fileData.relativePath ?? fileData.filename;
    let tabId: string;
    if (fileData.type === 'proof') {
      const { screenshots, startTimestamp } = folder ?? {};
      const input: ImportInput = { filename: fileData.filename, folderId, screenshots, startTimestamp };
      tabId = this.addProof(input, fileData.rawData, path);
    } else if (fileData.type === 'image') {
      tabId = this.addImageFile(fileData, folderId);
    } else {
      tabId = this.addPlaintextFile(fileData, folderId);
    }
    folder?.set(path, tabId, submissionContentOf(fileData));
  }

  /**
   * 外部更新 (FSA フォルダの監視) で変わったファイルを、同じタブ ID で取り込み直す (#695)。
   *
   * 初回取り込みと同じ関数 (`readProof` / `proofSnapshot`) で、表示状態・提出物の材料・検証の対象を新しい内容の
   * 1 スナップショットに揃える。コンテナ由来の入力 (フォルダ・スクリーンショット・記録開始時刻) は使い回す。照合は
   * `settleSubmission` が付け直す。
   *
   * タブの種類 (proof / 平文 / 画像) が変わる内容なら、何もせず false を返す (呼び出し側が足し直す)。同じタブに残すと、proof に
   * なったファイルが検証されないまま平文として並ぶ
   */
  replaceFile(tabId: string, fileData: ParsedFileData): boolean {
    const tab = this.deps.tabManager.getTab(tabId);
    if (!tab) return true;
    const kind = tab.isPlaintext ? 'plaintext' : tab.isImage ? 'image' : 'proof';
    if (kind !== fileData.type) return false;

    if (kind === 'plaintext') {
      this.deps.tabManager.updateTab(tabId, { plaintextContent: fileData.rawData });
    } else if (kind === 'image') {
      this.deps.tabManager.updateTab(tabId, { imageBlob: fileData.imageBlob });
    } else {
      this.replaceProof(tabId, fileData.rawData);
    }
    for (const folder of this.folders.values()) {
      const path = folder.pathOf(tabId);
      if (path !== undefined) folder.set(path, tabId, submissionContentOf(fileData));
    }

    this.deps.onFileReplaced?.(tabId);
    this.deps.onStatusBarUpdate?.();
    return true;
  }

  /** proof タブを新しい rawData で取り込み直す (`refusal` を渡すと、その理由で読めない proof にする)。旧 proof の検証は止め、遅れて届く旧結果は queue が捨てる。 */
  private replaceProof(tabId: string, rawData: string, refusal?: string): void {
    const input = this.importInputs.get(tabId);
    const previousStatus = this.deps.tabManager.getTab(tabId)?.status;
    if (!input || !previousStatus) return;
    this.deps.verificationQueue.remove(tabId);

    const reading: ProofReading =
      refusal === undefined ? readProof(input.filename, rawData) : { ok: false, error: refusal };
    const snapshot = proofSnapshot(input, reading);
    this.deps.tabManager.updateTab(tabId, snapshot);

    const status = snapshot.status as FileStatus;
    this.deps.sidebar.updateFileStatus(tabId, status, 0);
    if (this.deps.tabBar?.hasTab(tabId)) this.deps.tabBar.updateTabStatus(tabId, status as TabStatus, 0);

    // 「検証中 N/M」を合わせる。検証中だった旧 proof の完了は二度と来ない (TabController.forgetFile と同じ考え方)。
    const wasInFlight = previousStatus === 'pending' || previousStatus === 'verifying';
    if (reading.ok) {
      // 済んでいた proof を検証に回し直すなら、総数に 1 件足す (完了したときに済みへ数えられる)
      if (!wasInFlight) this.deps.uiState.incrementTotal();
      this.deps.verificationQueue.enqueue({ id: tabId, filename: input.filename, rawData });
    } else {
      // 検証中だった proof が読めなくなったら、検証の完了を待たずに済みへ数える
      if (wasInFlight) this.deps.uiState.incrementCompleted();
      this.deps.statusBar.setError(reading.error);
    }
  }

  /** 監視中のフォルダで変わったファイルのうち、一覧から外してあってタブが無いもの。照合の材料だけを差し替える */
  replaceUnlistedFile(rootId: string, fileData: ParsedFileData): void {
    const path = fileData.relativePath ?? fileData.filename;
    this.folders.get(rootId)?.setUnlisted(path, submissionContentOf(fileData));
  }

  /** 監視中のフォルダから消えたファイルを、照合の材料から外す */
  deleteFolderFile(rootId: string, path: string): void {
    this.folders.get(rootId)?.delete(path);
  }

  /** 一覧から外したフォルダの材料を手放す (開いたフォルダの行でなければ何もしない) */
  forgetFolder(folderId: string): void {
    this.folders.delete(folderId);
  }

  /**
   * 一覧から外されたファイルを同梱ソースの照合から外し、残りで照合し直す (#293)。
   * 外したファイルが相手だった proof / ソースの結論も、残りのファイルに合わせて変わる。
   */
  forgetSubmissionFiles(tabIds: readonly string[]): void {
    const gone = new Set(tabIds);
    for (const id of gone) this.importInputs.delete(id);
    for (const [rootId, folder] of this.folders) {
      if (!folder.unlist(gone)) continue;
      // 例外で止まった照合は、監視中のフォルダなら次の走査がやり直す
      this.settleSubmission(rootId).catch((error) => console.error('Error checking the folder again:', error));
    }
  }

  /**
   * フォルダに直接あるファイルを 1 つの提出物として読み、同梱ソースと画像の照合を付け直す (#293 / #1281)。読み込みと照合は、ZIP と
   * 同じく Worker が verifier で行う (`verifySubmission` と同じ値)。同じ走査の求めは 1 回にまとめる。
   *
   * 付け終えたら (付け直すものが無いときも) true、読み込みの途中・材料がまた変わったときは false を返す (最後に変えた側が
   * もう一度求める)。読み込みの例外 (Worker の障害) は投げ、前の結論を残す
   */
  settleSubmission(rootId: string): Promise<boolean> {
    const folder = this.folders.get(rootId);
    if (!folder) return Promise.resolve(true);
    folder.scheduled ??= Promise.resolve().then(() => {
      folder.scheduled = null;
      return this.startSettlement(folder);
    });
    return folder.scheduled;
  }

  private startSettlement(folder: FolderSubmission): Promise<boolean> {
    const { loading, complete } = folder.readState();
    if (loading) return Promise.resolve(false);
    if (folder.isSettled(complete)) return Promise.resolve(true);
    const { running, revision } = folder;
    if (running?.revision === revision && running.complete === complete) return running.done;
    const settlement: FolderSettlement = { revision, complete, done: Promise.resolve(false) };
    folder.running = settlement;
    settlement.done = this.readFolder(folder, settlement).finally(() => {
      if (folder.running === settlement) folder.running = null;
    });
    return settlement.done;
  }

  private async readFolder(folder: FolderSubmission, settlement: FolderSettlement): Promise<boolean> {
    const needsWhole = settlement.complete && folder.hasUnlisted;
    const listed = await this.readFolderFiles(folder, 'listed');
    const whole = needsWhole ? await this.readFolderFiles(folder, 'all') : listed;
    // 読んでいる間にファイルが変わった・画像が読めなくなった
    if (folder.running !== settlement || folder.revision !== settlement.revision) return false;
    this.applyFolderReading(folder, listed, settlement.complete ? whole : null);
    folder.markSettled(settlement);
    return true;
  }

  private async readFolderFiles(folder: FolderSubmission, which: 'listed' | 'all'): Promise<SubmissionReading> {
    const read = this.deps.readSubmission ?? readInProcess;
    const { id, reading } = await read(await folder.contents(which), 'files');
    // proof は 1 件ずつ送って検証する (フォルダは監視で変わるので、Worker に提出物を持たせ続けない)。結論は同じ
    if (id !== undefined) this.deps.verificationQueue.endSubmission(id);
    return reading;
  }

  /**
   * 読んだ提出物の照合を、フォルダのタブに付ける。`reading` は一覧にあるファイル (同梱ソースの照合)、`whole` はフォルダにある
   * ファイルすべて (画像の照合と授業の一覧。読めていないファイルがあって結論を付けられなければ null)
   */
  private applyFolderReading(
    folder: FolderSubmission,
    reading: SubmissionReading,
    whole: SubmissionReading | null
  ): void {
    if (reading.status === 'unreadable' && reading.code !== 'no-proof') {
      this.refuseFolder(folder, reading.message);
      return;
    }
    if (folder.refused) this.acceptFolder(folder);

    const readable = reading.status === 'readable' ? reading : null;
    const tabAt = (path: string | undefined): VerifyTabState | undefined => {
      const tabId = path === undefined ? undefined : folder.tabIdOf(path);
      return tabId === undefined ? undefined : (this.deps.tabManager.getTab(tabId) ?? undefined);
    };
    const proofs = (readable?.proofs ?? []).map(({ path }): ReportProof => {
      const tab = tabAt(path);
      return { tabId: tab?.id ?? '', path: path ?? '', content: tab?.proofData?.content };
    });
    this.applySubmissionReport(readable?.report ?? NO_PROOF_REPORT, proofs, this.folderSources(folder));
    if (whole?.status !== 'readable') return;

    const manifestText = whole.files.map((file) => new TextDecoder('utf-8').decode(file.bytes))[0];
    this.applyFolderScreenshots(folder, screenshotsOfReading(whole, manifestText), manifestText);
    // 同じ一覧なら、前の配列を使い続ける (読み込んだ原本との照合の結果を消さない。#1258)
    if (JSON.stringify(folder.classAttachments) !== JSON.stringify(whole.classAttachments)) {
      folder.classAttachments = whole.classAttachments;
    }
    for (const { path, tabId } of proofs) this.applyContainerInput(folder, tabId, path);
  }

  private applyFolderScreenshots(
    folder: FolderSubmission,
    screenshots: VerifyScreenshot[],
    manifestText: string | undefined
  ): void {
    const startTimestamp = startTimestampOf(screenshots, manifestText);
    const changed =
      folder.screenshotsStale ||
      folder.startTimestamp !== startTimestamp ||
      !folder.screenshots ||
      !sameScreenshotVerdicts(folder.screenshots, screenshots);
    folder.screenshotsStale = false;
    if (!changed) return;
    folder.screenshots = screenshots;
    folder.startTimestamp = startTimestamp;
  }

  /**
   * 提出物から決まる入力 (画像の結論・記録開始時刻・授業の一覧) を、proof のタブに付ける。どれも proof 自体の検証とは独立なので、
   * 検証はやり直さず、status だけを付け直す
   */
  private applyContainerInput(folder: FolderSubmission, tabId: string, path: string): void {
    const tab = this.deps.tabManager.getTab(tabId);
    const input = this.importInputs.get(tabId);
    if (!tab?.proofData || !input) return;
    const { screenshots, startTimestamp, classAttachments = [] } = folder;
    const updates: Partial<VerifyTabState> = {};
    if (tab.screenshots !== screenshots) {
      updates.screenshots = screenshots;
      updates.startTimestamp = startTimestamp || computeStartTimestamp(tab.proofData);
    }
    if (tab.classSubmission?.attachments !== classAttachments) {
      updates.classSubmission = { path, attachments: classAttachments };
      updates.classMaterials = undefined;
      updates.classPackage = undefined;
    }
    if (Object.keys(updates).length === 0) return;
    const classSubmission = updates.classSubmission ?? tab.classSubmission;
    this.importInputs.set(tabId, { ...input, screenshots, startTimestamp, classSubmission });
    this.deps.tabManager.updateTab(tabId, updates);
    this.deps.onSubmissionChange?.(tabId);
    this.deps.onFileReplaced?.(tabId);
  }

  /** 同梱ソースの候補のタブ */
  private folderSources(folder: FolderSubmission): ReportSource[] {
    return folder.entries().flatMap(({ path, tabId }) => {
      const text = this.deps.tabManager.getTab(tabId)?.plaintextContent;
      return text !== undefined && isSubmissionSourceEntry(path) ? [{ tabId, path, text }] : [];
    });
  }

  /**
   * 上限 (ファイルの数・合計の大きさ) を超えたフォルダ。同じ中身の ZIP と同じく提出物として受け付けず、proof は理由を付けた error に
   * する (照合していない proof を、通ったように見せない)
   */
  private refuseFolder(folder: FolderSubmission, message: string): void {
    folder.refused = true;
    folder.screenshots = undefined;
    folder.startTimestamp = undefined;
    folder.classAttachments = undefined;
    this.applySubmissionReport(NO_PROOF_REPORT, [], this.folderSources(folder));
    const reason = t('errors.folderLoadFailed', { message });
    this.replaceFolderProofs(folder, () => ({ rawData: '', refusal: reason }));
    this.deps.statusBar.setError(reason);
  }

  /** 上限の内に戻ったフォルダの proof を取り込み直す */
  private acceptFolder(folder: FolderSubmission): void {
    folder.refused = false;
    this.replaceFolderProofs(folder, (path) => ({ rawData: folder.textAt(path) }));
  }

  private replaceFolderProofs(
    folder: FolderSubmission,
    contentOf: (path: string) => { rawData: string; refusal?: string }
  ): void {
    for (const { path, tabId } of folder.entries()) {
      const tab = this.deps.tabManager.getTab(tabId);
      if (!tab || tab.isPlaintext || tab.isImage) continue;
      const input = this.importInputs.get(tabId);
      if (input) this.importInputs.set(tabId, { filename: input.filename, folderId: input.folderId });
      const { rawData, refusal } = contentOf(path);
      this.replaceProof(tabId, rawData, refusal);
      this.deps.onFileReplaced?.(tabId);
    }
  }

  /**
   * 同梱ソースの照合の結果 (verifier の `report`。`proofs` と同じ順の pairs) をタブ / サイドバーに付ける。ZIP もフォルダもこれを
   * 通る (#1264 / #1281)。何度呼んでも同じ結果になる (毎回、状態を付け直す)
   *
   * - 不一致 / 対応が曖昧: proof タブと同梱ソースのタブを error にする。整合性 (integrity) のバッジは変えない
   * - ソース欠落 / 孤立ソース: warning
   */
  private applySubmissionReport(
    report: SubmissionReport,
    proofs: readonly ReportProof[],
    sources: readonly ReportSource[]
  ): void {
    // 付け直しなので、まず全ソースタブを既定 (success・不一致表示なし) に戻す。
    const sourceUpdates = new Map<string, Partial<VerifyTabState>>();
    for (const source of sources) {
      sourceUpdates.set(source.tabId, {
        status: 'success',
        hasContentMismatch: false,
        diffResult: undefined,
        associatedProofContent: undefined,
      });
    }
    const sourceByPath = new Map(sources.map((s) => [s.path, s]));

    report.pairs.forEach((pair, i) => {
      const proof = proofs[i]!;
      const severity = submissionSeverity(report, pair);
      let info: ContentMismatchInfo | undefined;

      if (pair.status !== 'match') {
        let additions = 0;
        let deletions = 0;
        const source = pair.expectedSource === undefined ? undefined : sourceByPath.get(pair.expectedSource);
        if (pair.status === 'mismatch' && source && typeof proof.content === 'string') {
          // 行単位の差分は表示用 (結論には使わない)。バイト単位で違うのに行は同じ (CRLF・BOM) こともある。
          const diff = DiffService.compare(source.text, proof.content);
          additions = diff.stats.additions;
          deletions = diff.stats.deletions;
          sourceUpdates.set(source.tabId, {
            status: 'error',
            hasContentMismatch: true,
            diffResult: diff,
            associatedProofContent: proof.content,
          });
        }
        info = {
          // 提出物のパスはフォルダを含む。表示はフォルダの中の名前 (タブ・行と同じ)
          filename: basenameOf(pair.expectedSource ?? proof.path),
          additions,
          deletions,
          kind: pair.status,
          severity: severity === 'failure' ? 'error' : 'warning',
        };
      }

      const before = this.deps.tabManager.getTab(proof.tabId)?.associatedSourceMismatch;
      this.deps.tabManager.updateTab(proof.tabId, { associatedSourceMismatch: info });
      // 検証が先に終わっていたら、status を付け直す (出所は VerificationController)
      if (JSON.stringify(before) !== JSON.stringify(info)) this.deps.onSubmissionChange?.(proof.tabId);
    });

    // どの proof の期待名にも当たらないソースは warning (exit code 相当のものではない)
    for (const orphan of report.orphanSources) {
      const source = sourceByPath.get(orphan);
      if (source) sourceUpdates.set(source.tabId, { status: 'warning' });
    }

    for (const [tabId, updates] of sourceUpdates) {
      this.deps.tabManager.updateTab(tabId, updates);
      const status = updates.status as FileStatus;
      this.deps.sidebar.updateFileStatus(tabId, status);
      if (this.deps.tabBar?.hasTab(tabId)) this.deps.tabBar.updateTabStatus(tabId, status as TabStatus);
    }
    // 集約に出るのは proof だけ。proof が無いのに描き直すと、直前の知らせ (ファイルを足した等) を消してしまう
    if (proofs.length > 0) this.deps.onStatusBarUpdate?.();
  }
}
