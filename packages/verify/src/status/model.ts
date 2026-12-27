/**
 * 状況ページ (#1506) の純関数: 外から来た JSON の形の検査、同じコミットの判定、main との差の文、配信の記録の選び方。
 *
 * 取得は `sources.ts`、描画は `view.ts`。読めなかったものを推測や前の値で埋めないため、形が合わなければ null を返し、
 * 呼び出し側が「取得できない」にする。
 */

export const ENVIRONMENT_IDS = ['dev', 'beta', 'production'] as const;
export type EnvironmentId = (typeof ENVIRONMENT_IDS)[number];

/** 画面での環境の呼び方と、いつ更新されるか。URL や設定に使う名前 (`EnvironmentId`) とは別に決める (CONTRIBUTING.md「全体像」) */
export const ENVIRONMENT_NAMES: Readonly<Record<EnvironmentId, string>> = {
  dev: '開発版',
  beta: 'ベータ版',
  production: '本番',
};
export const ENVIRONMENT_UPDATES: Readonly<Record<EnvironmentId, string>> = {
  dev: 'main に入ると自動で更新',
  beta: '開発版から昇格して更新',
  production: '2 月と 8 月にベータ版から昇格',
};

/** `version.json` を持つアプリ (workers だけは `/health` から読む) */
export const PAGES_APPS = ['editor', 'verify', 'author'] as const;
export type PagesApp = (typeof PAGES_APPS)[number];
export const APP_IDS = [...PAGES_APPS, 'workers'] as const;
export type AppId = (typeof APP_IDS)[number];

/**
 * 取得できなかった理由。`network` = 応答が無い (別の origin から読めない応答も、ブラウザからは同じに見える)、`http` = 失敗の
 * ステータス、`format` = 形が合わない、`no-address` = Worker の URL が分からない (editor の version.json から決めるため)、
 * `mismatch` = main のコミットの一覧が、compare の数と合わない
 */
export type FailureReason = 'network' | 'timeout' | 'http' | 'format' | 'no-address' | 'mismatch';

export interface Failure {
  readonly kind: 'unavailable';
  readonly reason: FailureReason;
  readonly httpStatus?: number;
}

/** 配信中のアプリから直接読んだ値 */
export interface LiveCell {
  readonly kind: 'live';
  readonly version: string | null;
  readonly commit: string | null;
  readonly buildDate: string | null;
  /** Worker の署名の自己検査 (`/health` の `signing`)。Pages のアプリには無い */
  readonly signing?: { readonly ok: boolean; readonly detail: string | null };
}

/** GitHub の配信の記録から補った値 (`recordedCell` が認める版だけ) */
export interface RecordedCell {
  readonly kind: 'recorded';
  readonly version: string;
  readonly commit: string;
  /** 配信に成功した日時 */
  readonly deployedAt: string;
}

export type Cell = { readonly kind: 'loading' } | LiveCell | RecordedCell | Failure;

/** main との差 (`compare/<コミット>...<main の先頭>`) */
export type MainDistance =
  | { readonly kind: 'loading' }
  | {
      readonly kind: 'known';
      readonly behind: number;
      readonly ahead: number;
      /** main から分かれたコミット (main の上のコミットなら、そのコミット自身) */
      readonly mergeBase: string;
    }
  | Failure;

/** main の先頭 */
export interface MainHead {
  readonly kind: 'known';
  readonly commit: string;
  readonly date: string;
}

export interface StatusCell {
  readonly environment: EnvironmentId;
  readonly app: AppId;
  /** 開く先。分からなければ null */
  readonly url: string | null;
  readonly cell: Cell;
  readonly distance: MainDistance | null;
}

export interface StatusSnapshot {
  readonly cells: readonly StatusCell[];
  readonly main: { readonly kind: 'loading' } | MainHead | Failure;
}

const COMMIT = /^[0-9a-f]{7,40}$/;
const FULL_COMMIT = /^[0-9a-f]{40}$/;
const VERSION = /^[0-9A-Za-z][0-9A-Za-z.+-]{0,63}$/;

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** コミットの 16 進か。URL に入れる前に必ず通す */
export function isCommit(value: unknown): value is string {
  return typeof value === 'string' && COMMIT.test(value);
}

function isFullCommit(value: unknown): value is string {
  return typeof value === 'string' && FULL_COMMIT.test(value);
}

function isVersion(value: unknown): value is string {
  return typeof value === 'string' && VERSION.test(value);
}

/** origin だけの http(s) の URL か (パスや認証情報の付いた値は、読みに行く先にしない) */
function isHttpOrigin(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  try {
    const url = new URL(value);
    return url.origin === value && (url.protocol === 'https:' || url.protocol === 'http:');
  } catch {
    return false;
  }
}

