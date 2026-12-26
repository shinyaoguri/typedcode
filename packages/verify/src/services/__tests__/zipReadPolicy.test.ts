import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * ZIP エントリの展開を shared の予算付きリーダー (`readZipEntryBytes` / `readZipEntryText`) に
 * 一本化するための機械的な歯止め (#234)。
 *
 * JSZip の `entry.async(...)` は申告 uncompressedSize を無視して**実際のバイト**を最後まで
 * 展開するので、詐称 ZIP を直接食わせると採点者のブラウザが OOM する。文書ルール (#149) では
 * 直接呼び出しが 6 箇所まで再発したため、ここで検査する。
 */
/** 走査対象はこのパッケージの `src/` 全体 (cwd に依存しないようテストファイル位置から解決する)。 */
const SRC_ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..');
/** `import … from 'jszip'` / `import('jszip')` / `require('jszip')` */
const JSZIP_IMPORT = /(from|import|require)\s*\(?\s*['"]jszip['"]/;
/** shared の ZIP を読む関数。提出物を自分で組み立てるときに使う (エラーの文言を得る `loadZipWithinLimits` は別) */
const ZIP_READERS = /\b(readZipEntryBytes|readZipEntryText|ZipExtractionBudget|extract\w+FromZip)\b/;
const ASYNC_READ = /\.async\(\s*['"](string|text|blob|arraybuffer|uint8array|nodebuffer|base64)['"]/;

function collectSourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) {
      if (name === '__tests__' || name === 'node_modules') continue;
      out.push(...collectSourceFiles(full));
      continue;
    }
    if (name.endsWith('.ts')) out.push(full);
  }
  return out;
}

/** `pattern` に当たる行 (`ファイル:行番号`) */
function linesMatching(pattern: RegExp): string[] {
  return collectSourceFiles(SRC_ROOT).flatMap((file) =>
    readFileSync(file, 'utf8')
      .split('\n')
      .flatMap((line, i) => (pattern.test(line) ? [`${relative(SRC_ROOT, file)}:${i + 1}`] : []))
  );
}

describe('zip read policy (verify)', () => {
  it('never calls JSZip async readers directly outside the shared budget reader', () => {
    expect(linesMatching(ASYNC_READ)).toEqual([]);
  });

  // ZIP を開く経路は、そのまま開いてもフォルダの中でも、Worker が verifier で読む 1 本だけ (#1399)
  it('leaves reading the contents of a ZIP to the verifier', () => {
    expect({ imports: linesMatching(JSZIP_IMPORT), readers: linesMatching(ZIP_READERS) }).toEqual({
      imports: [],
      readers: [],
    });
  });
});
