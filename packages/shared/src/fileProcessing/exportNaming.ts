/**
 * export ZIP 内のファイル名の付け方 (editor の `ProofExporter` と提出物検証の共有仕様, #293)
 *
 * ZIP のソースファイルと proof JSON は、タブ 1 つにつき 1 組出る。名前の決め方は editor が持っていたが、
 * 検証側 (`submissionSources.ts`) が「この proof の対のソースは何という名前か」を editor と同じ手順で
 * 作り直せないと、同名タブ (`main.c` × 2) や拡張子だけが違うタブ (`main.c` + `main.py`) を正しく
 * 対にできない。手順をここ 1 箇所に置き、editor はここから名前を作り、検証側はここで名前を再現する。
 * 別々に書き起こすとドリフトして、正常な提出が「ソース欠落」になる。
 *
 * 規則 (editor の複数タブ export と同じ):
 * - 名前を決める前に、タブ名をパスにならない名前に直す (`exportTabName`)。`/` と `\` は `_` に置き換え、`..` で始まれば
 *   先頭に続くドットを 1 つの `_` に置き換える (`a/main` → `a_main`、`../main` → `__main`。#1220)。下の拡張子・base・番号は、
 *   どれも直した後の名前で数える (`a/main` と `a_main` は同じ名前のタブとして番号が付く)
 * - ソース: `filename` が `.<ext>` で終わっていなければ `.<ext>` を足す (`<ext>` は言語から決まる。未知の言語は `txt`)。
 *   ただし言語が `c` で名前が `.h` で終わるタブはヘッダで、名前をそのまま使う (`add.h` のまま。`add.h.c` にしない。#713。
 *   判定は `isCHeaderFilename`)。`cpp` など他の言語は変えない (`add.h` + cpp → `add.h.cpp`)。
 *   同じ**拡張子込みの名前**が 2 つ目以降なら、拡張子の前に `_1`, `_2`… を挟む (`main.c` → `main_1.c`)。
 *   番号は、全タブの拡張子込みの名前を先に予約し、予約済みでも使用済みでもない最小のものを使う (#1180)。
 *   `main.c` が 2 つと `main_1.c` なら `main.c` / `main_2.c` / `main_1.c` で、別のタブのソースを上書きしない。
 *   番号を付ける順はタブの順ではなく **proof の名前の順** (`compareProofNames`)。検証側はタブの順を知らず、
 *   `main.c` の Python と `main.c.py` のように、元の名前が違っても拡張子込みで同じになる組があるため
 * - proof: `filename` から最後の拡張子を除いた base に `_proof.json`。同じ **base** が 2 つ目以降なら
 *   `_proof_1.json`, `_proof_2.json`…
 *   (`_proof` が必ず挟まるので、proof どうしの名前は番号を付けても重ならない)
 * - 2 つの数え方は**キーが違う**: ソースは拡張子込み、proof は base。だから `main.c` + `main.py` は
 *   ソースが `main.c` / `main.py` (番号なし)、proof が `main_proof.json` / `main_proof_1.json` になる
 * - 問題文 (#778): proof と同じ base・同じ番号で `<base>_problem.md` / `<base>_problem_<N>.md`。
 *   proof の数えをそのまま使うので、`main_proof_1.json` の問題文は必ず `main_problem_1.md` になる。
 *   editor が入れるのは授業・課題で問題を読み込んだタブだけで、証明の対象外 (チェーン外の平文。検証器は読まない。
 *   `submissionSources.ts` の `isSubmissionSourceEntry` がソースの候補から外す)。
 *   ソースは常に言語の拡張子 (`LANGUAGE_FILE_EXTENSIONS` / `txt`) で終わり `.md` にはならないので、
 *   問題文の名前がソースの名前と衝突することは無い
 */

/**
 * 言語 ID → ソースファイルの拡張子 (ドットなし)。editor の対応言語の正本。
 * editor の `SUPPORTED_LANGUAGES[].fileExtension` はここから取る (表を別に持たない)。
 */
