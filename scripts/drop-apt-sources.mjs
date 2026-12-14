#!/usr/bin/env node
/**
 * E2E が使わない apt の配信元 (既定は Microsoft の packages.microsoft.com) を無効にする (#993)。
 *
 * なぜ要るか: `npx playwright install --with-deps chromium` は先に `apt-get update` を打つ。
 * GitHub のランナーには Microsoft の配信元が入っていて、そこが 403 を返すと `apt-get update` ごと
 * 失敗し、変更と無関係に E2E が赤くなる (必須チェックなのでマージも deploy も止まる)。Chromium の
 * 依存は Ubuntu の配信元だけで入るので、ブラウザを入れる前にこれで外す。ワークフローの
 * `playwright install --with-deps` の直前はどこもこのスクリプトを呼ぶ (手順を書き写さない)。
 *
 * ランナーのイメージで配信元のファイルの名前や形式が変わっても動くよう、ファイル名ではなく中身の
 * URL で探す。`<dir>/sources.list` と `<dir>/sources.list.d/` の全ファイルを読み、
 *   - deb822 形式 (`URIs:` を持つ段落): 対象のホストを URIs に含む段落に `Enabled: no` を立てる
 *   - 1 行形式 (`deb` / `deb-src` で始まる行): 対象のホストを含む行をコメントにする
 * ファイルは消さずに書き換えるだけなので、どちらの形式でも apt が読める形のまま残る。
 *
 * **常に exit 0**: 配信元のファイルが無い・形式が想定と違う・読み書きできないときも、警告を出して
 * 先へ進む。外せなかったときは従来どおり apt-get update が結果を決めるだけで、この手順が新しい
 * 失敗の原因にはならない。
 *
 * 使い方 (/etc/apt を書き換えるので sudo で。sudo の PATH には setup-node の node が無いので絶対パスで):
 *   sudo "$(command -v node)" scripts/drop-apt-sources.mjs [--dir <apt の設定ディレクトリ>]
 * `--dir` の既定は /etc/apt。手元で試すときはダミーのディレクトリを渡す。
 */
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** 外す配信元のホスト。 */
export const UNUSED_HOSTS = ['packages.microsoft.com'];

/** apt の設定ディレクトリの既定。 */
export const DEFAULT_APT_DIR = '/etc/apt';

const COMMENT = /^\s*#/;
const URIS_FIELD = /^URIs\s*:/i;
const ENABLED_FIELD = /^Enabled\s*:/i;
const ONE_LINE_ENTRY = /^\s*deb(-src)?\s/;

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** 行に `<scheme>://<host>` (直後が `/`・`:`・空白・`]`・行末) が現れるか。 */
function mentionsHost(line, hosts) {
  return hosts.some((host) => new RegExp(`://${escapeRegExp(host)}(?=[/:\\s\\]]|$)`, 'i').test(line));
}

/**
 * apt の配信元ファイル 1 つの本文から、hosts を読む配信元を無効にした本文を返す。
 * 形式はファイル名ではなく中身で見分ける (段落に `URIs:` があれば deb822、無ければ 1 行形式)。
 * 当たらなければ本文をそのまま返す。
 * @param {string} text
 * @param {string[]} [hosts]
 * @returns {{ text: string, disabled: number }} disabled は無効にした段落と行の数
 */
export function disableHostsInSource(text, hosts = UNUSED_HOSTS) {
  const lines = text.split('\n');
  let disabled = 0;
  // 空行で区切った段落ごとに見る (deb822 の 1 段落 = 1 配信元)。
  let start = 0;
  while (start < lines.length) {
    if (lines[start].trim() === '') {
      start++;
      continue;
    }
    let end = start;
    while (end < lines.length && lines[end].trim() !== '') end++;
    const fields = [];
    for (let i = start; i < end; i++) if (!COMMENT.test(lines[i])) fields.push(i);
    if (fields.some((i) => URIS_FIELD.test(lines[i]))) {
      // deb822: URIs の値は継続行 (先頭が空白) に続くことがあるので、段落の非コメント行全体で探す。
      // 既に `Enabled: no` の段落は数えない (2 回目の実行で書き換えない)
      const enabled = fields.find((i) => ENABLED_FIELD.test(lines[i]));
      const alreadyOff = enabled !== undefined && /^Enabled\s*:\s*no\s*$/i.test(lines[enabled]);
      if (!alreadyOff && fields.some((i) => mentionsHost(lines[i], hosts))) {
        if (enabled === undefined) {
          lines.splice(end, 0, 'Enabled: no');
          end++;
        } else {
          lines[enabled] = 'Enabled: no';
        }
        disabled++;
      }
    } else {
      for (const i of fields) {
        if (ONE_LINE_ENTRY.test(lines[i]) && mentionsHost(lines[i], hosts)) {
          lines[i] = `# ${lines[i]}`;
          disabled++;
        }
      }
    }
    start = end;
  }
  return { text: lines.join('\n'), disabled };
}

/** dir の下で apt が配信元を読むファイル (sources.list と sources.list.d/ の全ファイル)。無ければ空。 */
function sourceFiles(dir, warn) {
  const files = [];
  const main = join(dir, 'sources.list');
  try {
    if (statSync(main).isFile()) files.push(main);
  } catch {
    // 無ければ見ない (deb822 だけのイメージでは sources.list が無い)
  }
  const partsDir = join(dir, 'sources.list.d');
  let names = [];
  try {
    names = readdirSync(partsDir).sort();
  } catch (error) {
    if (error?.code !== 'ENOENT') warn(`${partsDir} を読めない: ${error.message}`);
  }
  for (const name of names) {
    const path = join(partsDir, name);
    try {
      if (statSync(path).isFile()) files.push(path);
    } catch {
      // 壊れた symlink などは見ない
    }
  }
  return files;
}

/**
 * dir の下の配信元ファイルを書き換えて、hosts を読む配信元を無効にする。投げない。
 * @param {{ dir?: string, hosts?: string[], log?: (msg: string) => void, warn?: (msg: string) => void }} [options]
 * @returns {string[]} 書き換えたファイル
 */
export function dropAptSources({
  dir = DEFAULT_APT_DIR,
  hosts = UNUSED_HOSTS,
  log = console.log,
  warn = console.warn,
} = {}) {
  const changed = [];
  for (const path of sourceFiles(dir, warn)) {
    try {
      const before = readFileSync(path, 'utf8');
      const after = disableHostsInSource(before, hosts);
      if (after.disabled === 0) continue;
      writeFileSync(path, after.text);
      changed.push(path);
      log(`${path}: ${hosts.join(', ')} を読む配信元を ${after.disabled} 件無効にした`);
    } catch (error) {
      warn(`${path} を書き換えられない (飛ばす): ${error.message}`);
    }
  }
  if (changed.length === 0) log(`${dir} に ${hosts.join(', ')} を読む配信元は無い`);
  return changed;
}

function main() {
  const argv = process.argv.slice(2);
  let dir = DEFAULT_APT_DIR;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--dir' && argv[i + 1] !== undefined) dir = argv[++i];
    else console.warn(`不明な引数を無視する: ${argv[i]}`);
  }
  try {
    dropAptSources({ dir });
  } catch (error) {
    // dropAptSources は投げない作りだが、念のためここでも止めない (常に exit 0)
    console.warn(`配信元を外せなかった (続行する): ${error?.message ?? error}`);
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) main();
