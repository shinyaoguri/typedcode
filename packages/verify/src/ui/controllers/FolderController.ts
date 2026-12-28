/**
 * FolderController - フォルダ同期を担当するコントローラー
 */
import { isAppleDoubleFile } from '@typedcode/shared';
import { FileSystemAccessService } from '../../services/FileSystemAccessService';
import { FolderSyncManager } from '../../services/FolderSyncManager';
import { isZipInFolder } from '../../services/fileUtils';
import type { FileProcessor, ParsedFileData } from '../../services/FileProcessor';
import type { FolderReadState, OpenedZip } from './FileController';
import type { Sidebar } from '../Sidebar';
import type { StatusBarUI } from '../StatusBarUI';
import type { FSAccessFileEntry, HierarchicalFolder, ReadDirectoryResult } from '../../types';
import { t } from '../../i18n/index';

/** フォルダの screenshots/ 配下の画像か (画像タブとして並べる。それ以外は FileProcessor で読む) */
function isScreenshotImage(path: string): boolean {
  return path.startsWith('screenshots/') && /\.(png|jpg|jpeg|gif|webp|bmp)$/i.test(path);
}

/** screenshots/ 配下の画像を、画像タブ用の ParsedFileData にする。 */
async function readScreenshotImage(fileEntry: FSAccessFileEntry): Promise<ParsedFileData> {
  const file = await fileEntry.handle.getFile();
  return {
    filename: fileEntry.name,
    type: 'image',
    language: 'image',
    rawData: '',
    relativePath: fileEntry.path,
    imageBlob: new Blob([await file.arrayBuffer()], { type: file.type }),
  };
}

/**
 * 読めていないと画像の照合を確定できないファイルか (#703 / #773)。`screenshots/` 配下 (画像・manifest) と、チェーン側の
 * 画像ハッシュの材料になる proof 候補 (`*.json`)。フォルダの中の ZIP は別の提出物なので含めない (#1399)
 */
function affectsScreenshotCheck(path: string): boolean {
  return path.startsWith('screenshots/') || path.toLowerCase().endsWith('.json');
}

/** 読み込みに失敗した監視の変更 (#773)。次に監視の走査が成功した回にやり直す */
interface FailedChange {
  entry: FSAccessFileEntry;
  /** 追加 (まだタブが無い) か変更 (タブを取り込み直す) か */
  kind: 'added' | 'modified';
  error: unknown;
}

/**
 * 監視の変更の読み込み 1 本 (#787)。同じパスの読み込みが重なったら、最後に始めたものだけが結果を反映する
 */
interface ChangeLoad {
  kind: FailedChange['kind'];
  /** この読み込みがまだそのパスの最新か (読み終えた後・タブや一覧を書き換える直前に見る) */
  isCurrent: () => boolean;
}

/** 開いたフォルダ 1 つの読み込みの状況。フォルダを開くたびに作り直す (前のフォルダの読み込みの結果は捨てる) */
interface FolderReads {
  /** フォルダを開いている途中 (全ファイルをまだ読み終えていない) */
  opening: boolean;
  /** 開いたときに読めずに一覧から飛ばしたファイルがある。次に走査が最後まで読めた回に、追加として入る (#773) */
  skipped: boolean;
  /**
   * 読み込みに失敗した変更 (パス → 変更)。監視は変更を通知済みとして記録するので、ここで覚えて次に走査が成功した
   * 回にやり直す (#773)。やり直しが成功したら消し、その間に消えたファイルはやり直さない (削除の通知で消す)
   */
  failed: Map<string, FailedChange>;
  /**
   * 走っている変更の読み込み (パス → 最後に始めた読み込み。#787)。同じパスの通知・やり直しは直列ではないので、
   * 先に始めた読み込み (古い内容) が後から終わっても結果を捨てる。読み込みが終わったら消し、削除の通知・フォルダを
   * 開き直すときにも消す (走っている読み込みは捨てられる)
   */
  loads: Map<string, ChangeLoad>;
}

function newFolderReads(): FolderReads {
  return { opening: false, skipped: false, failed: new Map(), loads: new Map() };
}

