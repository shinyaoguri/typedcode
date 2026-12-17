/**
 * ファイル選択ダイアログ (`#file-input`) の購読を 1 か所にまとめる。
 *
 * 以前は WelcomePanel と AppController が同じ change を二重に購読していて、先に走った側が
 * `value` を空にすることで後の側が空振りする、という順序依存で二重処理を免れていた。
 * 購読はここ (AppController から 1 回だけ呼ぶ) に限り、他の UI は `click()` で開くだけにする。
 * 単一購読は `ui/__tests__/fileInput.test.ts` が機械的に固定する。
 */

import type { Sidebar } from './Sidebar';

/**
 * change で選ばれたファイルを配列に写し取ってから `value` を空にし、`onFiles` に 1 回だけ渡す。
 * 写し取ってから空にするのは、`value = ''` で `input.files` が空の FileList に差し替わるため
 * (空にしないと同じファイルを選び直したとき change が発火しない)。
 */
export function bindFileInput(input: HTMLInputElement, onFiles: (files: File[]) => void): void {
  input.addEventListener('change', () => {
    const files = input.files ? Array.from(input.files) : [];
    input.value = '';
    if (files.length > 0) onFiles(files);
  });
}

/**
 * ファイルを選ばれた順に 1 件ずつ処理する (前のファイルの処理が終わってから次へ)。
 * 並列にすると ZIP 展開やフォルダ生成がサイドバー上で入り乱れる。
 */
export async function processFilesInOrder(
  files: Iterable<File>,
  process: (file: File) => Promise<void>
): Promise<void> {
  for (const file of files) {
    await process(file);
  }
}

/**
 * 選ぶ・落とすで一度に投入したファイルを、選ばれた順に取り込む (選択ダイアログ・案内パネルへのドロップ・
 * サイドバーへのドロップの共通の入口。#1089)。
 *
 * 取り込みの間はサイドバーの描き直しを溜め、全件を取り込み終えてから 1 回だけ描く。1 件ずつ描くと、
 * N 件の投入で行を延べ N(N+1)/2 行作る。行・状態はその場で登録されるので、途中で終わった検証の結果も
 * 最後の描画に出る。ZIP の取り込みが開く一括 (#1079) は、この一括の入れ子になる。
 * 取り込みは await をまたぐので、投げても一括を閉じるよう finally で閉じる。
 */
export async function importFilesInOrder(
  sidebar: Pick<Sidebar, 'beginBatch'>,
  files: Iterable<File>,
  process: (file: File) => Promise<void>
): Promise<void> {
  const endBatch = sidebar.beginBatch();
  try {
    await processFilesInOrder(files, process);
  } finally {
    endBatch();
  }
}