/**
 * `version.json` を読む。`app` は読みに行ったアプリで、別のアプリを名乗る中身は受け取らない (URL の取り違えを版として見せない)。
 * 形が合わなければ null。git の無いビルドの `gitCommit: 'unknown'` は、コミット不明 (null) として受け取る。
 */
export function parseVersionFile(raw: unknown, app: PagesApp): { cell: LiveCell; apiOrigin: string | null } | null {
  const file = asRecord(raw);
  if (!file || file.app !== app || !isVersion(file.version)) return null;
  if (file.gitCommit !== 'unknown' && !isCommit(file.gitCommit)) return null;
  const buildDate = typeof file.buildDate === 'string' && formatJst(file.buildDate) !== null ? file.buildDate : null;
  return {
    cell: {
      kind: 'live',
      version: file.version,
      commit: isCommit(file.gitCommit) ? file.gitCommit : null,
      buildDate,
    },
    apiOrigin: isHttpOrigin(file.apiOrigin) ? file.apiOrigin : null,
  };
}

/** `/health` を読む。版を渡さない配信では `version`・`gitCommit` が無いので、不明 (null) として受け取る */
export function parseHealth(raw: unknown): LiveCell | null {
  const health = asRecord(raw);
  const signing = asRecord(health?.signing);
  if (!health || typeof signing?.ok !== 'boolean') return null;
  if (health.version !== undefined && !isVersion(health.version)) return null;
  if (health.gitCommit !== undefined && !isCommit(health.gitCommit)) return null;
  return {
    kind: 'live',
    version: health.version ?? null,
    commit: health.gitCommit ?? null,
    buildDate: null,
    signing: { ok: signing.ok, detail: typeof signing.reason === 'string' ? signing.reason : null },
  };
}

/** `compare/<コミット>...<main の先頭>` を読む。`ahead_by` は main にあってそのコミットに無い数なので、画面では「N コミット前」になる */
export function parseCompare(raw: unknown): MainDistance | null {
  const compare = asRecord(raw);
  const isCount = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;
  if (!compare || !isCount(compare.ahead_by) || !isCount(compare.behind_by)) return null;
  const mergeBase = asRecord(compare.merge_base_commit)?.sha;
  if (!isFullCommit(mergeBase)) return null;
  return { kind: 'known', behind: compare.ahead_by, ahead: compare.behind_by, mergeBase };
}

export interface HistoryCommit {
  readonly sha: string;
  readonly date: string;
  /** コミットメッセージの 1 行目 */
  readonly subject: string;
}

/** GitHub のコミットの一覧 (新しい順) を読む */
export function parseCommits(raw: unknown): HistoryCommit[] | null {
  if (!Array.isArray(raw)) return null;
  const commits: HistoryCommit[] = [];
  for (const item of raw) {
    const entry = asRecord(item);
    const commit = asRecord(entry?.commit);
    const date = asRecord(commit?.committer)?.date;
    if (!isFullCommit(entry?.sha) || typeof commit?.message !== 'string') return null;
    if (typeof date !== 'string' || formatJst(date) === null) return null;
    commits.push({ sha: entry.sha, date, subject: (commit.message.split('\n')[0] ?? '').trim() });
  }
  return commits;
}

export interface Deployment {
  readonly id: number;
  readonly ref: string;
  readonly sha: string;
}

/** GitHub の Deployments の一覧 (新しい順) を読む */
export function parseDeployments(raw: unknown): Deployment[] | null {
  if (!Array.isArray(raw)) return null;
  const deployments: Deployment[] = [];
  for (const item of raw) {
    const deployment = asRecord(item);
    if (!deployment || !Number.isSafeInteger(deployment.id)) return null;
    if (typeof deployment.ref !== 'string' || !isCommit(deployment.sha)) return null;
    deployments.push({ id: deployment.id as number, ref: deployment.ref, sha: deployment.sha });
  }
  return deployments;
}

/** 1 つの Deployment の statuses から、いちばん新しい状態とその日時を読む。記録が無ければ `state` は `''` */
export function parseLatestState(raw: unknown): { readonly state: string; readonly at: string } | null {
  if (!Array.isArray(raw)) return null;
  let latest = { state: '', at: '' };
  let latestTime = Number.NEGATIVE_INFINITY;
  for (const item of raw) {
    const status = asRecord(item);
    const at = status?.created_at;
    if (typeof status?.state !== 'string' || typeof at !== 'string' || formatJst(at) === null) return null;
    // 同じ時刻なら、先に並ぶ方 (GitHub は新しい順に返す) を採る
    if (Date.parse(at) <= latestTime) continue;
    latest = { state: status.state, at };
    latestTime = Date.parse(at);
  }
  return latest;
}

