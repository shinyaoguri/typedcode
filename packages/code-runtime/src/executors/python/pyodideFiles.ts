/**
 * Pyodide の本体 (`pyodideLibrary.ts` の 5 ファイル) を、親 (editor・author の画面) が自分の配信物から読む (#1499)。
 *
 * runner の中からは読まない。WebKit では、opaque origin の iframe の中で CSP の `'self'` が配信元に一致するのは文書の
 * `<script src>` だけで、文書の `fetch` も、Blob の Worker の `importScripts` と `fetch` も止まる (実測)。親はふつうの origin
 * なので読める。読んだ中身は `init` に付けて runner へ渡す (PythonExecutor.ts)。
 */

import { pyodideDir } from '../../deliveryPaths.js';
import { PYODIDE_VERSION } from '../../origins.js';
import { PYODIDE_FILE_NAMES, type PyodideFiles } from './pyodideLibrary.js';

type FetchFile = (url: string, init: { signal: AbortSignal }) => Promise<Response>;

/** 5 ファイルを並行に読む。1 つでも読めなければ、ファイル名と理由を付けて投げる (残りの取得は呼び出し側が `signal` でやめる) */
export async function loadPyodideFiles(
  signal: AbortSignal,
  fetchFile: FetchFile = (url, init) => fetch(url, init)
): Promise<PyodideFiles> {
  const entries = await Promise.all(
    PYODIDE_FILE_NAMES.map(async (name) => {
      try {
        const response = await fetchFile(`/${pyodideDir(PYODIDE_VERSION)}/${name}`, { signal });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return [name, await response.arrayBuffer()] as const;
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        throw new Error(`Failed to load ${name}: ${reason}`, { cause: error });
      }
    })
  );
  return Object.fromEntries(entries) as PyodideFiles;
}
