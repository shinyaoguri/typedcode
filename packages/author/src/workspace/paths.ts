/**
 * 教材フォルダ内のパス (ADR-0051 / system-spec §4.10)。
 *
 * パスはすべて **開いた教材フォルダの根からの相対 POSIX パス** で表す (先頭に `/` を付けない。
 * 例 `過去問/探索.problem.yaml`)。フォルダ I/O (#795) と共有する約束。
 * 定義ファイルに書かれた参照は「それを書いた定義ファイルからの相対パス」なので、
 * `resolveWorkspaceReference` で根からの相対パスへ直してから読む。
 */

/** 参照を拒否した理由。 */
export type ReferenceRejection =
  /** 空、または解決するとフォルダそのもの (ファイルを指さない) */
  | 'empty'
  /** `/abs.md`・`C:/x.md` のような絶対パス */
  | 'absolute'
  /** 区切りに `\` を使っている (区切りは `/` だけ) */
  | 'backslash'
  /** `..` で開いたフォルダの外に出る */
  | 'outside-root';

export type ResolveReferenceResult = { ok: true; path: string } | { ok: false; reason: ReferenceRejection };

/** ドライブ文字で始まる (`C:` / `c:/`) パス。 */
const DRIVE_LETTER = /^[A-Za-z]:/;

/** 問題定義のファイル名の接尾辞。 */
const PROBLEM_SUFFIX = '.problem.yaml';

/**
 * 定義ファイルのパスと、その中に書かれた参照から、根からの相対パスを求める。
 * 根の中に収まる `..` (`過去問/x.problem.yaml` から `../共通.md`) は許す。
 */
export function resolveWorkspaceReference(definitionPath: string, reference: string): ResolveReferenceResult {
  if (reference.trim() === '') return { ok: false, reason: 'empty' };
  if (reference.includes('\\')) return { ok: false, reason: 'backslash' };
  if (reference.startsWith('/') || DRIVE_LETTER.test(reference)) return { ok: false, reason: 'absolute' };

  const segments = dirSegments(definitionPath);
  for (const segment of reference.split('/')) {
    if (segment === '' || segment === '.') continue;
    if (segment === '..') {
      if (segments.length === 0) return { ok: false, reason: 'outside-root' };
      segments.pop();
      continue;
    }
    segments.push(segment);
  }
  if (segments.length === 0) return { ok: false, reason: 'empty' };
  return { ok: true, path: segments.join('/') };
}

/**
 * `resolveWorkspaceReference` の逆。定義ファイルのパスと、根からの相対パス (ファイル) から、
 * 定義ファイルに書く参照 (定義ファイルのあるフォルダからの相対パス) を作る。共通の祖先より上は `..` で辿る
 * (`過去問/x.problem.yaml` と `共通.md` → `../共通.md`)。綴りは変えない。
 */
export function relativeWorkspaceReference(definitionPath: string, targetPath: string): string {
  const from = dirSegments(definitionPath);
  const to = targetPath.split('/').filter((s) => s !== '' && s !== '.');
  let common = 0;
  while (common < from.length && common < to.length - 1 && from[common] === to[common]) common++;
  const ups = from.slice(common).map(() => '..');
  return [...ups, ...to.slice(common)].join('/');
}

/** 新しいファイル・フォルダに付けられない名前の理由 */
export interface NameRejection {
  readonly reason:
    | 'empty'
    /** `\\`・先頭か末尾の `/`・`//` */
    | 'separator'
    /** 1 つのファイル・フォルダの名前に `/` が入っている */
    | 'slash'
    /** `.` か `..` の区間 */
    | 'outside'
    /** `.` で始まる (一覧に出ない) */
    | 'hidden'
    /** Windows で使えない文字 (`detail` = その文字) */
    | 'character'
    /** Windows が装置の名前に使う (`CON` など。`detail` = その名前) */
    | 'reserved'
    /** 空白か `.` で終わる (Windows が落とす) */
    | 'trailing';
  readonly detail?: string;
}

// biome-ignore lint/suspicious/noControlCharactersInRegex: 制御文字も Windows の名前に使えない
const WINDOWS_FORBIDDEN = /[<>:"|?*\u0000-\u001f]/;
const WINDOWS_RESERVED = /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/i;

/**
 * これから作るファイル・フォルダの名前 (`過去問/探索` のようにフォルダを含めてよい) を断る理由。使えるなら null (#1511)。
 * 同期フォルダを Windows の端末と共有しても扱えるように、どの OS でも Windows の規則で断る。これを通る名前は、
 * `resolveWorkspaceReference` も受け付ける。既に在るファイルの名前には使わない
 */
export function nameRejection(path: string): NameRejection | null {
  if (path.trim() === '') return { reason: 'empty' };
  if (path.includes('\\')) return { reason: 'separator' };
  for (const segment of path.split('/')) {
    if (segment === '') return { reason: 'separator' };
    if (segment === '.' || segment === '..') return { reason: 'outside' };
    if (segment.startsWith('.')) return { reason: 'hidden' };
    const forbidden = WINDOWS_FORBIDDEN.exec(segment);
    if (forbidden) return { reason: 'character', detail: forbidden[0] };
    const device = segment.split('.')[0]!.trimEnd();
    if (WINDOWS_RESERVED.test(device)) return { reason: 'reserved', detail: device };
    if (/[ .]$/.test(segment)) return { reason: 'trailing' };
  }
  return null;
}

/** パスの最後の要素 (ファイル名)。 */
export function workspaceBasename(path: string): string {
  const index = path.lastIndexOf('/');
  return index === -1 ? path : path.slice(index + 1);
}

/** 問題定義のファイル名の語幹 (`過去問/探索.problem.yaml` → `探索`)。作成時に `id` に書く値。 */
export function problemIdFromPath(path: string): string {
  const name = workspaceBasename(path);
  if (name.endsWith(PROBLEM_SUFFIX)) return name.slice(0, -PROBLEM_SUFFIX.length);
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(0, dot) : name;
}

function dirSegments(path: string): string[] {
  const parts = path.split('/').filter((s) => s !== '' && s !== '.');
  parts.pop();
  return parts;
}

/** 重なりを除き、ほかのパスのフォルダの中にあるものを外す */
export function outermostPaths(paths: readonly string[]): string[] {
  return [...new Set(paths)].filter((path) => !paths.some((other) => path.startsWith(`${other}/`)));
}

/** パスのあるフォルダ (根の直下なら空文字) */
export function parentPath(path: string): string {
  return path.slice(0, Math.max(0, path.lastIndexOf('/')));
}

/** `folder` (根は空文字) の中のパス */
export function joinPath(folder: string, name: string): string {
  return folder === '' ? name : `${folder}/${name}`;
}
