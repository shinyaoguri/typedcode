/**
 * folderSubmission - 開いたフォルダ (FSA) に直接あるファイルを、1 つの提出物として持つ (#1281)。
 *
 * `verifySubmission` と同じ `readSubmission` に渡すための材料 (パスとバイト列) と、最後に付けた照合の結論を持つだけで、照合は
 * しない (Worker が verifier で出す。付けるのは `FileController`)。verifier の `SubmissionContainer` は書き換えられないので、
 * ファイルが変わった・一覧から外れたら、残った材料で読み直す。フォルダの中の ZIP は別の提出物なので入れない (#1399)。
 */

import type { SubmissionClassAttachments, SubmissionFile } from '@typedcode/verifier';
import type { VerifyScreenshot } from '../types.js';

/** フォルダの読み込みの状況 (`FolderController` が答える) */
export interface FolderReadState {
  /** 読み込みの途中か。途中なら照合しない (最後に読み終えた側がもう一度求める) */
  loading: boolean;
  /**
   * 画像の照合に使うファイル (画像・manifest・proof) がどれも読めているか。読めていない間は画像の結論を付けない: verifier には
   * 「読めなかった」が無く、画像の欠損・剥ぎ取りの疑いになってしまう (#773)
   */
  complete: boolean;
}

interface FolderFile {
  /** 一覧から外したファイルは null。フォルダにはあるので、画像の照合からは落とさない (`contents`) */
  tabId: string | null;
  /** タブと同じ中身。画像はタブと同じ Blob を持つ */
  content: Uint8Array | Blob;
}

/** 1 回の照合。始めたときの材料の版と、画像の結論まで付けるか */
export interface FolderSettlement {
  revision: number;
  complete: boolean;
  done: Promise<boolean>;
}

export class FolderSubmission {
  /** 提出物の中のパス (= フォルダの中の FSA パス) -> ファイル */
  private files = new Map<string, FolderFile>();
  /** 材料が変わるたびに増える */
  revision = 0;
  /** `screenshots/` の中が変わってから、画像の結論をまだ付け直していないか (結論が同じでも、表示する画像は変わる) */
  screenshotsStale = false;

  /** 最後に付けた画像の結論。まだ付けていなければ undefined (= 未検査) */
  screenshots: VerifyScreenshot[] | undefined;
  /** 画像の一覧 (manifest) から決めた記録開始時刻 */
  startTimestamp: number | undefined;
  /** 最後に付けた授業の一覧。同じ配列を持つことが「同じ提出物の proof」の印になる (#1258) */
  classAttachments: readonly SubmissionClassAttachments[] | undefined;
  /** 上限を超えて、提出物として受け付けていない */
  refused = false;

  /** 次の照合の予約 (同じ走査の通知をまとめる) */
  scheduled: Promise<boolean> | null = null;
  /** 走っている照合 */
  running: FolderSettlement | null = null;
  private settled: Pick<FolderSettlement, 'revision' | 'complete'> | null = null;

  constructor(readonly readState: () => FolderReadState) {}

  set(path: string, tabId: string, content: Uint8Array | Blob): void {
    this.files.set(path, { tabId, content });
    this.changed(path);
  }

  /** 一覧から外したファイル (タブは無いが、フォルダにはある) の中身が変わった */
  setUnlisted(path: string, content: Uint8Array | Blob): void {
    if (this.files.get(path)?.tabId !== null) return;
    this.files.set(path, { tabId: null, content });
    this.changed(path);
  }

  /** フォルダから消えたファイル */
  delete(path: string): void {
    if (this.files.delete(path)) this.changed(path);
  }

  /** 一覧から外れたタブのファイルを、同梱ソースの照合から外す。外したものがあれば true */
  unlist(gone: ReadonlySet<string>): boolean {
    let found = false;
    for (const file of this.files.values()) {
      if (file.tabId === null || !gone.has(file.tabId)) continue;
      file.tabId = null;
      found = true;
    }
    if (found) this.revision++;
    return found;
  }

  /** 一覧から外したファイルがあるか */
  get hasUnlisted(): boolean {
    return [...this.files.values()].some((file) => file.tabId === null);
  }

  pathOf(tabId: string): string | undefined {
    return [...this.files].find(([, file]) => file.tabId === tabId)?.[0];
  }

  tabIdOf(path: string): string | undefined {
    return this.files.get(path)?.tabId ?? undefined;
  }

  /** 一覧にあるファイルのパスとタブ ID (足した順) */
  entries(): Array<{ path: string; tabId: string }> {
    return [...this.files].flatMap(([path, { tabId }]) => (tabId === null ? [] : [{ path, tabId }]));
  }

  /** テキストのファイル (proof) の中身 */
  textAt(path: string): string {
    const content = this.files.get(path)?.content;
    return content instanceof Uint8Array ? new TextDecoder('utf-8').decode(content) : '';
  }

  /**
   * 提出物として読むファイルの一覧。`listed` は一覧にあるものだけ (同梱ソースの照合。外したファイルとは照合しない。#293)、
   * `all` はフォルダにあるものすべて (画像の照合。画像や proof を一覧から外しても、画像の欠損・改ざんの疑いにしない)
   */
  contents(which: 'listed' | 'all'): Promise<SubmissionFile[]> {
    const files = [...this.files].filter(([, { tabId }]) => which === 'all' || tabId !== null);
    return Promise.all(
      files.map(async ([path, { content }]) => ({
        path,
        bytes: content instanceof Uint8Array ? content : new Uint8Array(await content.arrayBuffer()),
      }))
    );
  }

  /** いまの材料の照合を付け終えているか。画像の結論を付けられるようになったら、もう一度照合する */
  isSettled(complete: boolean): boolean {
    return this.settled?.revision === this.revision && (this.settled.complete || !complete);
  }

  markSettled({ revision, complete }: FolderSettlement): void {
    this.settled = { revision, complete };
  }

  private changed(path: string): void {
    this.revision++;
    if (path.startsWith('screenshots/')) this.screenshotsStale = true;
  }
}