/**
 * `version.json` を足す前に出した版のタグ。v1.x と、2027.2.0 の beta.24 まで (足したのは #1515 で、最初に載る beta は beta.25)
 */
const TAG_WITHOUT_VERSION_FILE = /^v(1\.\d+\.\d+|2027\.2\.0-beta\.(?:[1-9]|1\d|2[0-4]))$/;

/** 記録で補ってよい配信か。`version.json` を持つ版の失敗は、記録で隠さない */
export function recordedCell({ ref, sha }: Deployment, deployedAt: string): RecordedCell | null {
  const version = TAG_WITHOUT_VERSION_FILE.exec(ref)?.[1];
  return version ? { kind: 'recorded', version, commit: sha, deployedAt } : null;
}

/** 同じコミットか。短縮形の長さはビルドした場所で変わるので、短い方が前方一致すれば同じとみなす */
export function sameCommit(a: string, b: string): boolean {
  return a.length <= b.length ? b.startsWith(a) : a.startsWith(b);
}

export interface CommitGroup {
  /** 欄とまとめを結ぶ印 (A・B…) */
  readonly label: string;
  /** いちばん長い表記 */
  readonly commit: string;
  readonly members: readonly StatusCell[];
  readonly distance: MainDistance | null;
}

export function commitOf(cell: Cell): string | null {
  return cell.kind === 'live' || cell.kind === 'recorded' ? cell.commit : null;
}

/** コミットの分かっている欄を、コミットごとにまとめる (表に並ぶ順) */
export function groupByCommit(cells: readonly StatusCell[]): CommitGroup[] {
  const groups: { commit: string; members: StatusCell[] }[] = [];
  for (const entry of cells) {
    const commit = commitOf(entry.cell);
    if (commit === null) continue;
    const group = groups.find((candidate) => sameCommit(candidate.commit, commit));
    if (!group) {
      groups.push({ commit, members: [entry] });
      continue;
    }
    group.members.push(entry);
    if (commit.length > group.commit.length) group.commit = commit;
  }
  return groups.map(({ commit, members }, index) => ({
    label: String.fromCharCode(65 + index),
    commit,
    members,
    distance: members[0]?.distance ?? null,
  }));
}

/** まとめの 1 行に出す、環境ごとのアプリの並び。環境の全部のアプリが入っていれば「すべて」 */
export function describeMembers(members: readonly StatusCell[]): string {
  return ENVIRONMENT_IDS.flatMap((environment) => {
    const own = members.filter((member) => member.environment === environment);
    if (own.length === 0) return [];
    const apps = own.length === APP_IDS.length ? 'すべて' : own.map((member) => member.app).join('・');
    return [`${ENVIRONMENT_NAMES[environment]} (${apps})`];
  }).join('、');
}

export function describeDistance(distance: MainDistance): string {
  if (distance.kind === 'loading') return 'main との差を読み込み中';
  if (distance.kind === 'unavailable') return `main との差は取得できない (${describeFailure(distance)})`;
  const own = distance.ahead > 0 ? `main に無いコミットが ${distance.ahead} 個` : '';
  if (distance.behind === 0) return own || 'main と同じ';
  return `main より ${distance.behind} コミット前${own ? ` (${own})` : ''}`;
}

export function describeFailure({ reason, httpStatus }: Failure): string {
  switch (reason) {
    case 'network':
      return '応答を読めない';
    case 'timeout':
      return '時間切れ';
    case 'http':
      return `HTTP ${httpStatus ?? '不明'}`;
    case 'format':
      return '応答の形が違う';
    case 'no-address':
      return 'Worker の URL が分からない';
    case 'mismatch':
      return 'main の履歴と合わない';
  }
}

/** 日時を日本時間の `2026-12-27 17:31` の形にする。読めなければ null */
export function formatJst(value: string, { seconds = false } = {}): string | null {
  const time = Date.parse(value);
  if (Number.isNaN(time)) return null;
  const jst = new Date(time + 9 * 60 * 60 * 1000);
  // 年が 4 桁に収まらない値は、下の切り出しが崩れる
  if (Number.isNaN(jst.getTime()) || jst.getUTCFullYear() < 0 || jst.getUTCFullYear() > 9999) return null;
  return jst
    .toISOString()
    .slice(0, seconds ? 19 : 16)
    .replace('T', ' ');
}