export const LANGUAGE_FILE_EXTENSIONS = {
  c: 'c',
  cpp: 'cpp',
  javascript: 'js',
  // p5.js のスケッチ (#1295)。拡張子は JavaScript と同じなので、拡張子から言語を引く表 (`LANGUAGE_MAP`) には無い
  p5js: 'js',
  typescript: 'ts',
  python: 'py',
  html: 'html',
  css: 'css',
  plaintext: 'txt',
} as const;

/** 表に無い言語に使う拡張子。 */
export const FALLBACK_FILE_EXTENSION = 'txt';

/**
 * 言語 ID から拡張子 (ドットなし) を返す。表に無い言語 (自己申告の任意文字列を含む) は `txt`。
 * `__proto__` のような名前を引かないよう、自前のプロパティだけを見る。
 */
export function fileExtensionForLanguage(language: string): string {
  return Object.hasOwn(LANGUAGE_FILE_EXTENSIONS, language)
    ? LANGUAGE_FILE_EXTENSIONS[language as keyof typeof LANGUAGE_FILE_EXTENSIONS]
    : FALLBACK_FILE_EXTENSION;
}

/**
 * タブ名を、ZIP の中のフォルダや親フォルダを指さない名前に直す (#1220)。区切り文字が無く、`..` で始まらない名前は
 * そのまま返す。書く側と読む側の両方がこれを通してから名前を決める。
 */
export function exportTabName(filename: string): string {
  return filename.replace(/[/\\]/g, '_').replace(/^\.{2,}/, '_');
}

/** C のヘッダの拡張子 (#713) */
const C_HEADER_SUFFIX = '.h';

/**
 * C のヘッダのタブか (#713): 言語が `c` で、名前が `.h` で終わり、その前に 1 文字以上ある (小文字の `.h` だけ)。
 * ヘッダの名前には言語の拡張子を足さない (`withLanguageExtension`)。editor のタブの表示もこれで決める
 */
export function isCHeaderFilename(filename: string, language: string): boolean {
  return language === 'c' && filename.length > C_HEADER_SUFFIX.length && filename.endsWith(C_HEADER_SUFFIX);
}

/**
 * タブ名に言語の拡張子を補う (既にその拡張子で終わっていれば足さない)。重複の番号付けはしない。
 * C のヘッダ (`isCHeaderFilename`) は名前のまま返す (#713)
 */
export function withLanguageExtension(filename: string, language: string): string {
  if (isCHeaderFilename(filename, language)) return filename;
  const ext = fileExtensionForLanguage(language);
  return filename.endsWith(`.${ext}`) ? filename : `${filename}.${ext}`;
}

/** proof ファイル名の base (タブ名から最後の拡張子を除いたもの)。 */
export function proofBaseName(filename: string): string {
  return filename.replace(/\.[^.]+$/, '');
}

/** タブ 1 つ分の入力。 */
export interface ExportTabName {
  filename: string;
  language: string;
}

/** タブ 1 つ分の ZIP 内ファイル名。 */
export interface ExportFilenames {
  source: string;
  proof: string;
  /** 問題文を同梱するときの名前 (#778)。proof と同じ番号。入れるかどうかは呼び出し側が決める */
  problem: string;
}

/** proof の名前 (`<base>_proof.json` / `<base>_proof_<n>.json`) のうち、並べる順を決める部分。番号なしは `n` = 0 */
export interface ProofNameKey {
  base: string;
  n: number;
}

/** proof の名前 (パスを含まない) を base と番号に分ける。proof の名前の形でなければ null */
export function parseProofName(file: string): ProofNameKey | null {
  const m = /^([^/]*)_proof(?:_(\d+))?\.json$/i.exec(file);
  return m && { base: m[1]!, n: m[2] === undefined ? 0 : Number(m[2]) };
}

/**
 * proof の名前の順 (base の UTF-16 コード単位の昇順、同じ base の中では番号の順)。ソースの番号はこの順に付ける (#1180)。
 * 書く側 (`planExportFilenames`) と読む側 (`matchSubmissionSources`) が、どちらもこの関数で並べる。
 */
