#!/usr/bin/env node
/**
 * AGENTS.md の結合の大きさの検査 (#1279) — root から各 `AGENTS.md` のディレクトリまでの階層にある
 * `AGENTS.md` のバイト数の合計が、Codex の読み込み上限に達していないかを調べ、達していれば報告して exit 1 する。
 *
 * 背景: Codex は root から起動ディレクトリまでの `AGENTS.md` を結合して読み、既定では合計 32 KiB
 * (`project_doc_max_bytes` = 32,768 バイト) で読み込みを止める。超えると、そのパッケージの不変条件の
 * 途中で読み込みが止まる (#687)。#882 で収めた後に戻ったので、lint で止める (#1279)。
 * 上限は「達したら止まる」ので、合計が上限以上 (>=) を違反とする。
 *
 * 対象は git が追跡する `AGENTS.md` だけ (node_modules や worktree の中は拾わない)。
 * 組の計算 (computeCombinedSizes) は純関数。ファイル入出力と git は checkRepo / main に閉じる。
 *
 * 使い方:
 *   node scripts/check-agents-size.mjs            # スクリプトの親 (リポジトリルート) を調べる
 *   node scripts/check-agents-size.mjs <root>     # 別のルート (fixture など) を調べる
 */

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Codex の `project_doc_max_bytes` の既定値 (32 KiB)。この値に達した合計は読み切られない。 */
export const MAX_COMBINED_BYTES = 32 * 1024;

/**
 * 各 `AGENTS.md` について、root からそのディレクトリまでの階層にある `AGENTS.md` の並びと合計を出す (純関数)。
 *
 * @param {Record<string, number>} sizes  root からの相対パス (`/` 区切り、例 `packages/a/AGENTS.md`) → バイト数
 * @returns {{ file: string, chain: { path: string, bytes: number }[], total: number }[]}
 *   file は組の末端 (起動ディレクトリに当たる AGENTS.md)。chain は root 側から file まで。
 */
export function computeCombinedSizes(sizes) {
  const dirOf = (path) => (path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '');
  const result = [];
  for (const file of Object.keys(sizes).sort()) {
    const chain = [];
    // 祖先ディレクトリを root から順に辿り、AGENTS.md があるものを集める
    const parts = dirOf(file) === '' ? [] : dirOf(file).split('/');
    for (let depth = 0; depth <= parts.length; depth++) {
      const dir = parts.slice(0, depth).join('/');
      const path = dir === '' ? 'AGENTS.md' : `${dir}/AGENTS.md`;
      if (path in sizes) chain.push({ path, bytes: sizes[path] });
    }
    result.push({ file, chain, total: chain.reduce((sum, entry) => sum + entry.bytes, 0) });
  }
  return result;
}

/** git が追跡する `AGENTS.md` の相対パスを列挙する。 */
function listTrackedAgentsFiles(root) {
  const out = execFileSync('git', ['ls-files', '-z', '--', 'AGENTS.md', '**/AGENTS.md'], {
    cwd: root,
    encoding: 'utf8',
  });
  return out.split('\0').filter((path) => path !== '');
}

/**
 * ルート配下の `AGENTS.md` を検査し、上限に達した組の一覧を返す。
 *
 * @param {string} root
 * @param {string[]} [files]  対象の相対パス (省略時は git ls-files)
 * @returns {{ checked: number, over: ReturnType<typeof computeCombinedSizes> }}
 */
export function checkRepo(root, files = listTrackedAgentsFiles(root)) {
  const sizes = {};
  for (const path of files) sizes[path] = Buffer.byteLength(readFileSync(join(root, path)));
  const combined = computeCombinedSizes(sizes);
  return { checked: combined.length, over: combined.filter((entry) => entry.total >= MAX_COMBINED_BYTES) };
}

function main() {
  const root = resolve(process.argv[2] ?? join(dirname(fileURLToPath(import.meta.url)), '..'));
  const { checked, over } = checkRepo(root);
  if (over.length > 0) {
    for (const { chain, total } of over) {
      console.error(
        `${chain.map((entry) => `${entry.path} (${entry.bytes})`).join(' + ')} = ${total} バイト (上限 ${MAX_COMBINED_BYTES} 以上)`
      );
    }
    console.error(
      `check-agents-size: ${over.length} 組が Codex の読み込み上限 (${MAX_COMBINED_BYTES} バイト) に達している。詳細は packages/*/docs/ へ移し、AGENTS.md は小さく保つ (#687 / #1279)`
    );
    process.exitCode = 1;
    return;
  }
  console.log(`check-agents-size: 上限超過 0 組 (検査した AGENTS.md: ${checked})`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) main();
