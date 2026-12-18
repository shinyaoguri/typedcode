/**
 * clang のドライバの代行 (#573 / ADR-0066)。
 *
 * WASI ではプロセスを起こせないので、clang のドライバは cc1 と wasm-ld を子プロセスとして起こせない。実行器はまず
 * `clang -###` を動かし、その出力 (子プロセスのコマンド列) をここで読み取って、同じ sandbox で順に起こす。
 * 読み取りの規則は YoWASP の `runClang` (npm の `@yowasp/clang` の `gen/bundle.js`) に倣う。
 *
 * `@wasmer/sdk` を import しない純粋関数だけを置く (#617)。clang の版を上げたら、ユニットテストの fixture
 * (`__tests__/fixtures/*-driver-output.txt`) を新しい出力で取り直す
 */

/** `-###` の出力を読んだ結果 */
export interface DriverOutput {
  /** 子プロセスのコマンド列。各要素は `[ツール名, ...引数]` (cc1 の行の先頭の `""` は落としてある) */
  jobs: string[][];
  /** ヘッダとジョブ以外の行 (`clang: warning: …` / `clang: error: …` など)。元の順で、各行の末尾に改行を付ける */
  diagnostics: string;
}

/** `-###` の出力の先頭に出る版・環境の行 (利用者には出さない) */
const HEADER_PREFIXES = ['clang version ', 'Target:', 'Thread model:', 'InstalledDir:', 'Build config:'];

/** ジョブの行の 1 引数: 空白の後の、引用されない語か `"…"` (中の `\"`・`\\`・`\$` は 1 文字に戻す) */
const ARGUMENT = / (?:([^ "]+)|"((?:[^"\\$]|\\["\\$])*)")/g;

function unquoteArguments(line: string): string[] {
  return Array.from(line.matchAll(ARGUMENT), (match) =>
    match[1] !== undefined ? match[1] : (match[2] ?? '').replaceAll(/\\(["\\$])/g, '$1')
  );
}

/**
 * `clang -###` の出力 (stderr と stdout を合わせたもの) を、子プロセスのコマンド列と診断に分ける。
 * ジョブの行は ` "` で始まる。cc1 の行は先頭の要素が `""` (ドライバ自身を指す) なので落とし、ツール名を先頭にする。
 * ヘッダの 5 行・` (in-process)`・空行は捨て、それ以外の行は診断として残す
 */
export function parseDriverOutput(text: string): DriverOutput {
  const jobs: string[][] = [];
  const diagnostics: string[] = [];
  for (const line of text.split('\n')) {
    if (line.startsWith(' "')) {
      const job = unquoteArguments(line);
      jobs.push(job[0] === '' ? job.slice(1) : job);
    } else if (line === '' || line === ' (in-process)' || HEADER_PREFIXES.some((prefix) => line.startsWith(prefix))) {
      // 捨てる
    } else {
      diagnostics.push(`${line}\n`);
    }
  }
  return { jobs, diagnostics: diagnostics.join('') };
}

/** ドライバが中間ファイル (オブジェクトファイル) を置く場所 */
const DRIVER_TEMP_PREFIX = '/tmp/';

/**
 * ジョブの引数のうち `/tmp/` で始まるものを `${tempDir}/` の下へ移す。Wasmer ではプロセスごとの `/tmp` が
 * 共有されず、cc1 が書いたオブジェクトファイルを wasm-ld が読めないため。`-o` の値も入力も同じ規則で置き換える
 */
export function relocateTempPaths(job: readonly string[], tempDir: string): string[] {
  return job.map((arg) =>
    arg.startsWith(DRIVER_TEMP_PREFIX) ? `${tempDir}/${arg.slice(DRIVER_TEMP_PREFIX.length)}` : arg
  );
}