export function compareProofNames(a: ProofNameKey, b: ProofNameKey): number {
  if (a.base !== b.base) return a.base < b.base ? -1 : 1;
  return a.n - b.n;
}

/** 拡張子の前に番号を挟む (`main.c` → `main_1.c`)。 */
export function withSourceNumber(name: string, n: number): string {
  const extension = name.match(/\.[^.]+$/)?.[0] ?? '';
  return `${name.slice(0, name.length - extension.length)}_${n}${extension}`;
}

const SOURCE_EXTENSIONS: ReadonlySet<string> = new Set([
  ...Object.values(LANGUAGE_FILE_EXTENSIONS),
  C_HEADER_SUFFIX.slice(1),
]);

/**
 * ソースの名前 (パスを含まない) から、その対の proof の base になりうるものを挙げる (名前の付け方の逆)。
 * ソースの名前の形 (言語の拡張子で終わる) でなければ空。1 つに決まらないのは、番号 (`a_1.c`) がタブ名にあったのか
 * 付けたのかと、拡張子の前の `.py` (`a.py.c`) がタブ名の拡張子だったのかを、名前だけでは区別できないため。
 */
export function proofBaseCandidates(source: string): string[] {
  const m = /^(.*)\.([^.]+)$/s.exec(source);
  if (!m || !SOURCE_EXTENSIONS.has(m[2]!)) return [];
  const stem = m[1]!;
  return [stem, stem.replace(/_\d+$/, ''), proofBaseName(stem)];
}

/**
 * 全タブの ZIP 内ファイル名を、重複を解決して決める (`tabs` の順に返す)。
 *
 * `tabs` は**出力する順**に、**全部**渡すこと。proof の番号はこの順に数え、ソースの番号は全タブの名前を避けて付ける
 * ので、1 タブずつ渡したり一部を省いたりすると、番号が別のタブの実名と重なる (#1180)。
 */
export function planExportFilenames(tabs: readonly ExportTabName[]): ExportFilenames[] {
  return numberExportFilenames(tabs.map((tab) => ({ ...tab, filename: exportTabName(tab.filename) })));
}

/** `planExportFilenames` から `exportTabName` を除いたもの。#1220 より前の ZIP は、タブ名を直さずにこれで名前を決めている */
export function numberExportFilenames(tabs: readonly ExportTabName[]): ExportFilenames[] {
  const proofCounts = new Map<string, number>();
  const proofKeys = tabs.map((tab): ProofNameKey => {
    const base = proofBaseName(tab.filename);
    const n = proofCounts.get(base) ?? 0;
    proofCounts.set(base, n + 1);
    return { base, n };
  });

  const unnumbered = tabs.map((tab) => withLanguageExtension(tab.filename, tab.language));
  const sources = [...unnumbered];
  const taken = new Set(unnumbered);
  /** 拡張子込みの名前 → 次に試す番号。番号は減らないので、飛ばした番号を何度も試し直さない */
  const nextNumber = new Map<string, number>();
  const inProofNameOrder = tabs.map((_, i) => i).sort((a, b) => compareProofNames(proofKeys[a]!, proofKeys[b]!));
  for (const i of inProofNameOrder) {
    const name = unnumbered[i]!;
    let n = nextNumber.get(name);
    if (n === undefined) {
      nextNumber.set(name, 1); // 最初の 1 つは番号なし
      continue;
    }
    while (taken.has(withSourceNumber(name, n))) n++;
    sources[i] = withSourceNumber(name, n);
    taken.add(sources[i]!);
    nextNumber.set(name, n + 1);
  }

  return proofKeys.map(({ base, n }, i) => {
    const suffix = n > 0 ? `_${n}` : '';
    return {
      source: sources[i]!,
      proof: `${base}_proof${suffix}.json`,
      problem: `${base}_problem${suffix}.md`,
    };
  });
}
