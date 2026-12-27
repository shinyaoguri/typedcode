/**
 * OS から落とされたファイルとフォルダを読む (#1509)。フォルダは中まで読み、`.` で始まるもの (`.DS_Store`・`.git` など) は飛ばす
 * (教材フォルダの一覧と同じ)。
 *
 * `DataTransfer` の中身は `drop` のイベントの中でしか取り出せないので、`readDroppedFiles` は await の前に入口を取り出す。
 */

export interface DroppedFile {
  /** 落とした先のフォルダからの相対パス */
  readonly path: string;
  readonly content: Uint8Array;
}

export async function readDroppedFiles(data: DataTransfer): Promise<DroppedFile[]> {
  const entries = [...data.items].flatMap((item) => (item.kind === 'file' ? [item.webkitGetAsEntry?.() ?? null] : []));
  const loose = [...data.files];
  // スクリプトで作った DataTransfer には入口が無いので、ファイルとして読む
  const sources = entries.map((entry, i) => entry ?? loose[i]).filter((source) => source !== undefined);
  return (await Promise.all(sources.map((source) => read(source, '')))).flat();
}

async function read(source: FileSystemEntry | File, folder: string): Promise<DroppedFile[]> {
  if (source.name.startsWith('.')) return [];
  const path = `${folder}${source.name}`;
  if (source instanceof File) return [{ path, content: new Uint8Array(await source.arrayBuffer()) }];
  if (source.isFile) {
    const file = await new Promise<File>((resolve, reject) => (source as FileSystemFileEntry).file(resolve, reject));
    return [{ path, content: new Uint8Array(await file.arrayBuffer()) }];
  }
  const children = await readAll((source as FileSystemDirectoryEntry).createReader());
  return (await Promise.all(children.map((child) => read(child, `${path}/`)))).flat();
}

/** `readEntries` は 1 回に 100 件までしか返さないので、空になるまで呼ぶ */
async function readAll(reader: FileSystemDirectoryReader): Promise<FileSystemEntry[]> {
  const all: FileSystemEntry[] = [];
  for (;;) {
    const batch = await new Promise<FileSystemEntry[]>((resolve, reject) => reader.readEntries(resolve, reject));
    if (batch.length === 0) return all;
    all.push(...batch);
  }
}