/** 照合してよいか (`FileController.settleSubmission` が見る) */
function readStateOf({ opening, skipped, failed, loads }: FolderReads): FolderReadState {
  return {
    loading: opening || [...loads.keys()].some((path) => !isZipInFolder(path)),
    complete: !skipped && ![...failed.keys()].some(affectsScreenshotCheck),
  };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export interface FolderControllerDependencies {
  fileProcessor: FileProcessor;
  sidebar: Sidebar;
  statusBar: StatusBarUI;
  generateId: () => string;
  /**
   * 開いたフォルダ (`rootId` はルートの行) を 1 つの提出物として登録する。`readState` は、その時点の読み込みの状況を答える
   */
  registerFolder: (rootId: string, readState: () => FolderReadState) => void;
  /** フォルダに直接あるファイルを、一覧・タブと提出物の材料に足す */
  addFolderFile: (rootId: string, fileData: ParsedFileData, folderId?: string) => void;
  /**
   * 外部で変更されたファイルを、同じタブ ID で取り込み直す (#695)。タブの種類 (proof / 平文) が変わる内容なら何もせず
   * false を返す (足し直す)
   */
  replaceFile: (tabId: string, fileData: ParsedFileData) => boolean;
  /** 外部で変更されたファイルのうち、一覧から外してあってタブが無いもの。照合の材料だけを差し替える */
  replaceUnlistedFile: (rootId: string, fileData: ParsedFileData) => void;
  /** フォルダから消えたファイルを、照合の材料から外す (タブは `onFileRemove` が外す) */
  deleteFolderFile: (rootId: string, path: string) => void;
  /** フォルダの中の ZIP を、ZIP をそのまま開いたときと同じ読み方で読む (#1399) */
  openZip: (bytes: Uint8Array) => Promise<OpenedZip>;
  /**
   * 揃ったファイルを 1 つの提出物として読み、同梱ソースと画像の照合を付け直す (#293 / #1281)。読み込みの途中なら何もせず
   * false を返す。読み込みそのものの例外 (Worker の障害) は投げる
   */
  settleSubmission: (rootId: string) => Promise<boolean>;
  /**
   * ステータスバーを今の状態で出し直す。`message` は操作の知らせ (フォルダを開いた等) で、集約 (data-proof-*) を
   * 出せるときは集約が優先される (#683。メッセージで集約を消すと、出し直す契機が来ないことがある)
   */
  onStatusBarUpdate?: (message?: string) => void;
  onFileRemove?: (id: string) => void;
}

export class FolderController {
  private deps: FolderControllerDependencies;
  private fsAccessService: FileSystemAccessService;
  private syncManager: FolderSyncManager;
  private watchedRootFolderId: string | null = null;
  /** 監視の走査が失敗し続けている間 true。失敗の表示は失敗に入った回だけ出す (#699) */
  private syncFailing = false;
  /** 変更の読み込みが失敗し続けている間 true。失敗の表示は失敗に入った回だけ出す (#699 と同じ流儀) */
  private changeLoadFailing = false;
  /** 提出物の照合が例外で止まったままなら、そのエラー。失敗の表示は失敗に入った回だけ出す (#699 と同じ流儀) */
  private settleError: unknown = null;
  /** 監視中のフォルダの読み込みの状況 */
  private reads = newFolderReads();
  /** 走っている変更の読み込みと照合 (`whenSettled` が待つ) */
  private running = new Set<Promise<unknown>>();
  /**
   * フォルダ内の ZIP (FSA パス) → その ZIP の行の ID (#785)。ZIP のタブは ZIP の行 (`sub.zip` なら `sub`) の下にあり ZIP 自体の
   * パスでは引けないので、ZIP が変わった・消えたときはここから引く (パスの接頭辞では引かない。`sub.zip` と `sub2.zip`、
   * 同名の実フォルダを取り違える)。タブはサイドバーで ZIP の行をスコープにして引く。タブのパスは同じ階層の実フォルダ
   * (`sub/`) や別の ZIP (`sub/inner.zip` の `sub/inner/…`) のパスと重なりうる (#836 / #974)
   */
  private zipFolders = new Map<string, string>();

  constructor(deps: FolderControllerDependencies) {
    this.deps = deps;

    // Initialize File System Access API
    this.fsAccessService = new FileSystemAccessService({
      onPermissionDenied: (error) => {
        this.deps.statusBar.setError(`${t('errors.accessDenied')}: ${error.message}`);
      },
    });

    this.syncManager = new FolderSyncManager({
      onFileAdded: (file) => this.handleExternalFileAdded(file),
      onFileModified: (file) => this.handleExternalFileModified(file),
      onFileDeleted: (path) => this.handleExternalFileDeleted(path),
      onFolderAdded: (path, name) => this.handleExternalFolderAdded(path, name),
      onFolderDeleted: (path) => this.handleExternalFolderDeleted(path),
      onSyncComplete: () => this.handleSyncComplete(),
      onSyncError: (error) => this.handleSyncError(error),
    });
  }

  /**
   * File System Access API がサポートされているか
   */
  isSupported(): boolean {
    return FileSystemAccessService.isSupported();
  }

  /**
   * フォルダ選択ダイアログを開く
   */
  async openFolderDialog(): Promise<void> {
    if (!this.isSupported()) {
      this.showUnsupportedBrowserDialog();
      return;
    }

    const handle = await this.fsAccessService.showDirectoryPicker();
    if (!handle) return;
    await this.openFolder(handle);
  }

  /**
   * 選んだフォルダを読み込み、監視を始める
   */
  async openFolder(handle: FileSystemDirectoryHandle): Promise<void> {
    // 既存の監視を停止
    this.syncManager.stopWatching();
    this.syncFailing = false;
    // 前のフォルダの読み込みが遅れて終わっても、こちらに当てない
    this.reads.loads.clear();
    this.reads = newFolderReads();
    this.changeLoadFailing = false;
    this.settleError = null;
    this.zipFolders.clear();

    // ディレクトリを読み取り。まず個々のファイルの読み取りの失敗も失敗にする strict で読む (#773)。読めない
    // ファイルがあれば、それを飛ばした一覧で開く (読めないファイル 1 つでフォルダごと開けなくしない)。飛ばした
    // ファイルは監視の基準 (= この一覧。#734) に無いので、次に監視の走査が成功した回に追加として入る
    const strictListing = await this.fsAccessService.readDirectoryRecursive(handle, '', { strict: true });
    const result = strictListing.success ? strictListing : await this.fsAccessService.readDirectoryRecursive(handle);
    if (!result.success) {
      this.deps.statusBar.setError(result.error ?? t('errors.folderReadError'));
      return;
    }
    const listingError = strictListing.success ? null : new Error(strictListing.error ?? 'folder read failed');
    this.reads.skipped = listingError !== null;

    // 行・ファイルを 1 件ずつ足すたびに一覧全体を描き直さない (#1079)。行・状態はその場で登録するので、読み込みの
    // 途中に届いた検証の完了もそのまま最後の描画に出る。読み込みの await をまたぐので finally で閉じる
    const endBatch = this.deps.sidebar.beginBatch();
    try {
      await this.importFolderListing(handle, result);
    } finally {
      endBatch();
    }

    // 監視を開始
    await this.syncManager.startWatching(handle, 3000, result);

    // 読めなかったものがあれば、開いた知らせの代わりに失敗を出す (次に監視の走査が成功した回にやり直す)
    this.changeLoadFailing = this.reads.failed.size > 0;
    const readError = listingError ?? this.reads.failed.values().next().value?.error ?? this.settleError;
    if (readError) this.showReadFailure(readError);
    else this.notify(`${t('messages.folderOpened')}: ${result.rootName}`);
  }

  /** 開いたフォルダの一覧から、ルート・サブフォルダの行とファイルを足し、同梱ソースを照合する */
  private async importFolderListing(handle: FileSystemDirectoryHandle, result: ReadDirectoryResult): Promise<void> {
    // ルートフォルダを作成
    const rootFolderId = this.deps.generateId();
    const rootFolder: HierarchicalFolder = {
      id: rootFolderId,
      name: result.rootName,
      path: '',
      parentId: null,
      expanded: true,
      depth: 0,
      sourceType: 'fsaccess',
      directoryHandle: handle,
    };

    this.deps.sidebar.addHierarchicalFolder(rootFolder);
    this.watchedRootFolderId = rootFolderId;
    const reads = this.reads;
    this.deps.registerFolder(rootFolderId, () => readStateOf(reads));

    // サブフォルダを追加（screenshotsフォルダも含める）
    const folderMap = new Map<string, string>(); // path -> folderId
    folderMap.set('', rootFolderId);

    // フォルダをソートしてから追加（親フォルダが先に処理されるように）
    const sortedFolders = result.folders.sort((a, b) => a.path.localeCompare(b.path));

    for (const folder of sortedFolders) {
      const folderId = this.deps.generateId();
      const parentPath = folder.path.split('/').slice(0, -1).join('/');
      const parentId = folderMap.get(parentPath) ?? rootFolderId;
      const depth = folder.path.split('/').length;

      // screenshotsフォルダはデフォルトで閉じた状態
      const isScreenshotsFolder = folder.name === 'screenshots' || folder.path.startsWith('screenshots/');
      const expanded = isScreenshotsFolder ? false : depth <= 1;

      const hierarchicalFolder: HierarchicalFolder = {
        id: folderId,
        name: folder.name,
        path: folder.path,
        parentId,
        expanded,
        depth,
        sourceType: 'fsaccess',
        directoryHandle: folder.handle,
      };

      this.deps.sidebar.addHierarchicalFolder(hierarchicalFolder);
      folderMap.set(folder.path, folderId);
    }

    // 照合は、全ファイルを読み終えてから 1 回 (途中で照合すると、まだ読んでいないソース・画像が「欠落」に見える)
    reads.opening = true;
    for (const fileEntry of result.files) {
      await this.processFileFromHandle(fileEntry, folderMap);
    }
    reads.opening = false;
    await this.settle();
  }

  /** フォルダの読み取りに失敗して、変更を反映していないことを知らせる */
  private showReadFailure(error: unknown): void {
    this.deps.statusBar.setError(`${t('errors.folderSyncFailed')}: ${errorMessage(error)}`);
  }

  /**
   * 読み取りの失敗の表示を消して、通常の表示に戻す。監視の走査・変わったファイルの読み込み・提出物の照合は
   * 1 つの表示を共有し、失敗に入った回だけ出すので、どれかが失敗したままなら消さない (消すと二度と見えない。#1241)。
   * 失敗の状態を解いた側が、自分のフラグを下ろしてから呼ぶ
   */
  private clearReadFailure(): void {
    if (this.syncFailing || this.reads.skipped || this.changeLoadFailing || this.settleError) return;
    this.deps.onStatusBarUpdate?.();
  }

  /**
   * 揃ったファイルで提出物の照合を付け直す (#1281)。読み込みの途中なら何もしない (最後に読み終えた読み込みがもう一度呼ぶ)。
   * 例外で止まったら前の結論を保ち、次に走査が成功した回にやり直す
   */
  private settle(): Promise<void> {
    const rootId = this.watchedRootFolderId;
    if (rootId === null) return Promise.resolve();
    return this.track(this.settleFolder(rootId));
  }

  private async settleFolder(rootId: string): Promise<void> {
    try {
      const settled = await this.deps.settleSubmission(rootId);
      if (!settled || !this.settleError || this.watchedRootFolderId !== rootId) return;
      this.settleError = null;
      this.clearReadFailure();
    } catch (error) {
      console.error('Error checking the folder as a submission:', error);
      if (this.watchedRootFolderId !== rootId) return;
      if (!this.settleError) this.showReadFailure(error);
      this.settleError = error;
    }
  }

  private track<T>(promise: Promise<T>): Promise<T> {
    this.running.add(promise);
    const done = (): void => void this.running.delete(promise);
    promise.then(done, done);
    return promise;
  }

  /** 走っている変更の読み込みと照合がすべて終わるのを待つ */
  async whenSettled(): Promise<void> {
    while (this.running.size > 0) await Promise.allSettled([...this.running]);
  }

  /**
   * FileSystemFileHandle からファイルを処理
   */
  private async processFileFromHandle(fileEntry: FSAccessFileEntry, folderMap: Map<string, string>): Promise<void> {
    const parentPath = fileEntry.path.split('/').slice(0, -1).join('/');
    // 親の行が無ければ監視中のルートの下に入れる (監視中に足したファイルと同じ)。行の下に無いファイルはサイドバーが
    // ディスク上のパスで引けない (#968)
    const folderId = folderMap.get(parentPath) ?? this.watchedRootFolderId ?? undefined;
    try {
      await this.loadNewFile(fileEntry, folderId);
    } catch (error) {
      // 読めなかったファイルを黙って飛ばさない。監視で足されたファイルと同じく、次に走査が成功した回にやり直す (#773)
      console.error('Error processing file:', fileEntry.path, error);
      this.reads.failed.set(fileEntry.path, { entry: fileEntry, kind: 'added', error });
    }
  }

  /**
   * 新しいファイル (開いたときのファイル・監視中に足されたファイル) を読み込んでタブにする。読み取りに失敗したら
   * 投げる (呼び出し側がやり直しに回す。#773)。読み方は開いたときも監視中も同じ。`isCurrent` は監視の読み込みの
   * 世代 (#787): 読み終えたときに false なら、同じパスの新しい読み込みに譲って何も足さない。
   * 一覧に足したものがあれば true を返す (中身を見て除くファイルがある。#1238)
   */
  private async loadNewFile(
    fileEntry: FSAccessFileEntry,
    folderId: string | undefined,
    isCurrent: () => boolean = () => true
  ): Promise<boolean> {
    // screenshots フォルダ内の画像は、ファイル一覧に画像として追加する (クリックでプレビュー表示)。
    // manifest.json やその他のテキストファイルは通常処理 (FileProcessor に回すと平文で読まれる)
    if (isScreenshotImage(fileEntry.path)) {
      const image = await readScreenshotImage(fileEntry);
      if (!isCurrent()) return false;
      this.addToFolder(image, folderId);
      return true;
    }

    // ZIP は、フォルダの行の下に開く別の提出物 (#1399)
    if (isZipInFolder(fileEntry.name)) {
      const parentPath = fileEntry.path.split('/').slice(0, -1).join('/');
      return this.processZipWithinFolder(fileEntry, parentPath, folderId, isCurrent);
    }

    const result = await this.deps.fileProcessor.processFromHandle(fileEntry.handle, fileEntry.path);
    // JSON・平文の success: false は読み取りの失敗 (壊れた JSON は error の proof として success で返る。#702)
    if (!result.success) throw new Error(result.error ?? `cannot read ${fileEntry.path}`);
    // 読んでいる間に同じパスの新しい読み込みが始まった (#787。失敗は呼び出し側が世代を見て捨てる)
    if (!isCurrent()) return false;

    let listed = false;
    for (const fileData of result.files) {
      if (isAppleDoubleFile(fileEntry.path, fileData.rawData)) continue;
      listed = true;
      this.addToFolder(fileData, folderId);
    }
    return listed;
  }

  private addToFolder(fileData: ParsedFileData, folderId: string | undefined): void {
    if (this.watchedRootFolderId !== null) this.deps.addFolderFile(this.watchedRootFolderId, fileData, folderId);
  }

  /**
   * 監視の走査が読めなかった時の処理 (#699)
   *
   * FolderSyncManager はこの回の差分を確定していない (タブ・検証結果はそのまま)。利用者には
   * 「変更を反映していない」ことだけを知らせる。監視は 3 秒ごとなので、同じ失敗が続いても出し直さない
   * (setError は検証集約の表示と data-proof-* を上書きする)。
   */
  private handleSyncError(error: Error): void {
    console.error('Sync error:', error);
    if (this.syncFailing) return;
    this.syncFailing = true;
    this.deps.statusBar.setError(`${t('errors.folderSyncFailed')}: ${error.message}`);
  }

  /** 走査が最後まで読めた時の処理。失敗していたら、その状態を解く (#699) */
  private handleSyncComplete(): void {
    // 開いたときに飛ばしたファイルは、最後まで読めたこの走査が追加として通知した (#773)
    const recovered = this.syncFailing || this.reads.skipped;
    this.syncFailing = false;
    this.reads.skipped = false;
    // 読み込みに失敗した変更は、走査が成功したこの周期でやり直す (#773。変化の通知は 1 回しか来ない)
    this.retryFailedChanges();
    // 済んでいない照合もやり直す (済んでいれば何もしない)
    void this.settle();
    if (recovered) this.clearReadFailure();
  }

  /**
   * 外部でファイルが追加された時の処理
   */
  private async handleExternalFileAdded(file: FSAccessFileEntry): Promise<void> {
    // 新しい通知が優先する (覚えていた失敗はこの読み込みで置き換わる)
    this.reads.failed.delete(file.path);
    await this.loadChange(file, 'added');
  }

  /** 監視で足されたファイルを読み込む。読み取りに失敗したら投げる。知らせを出したら true を返す */
  private async loadAddedFile(file: FSAccessFileEntry, isCurrent: () => boolean): Promise<boolean> {
    const isZip = isZipInFolder(file.name);
    const listed = await this.loadNewFile(file, this.watchedFolderIdFor(file.path), isCurrent);
    // ZIP は importZipWithinFolder が知らせを済ませる
    if (isZip) return listed;
    // 一覧に何も足さなかったファイルは知らせない (#1238)。新しい読み込みに譲ったら、そちらが済ませる
    if (!listed || !isCurrent()) return false;
    this.notify(`${t('messages.fileAdded')}: ${file.name}`);
    return true;
  }

  /**
   * 監視で変わったファイルを読み込む。読み込みに失敗したら覚えておき、次に走査が成功した回にやり直す (#773)。
   * 監視は変更を通知済みとして記録するので、ここで落とすと二度と通知されず、タブが古い内容のまま残る
   */
  private loadChange(file: FSAccessFileEntry, kind: FailedChange['kind']): Promise<void> {
    return this.track(this.runChangeLoad(file, kind));
  }

  private async runChangeLoad(file: FSAccessFileEntry, kind: FailedChange['kind']): Promise<void> {
    const { failed, loads } = this.reads;
    // 同じパスの読み込みが重なったら、最後に始めたものだけが結果を反映する (#787)。古い読み込みは成功しても
    // 失敗しても何も確定しない (失敗として覚えない・失敗の表示を解かない)。新しい世代が正
    const load: ChangeLoad = { kind, isCurrent: () => loads.get(file.path) === load };
    loads.set(file.path, load);
    let notified: boolean;
    try {
      notified =
        kind === 'added'
          ? await this.loadAddedFile(file, load.isCurrent)
          : await this.loadModifiedFile(file, load.isCurrent);
    } catch (error) {
      console.error(`Error processing ${kind} file:`, file.path, error);
      // 同じパスの新しい読み込みに譲った・削除された・別のフォルダを開いた
      if (!load.isCurrent()) return;
      loads.delete(file.path);
      failed.set(file.path, { entry: file, kind, error });
      if (!this.changeLoadFailing) {
        this.changeLoadFailing = true;
        this.showReadFailure(error);
      }
      if (!isZipInFolder(file.name)) await this.settle();
      return;
    }
    if (!load.isCurrent()) return;
    loads.delete(file.path);
    this.settleFailedChanges(notified);
    // ZIP は別の提出物なので、フォルダの照合は変わらない (#1399)
    if (!isZipInFolder(file.name)) await this.settle();
  }

  /**
   * 読み込みに失敗した変更が無くなっていたら、失敗の状態を解く (次の失敗がまた表示される)。失敗の表示は、知らせを
   * 出したとき (`notified`) はそれが置き換えている。出していなければここで消す (#1238 / #1240)
   */
  private settleFailedChanges(notified: boolean): void {
    if (!this.changeLoadFailing || this.reads.failed.size > 0) return;
    this.changeLoadFailing = false;
    if (!notified) this.clearReadFailure();
  }

  /** 読み込みに失敗した変更をやり直す (監視の走査が成功したとき)。 */
  private retryFailedChanges(): void {
    const failed = [...this.reads.failed.values()];
    this.reads.failed.clear();
    for (const change of failed) void this.loadChange(change.entry, change.kind);
  }

  /**
   * 外部でファイルが変更された時の処理
   *
   * 同じタブ ID での取り込み直し (#695)。状態の組み立ては FileController (`replaceFile`) が初回取り込みと
   * 同じ関数で行う。ここで tabManager / 検証キューを直接触って状態を部分的に作り直さない (古い本文と
   * 新しい検証結果が混ざる)。
   */
  private async handleExternalFileModified(file: FSAccessFileEntry): Promise<void> {
    // 足されたときの読み込みに失敗した・まだ読み込み中のファイルはタブが無い。変更の通知でも追加として読み込む
    // (#773 / #787。読み込み中の追加はこの読み込みに譲って結果を捨てる)
    const added =
      this.reads.failed.get(file.path)?.kind === 'added' || this.reads.loads.get(file.path)?.kind === 'added';
    const kind = added ? 'added' : 'modified';
    this.reads.failed.delete(file.path);
    await this.loadChange(file, kind);
  }

  /** 監視で変わったファイルを読み込んで取り込み直す。読み取りに失敗したら投げる。知らせを出したら true を返す */
  private async loadModifiedFile(file: FSAccessFileEntry, isCurrent: () => boolean): Promise<boolean> {
    // ZIP は開いたときと同じ読み方で取り込み直す (古い配下は processZipWithinFolder が読み終えてから外す。#785)
    if (isZipInFolder(file.name)) return this.loadAddedFile(file, isCurrent);

    // 読み方は初回取り込み (loadNewFile) と同じ: screenshots/ の画像は Blob、それ以外は FileProcessor
    let fileData: ParsedFileData | undefined;
    if (isScreenshotImage(file.path)) {
      fileData = await readScreenshotImage(file);
    } else {
      const result = await this.deps.fileProcessor.processFromHandle(file.handle, file.path);
      if (!result.success) throw new Error(result.error ?? `cannot read ${file.path}`);
      fileData = result.files[0];
    }
    // 読んでいる間に同じパスの新しい読み込みが始まった・ファイルが消えた (#787)
    if (!fileData || !isCurrent()) return false;
    const existingFileId = this.watchedFileId(file.path);
    if (!existingFileId) {
      if (this.watchedRootFolderId !== null) this.deps.replaceUnlistedFile(this.watchedRootFolderId, fileData);
      return false;
    }

    if (!this.deps.replaceFile(existingFileId, fileData)) {
      this.deps.onFileRemove?.(existingFileId);
      this.addToFolder(fileData, this.watchedFolderIdFor(file.path));
    }
    this.notify(`${t('messages.fileUpdated')}: ${file.name}`);
    return true;
  }

  /**
   * 外部でファイルが削除された時の処理
   */
  private handleExternalFileDeleted(path: string): void {
    // 読み込みに失敗していた変更はやり直さない (削除として扱う。#773)。読み込み中の変更の結果も捨てる (#787)
    this.reads.failed.delete(path);
    this.reads.loads.delete(path);
    if (this.watchedRootFolderId !== null) this.deps.deleteFolderFile(this.watchedRootFolderId, path);
    const filename = path.split('/').pop() ?? path;
    // ZIP から開いたタブとフォルダ行は ZIP のパスでは引けない (#785)
    let removed = this.removeZipContents(path);
    const fileId = removed ? undefined : this.watchedFileId(path);
    if (fileId) {
      this.deps.onFileRemove?.(fileId);
      removed = true;
    }
    if (removed) this.notify(`${t('messages.fileDeleted')}: ${filename}`);
    this.settleFailedChanges(removed);
    void this.settle();
  }

  /** フォルダ内の ZIP から開いたタブとフォルダ行を外す (#785)。その ZIP から開いたものが無ければ false */
  private removeZipContents(zipPath: string): boolean {
    const folderId = this.zipFolders.get(zipPath);
    if (folderId === undefined) return false;
    this.zipFolders.delete(zipPath);
    for (const fileId of this.deps.sidebar.getFileIdsInFolderTree(folderId)) {
      this.deps.onFileRemove?.(fileId);
    }
    this.deps.sidebar.removeFolder(folderId);
    return true;
  }

  /**
   * 監視中のフォルダのファイル (FSA パス) のタブ。監視の通知はこれで引く。前に開いたフォルダ・フォルダ内の ZIP・
   * フォルダの外から入れたもののタブは、監視中のフォルダのルートの行をスコープにしないので返らない (#968 / #975)
   */
  private watchedFileId(path: string): string | undefined {
    return this.deps.sidebar.getFileIdByPath(this.watchedRootFolderId, path);
  }

  /** 監視中のフォルダのファイル (FSA パス) を入れるフォルダの行。親の行が無ければルート */
  private watchedFolderIdFor(path: string): string | undefined {
    const root = this.watchedRootFolderId;
    const parentPath = path.split('/').slice(0, -1).join('/');
    return this.deps.sidebar.getFolderIdByPath(root, parentPath) ?? root ?? undefined;
  }

  /**
   * 外部でフォルダが追加された時の処理
   */
  private handleExternalFolderAdded(path: string, name: string): void {
    const parentPath = path.split('/').slice(0, -1).join('/');
    const parentId =
      this.deps.sidebar.getFolderIdByPath(this.watchedRootFolderId, parentPath) ?? this.watchedRootFolderId;
    const depth = path.split('/').length;

    const folder: HierarchicalFolder = {
      id: this.deps.generateId(),
      name,
      path,
      parentId,
      expanded: false,
      depth,
      sourceType: 'fsaccess',
    };

    this.deps.sidebar.addHierarchicalFolder(folder);
    this.notify(`${t('messages.folderAdded')}: ${name}`);
  }

  /**
   * 外部でフォルダが削除された時の処理
   */
  private handleExternalFolderDeleted(path: string): void {
    this.deps.sidebar.removeFolderByPath(this.watchedRootFolderId, path);
    const folderName = path.split('/').pop() ?? path;
    this.notify(`${t('messages.folderDeleted')}: ${folderName}`);
  }

  /**
   * 操作の知らせを出す。集約を消さないよう、ステータスバーの表示はいつも onStatusBarUpdate に決めさせる (#683)
   */
  private notify(message: string): void {
    if (this.deps.onStatusBarUpdate) this.deps.onStatusBarUpdate(message);
    else this.deps.statusBar.setMessage(message);
  }

  /**
   * ブラウザ非対応ダイアログを表示
   */
  private showUnsupportedBrowserDialog(): void {
    const dialog = document.createElement('div');
    dialog.className = 'modal-overlay';
    dialog.innerHTML = `
      <div class="modal">
        <div class="modal-header">
          <i class="codicon codicon-warning" style="color: var(--warning-color);" aria-hidden="true"></i>
          <h3>${t('errors.browserNotSupported')}</h3>
        </div>
        <div class="modal-body">
          <p>${t('errors.browserNotSupportedDesc')}</p>
        </div>
        <div class="modal-footer">
          <button class="btn btn-primary" onclick="this.closest('.modal-overlay').remove()">
            ${t('common.close')}
          </button>
        </div>
      </div>
    `;
    document.body.appendChild(dialog);
  }

  /**
   * フォルダの中の ZIP を開く。中身の読み込みと取り込みは、ZIP をそのまま開いたときと同じ (`openZip`。#1399): その ZIP の中身
   * だけで判定し、フォルダのほかのファイルは使わない。一覧に足したら true (壊れた ZIP・新しい読み込みに譲ったときは false)
   */
  private async processZipWithinFolder(
    fileEntry: FSAccessFileEntry,
    parentPath: string,
    parentFolderId: string | undefined,
    isCurrent: () => boolean = () => true
  ): Promise<boolean> {
    // ZIP の読み取りの失敗は投げる (呼び出し側がやり直しに回す。#773)。中身が壊れた ZIP (下の error) は
    // 読み直しても変わらないので、やり直さない
    const file = await fileEntry.handle.getFile();
    const zip = await this.deps.openZip(new Uint8Array(await file.arrayBuffer()));
    // 読んでいる間に同じ ZIP の新しい読み込みが始まった (#787)。ここから先は await を挟まずに一覧を書き換える
    if (!isCurrent()) {
      zip.discard();
      return false;
    }

    // 行・ファイルを 1 件ずつ足すたびに一覧全体を描き直さない (#1079)。フォルダを開くときは openFolder の一括の入れ子
    return this.deps.sidebar.batch(() => this.importZipWithinFolder(fileEntry, parentPath, parentFolderId, zip));
  }

  /**
   * 読み終えたフォルダ内の ZIP の中身を、ZIP の行の下に足して知らせる (同じ ZIP から前に開いたものは外す)。await を
   * 挟まない。壊れた ZIP は何も足さずに false を返す
   */
  private importZipWithinFolder(
    fileEntry: FSAccessFileEntry,
    parentPath: string,
    parentFolderId: string | undefined,
    zip: OpenedZip
  ): boolean {
    // 同じ ZIP から前に開いたもの (監視で ZIP が変わった) は外してから取り込み直す (#785)。新しい ZIP が壊れていても
    // 古い提出物のタブは残さない
    this.removeZipContents(fileEntry.path);

    if (zip.error !== undefined) {
      console.error('[FolderController] Failed to process ZIP:', zip.error);
      zip.discard();
      return false;
    }

    // 行の名前は、ZIP のファイル名から拡張子を除いたもの
    const name = fileEntry.name.replace(/\.zip$/i, '');
    const path = parentPath ? `${parentPath}/${name}` : name;
    const folderId = this.deps.generateId();
    this.deps.sidebar.addHierarchicalFolder({
      id: folderId,
      name,
      path,
      parentId: parentFolderId ?? null,
      expanded: true,
      depth: path.split('/').length,
      sourceType: 'zip',
      zipPath: fileEntry.path,
    });
    this.zipFolders.set(fileEntry.path, folderId);
    zip.importInto({ folderId, path });
    this.notify(`${t('messages.folderOpened')}: ${name}`);
    return true;
  }

  /** フォルダ内の ZIP (FSA パス) から開いた行の ID。その ZIP から開いたものが無ければ undefined */
  getZipFolderId(zipPath: string): string | undefined {
    return this.zipFolders.get(zipPath);
  }

  /**
   * 監視中のルートフォルダIDを取得
   */
  getWatchedRootFolderId(): string | null {
    return this.watchedRootFolderId;
  }
}
