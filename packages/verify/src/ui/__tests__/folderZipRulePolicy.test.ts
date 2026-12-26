import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * フォルダ内のファイルを ZIP と見なす規則は `folderScreenshotLoader.isZipInFolder` 1 つ (#834)。
 * 開くときに取り込む ZIP と、監視中の追加・変更・削除で取り込み直す ZIP が別々の式で決まると、片方だけが取り込む
 * ファイルが出る。`FolderController` に拡張子の直書きを戻させない。
 */
const CONTROLLER = join(dirname(fileURLToPath(import.meta.url)), '../controllers/FolderController.ts');

describe('ZIP rule in the folder controller (#834)', () => {
  it('decides whether a folder file is a ZIP only through isZipInFolder', () => {
    const offenders = readFileSync(CONTROLLER, 'utf8')
      .split('\n')
      .flatMap((line, i) => (/\.endsWith\(\s*['"]\.zip['"]/i.test(line) ? [`FolderController.ts:${i + 1}`] : []));

    expect(offenders).toEqual([]);
  });
});
