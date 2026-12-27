/**
 * Pyodide の本体を親の画面が読む取得 (#1499)。`fetch` だけを偽物に差し替える。
 */

import { describe, expect, it } from 'vitest';
import { pyodideDir } from '../../../deliveryPaths.js';
import { PYODIDE_VERSION } from '../../../origins.js';
import { loadPyodideFiles } from '../pyodideFiles.js';
import { PYODIDE_FILE_NAMES } from '../pyodideLibrary.js';

const nameOf = (url: unknown) => String(url).split('/').at(-1);

describe('loadPyodideFiles', () => {
  it('reads every Pyodide file at once from the versioned directory of the same origin', async () => {
    const urls: string[] = [];
    const { signal } = new AbortController();
    const loading = loadPyodideFiles(signal, async (url, init) => {
      expect(init?.signal).toBe(signal);
      urls.push(String(url));
      return new Response(`body of ${nameOf(url)}`);
    });
    expect(urls).toEqual(PYODIDE_FILE_NAMES.map((name) => `/${pyodideDir(PYODIDE_VERSION)}/${name}`));

    const files = Object.entries(await loading).map(([name, body]) => [name, new TextDecoder().decode(body)]);
    expect(files).toEqual(PYODIDE_FILE_NAMES.map((name) => [name, `body of ${name}`]));
  });

  it.each<[string, () => Promise<Response>, string]>([
    ['is missing', async () => new Response('', { status: 404 }), 'HTTP 404'],
    ['cannot be reached', () => Promise.reject(new TypeError('Failed to fetch')), 'Failed to fetch'],
  ])('names the file and the reason when one %s', async (_, respond, reason) => {
    const loading = loadPyodideFiles(new AbortController().signal, async (url) =>
      nameOf(url) === 'pyodide.asm.wasm' ? respond() : new Response('ok')
    );
    await expect(loading).rejects.toThrow(`Failed to load pyodide.asm.wasm: ${reason}`);
  });
});
