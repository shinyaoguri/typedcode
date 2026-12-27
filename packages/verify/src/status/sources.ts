/**
 * 状況ページ (#1506) の取得。各環境の `version.json` と Worker の `/health`、GitHub の公開 API を読み、読めたものから順に
 * `onUpdate` へ渡す。1 つの失敗はその欄だけの「取得できない」になり、ほかの欄を止めない。
 *
 * GitHub の公開 API は匿名では 1 時間に 60 回までなので、main との差は同じコミットに 1 回だけ、配信の記録は要るときだけ読む。
 */

import type { EnvironmentTarget } from './environments.js';
import {
  APP_IDS,
  type AppId,
  type Cell,
  commitOf,
  type EnvironmentId,
  type Failure,
  type MainDistance,
  PAGES_APPS,
  parseCompare,
  parseDeployments,
  parseHealth,
  parseLatestState,
  parseVersionFile,
  type RecordedCell,
  recordedCell,
  sameCommit,
  type StatusSnapshot,
} from './model.js';

const GITHUB_API = 'https://api.github.com/repos/shinyaoguri/typedcode';

export const TIMEOUT_MS = 10_000;

/** 配信の記録をさかのぼる件数。失敗した配信が続いても、匿名の回数の上限を使い切らないように抑える */
const MAX_DEPLOYMENTS = 10;

export type Fetch = (url: string, init: RequestInit) => Promise<Response>;

type JsonResult = { readonly ok: true; readonly body: unknown } | { readonly ok: false; readonly failure: Failure };

const failure = (reason: Failure['reason'], httpStatus?: number): Failure => ({
  kind: 'unavailable',
  reason,
  ...(httpStatus === undefined ? {} : { httpStatus }),
});

/** JSON を読む。`accept` は、成功のほかに本文を読んでよいステータス */
async function readJson(fetchImpl: Fetch, url: string, timeoutMs: number, accept?: number): Promise<JsonResult> {
  const signal = AbortSignal.timeout(timeoutMs);
  let text: string;
  try {
    const response = await fetchImpl(url, { cache: 'no-store', credentials: 'omit', signal });
    if (!response.ok && response.status !== accept) {
      return { ok: false, failure: failure('http', response.status) };
    }
    text = await response.text();
  } catch {
    return { ok: false, failure: failure(signal.aborted ? 'timeout' : 'network') };
  }
  try {
    return { ok: true, body: JSON.parse(text) };
  } catch {
    return { ok: false, failure: failure('format') };
  }
}

export interface LoadStatusOptions {
  readonly targets: readonly EnvironmentTarget[];
  readonly onUpdate: (snapshot: StatusSnapshot) => void;
  readonly fetch?: Fetch;
  readonly timeoutMs?: number;
}

/** 全部の欄を読む。欄が 1 つ決まるたびに、その時点の全体を `onUpdate` に渡す */
export async function loadStatus({
  targets,
  onUpdate,
  fetch: fetchImpl = (url, init) => fetch(url, init),
  timeoutMs = TIMEOUT_MS,
}: LoadStatusOptions): Promise<void> {
  const read = (url: string, accept?: number) => readJson(fetchImpl, url, timeoutMs, accept);

  const cells = new Map<string, { url: string | null; cell: Cell }>();
  const distances: { commit: string; distance: MainDistance; done: Promise<void> }[] = [];
  const keyOf = (environment: EnvironmentId, app: AppId) => `${environment}/${app}`;

  const snapshot = (): StatusSnapshot => ({
    cells: targets.flatMap(({ id }) =>
      APP_IDS.map((app) => {
        const { url, cell } = cells.get(keyOf(id, app)) ?? { url: null, cell: { kind: 'loading' } as const };
        const commit = commitOf(cell);
        const known = commit === null ? undefined : distances.find((entry) => sameCommit(entry.commit, commit));
        return { environment: id, app, url, cell, distance: known?.distance ?? null };
      })
    ),
  });

  const readDistance = async (commit: string): Promise<MainDistance> => {
    // 2 ページ目を頼むと、使わない差分の本文 (1 MB を超えうる) が付かない
    const result = await read(`${GITHUB_API}/compare/${commit}...main?per_page=1&page=2`);
    return result.ok ? (parseCompare(result.body) ?? failure('format')) : result.failure;
  };

  const settle = async (environment: EnvironmentId, app: AppId, url: string | null, cell: Cell): Promise<void> => {
    cells.set(keyOf(environment, app), { url, cell });
    const commit = commitOf(cell);
    let entry = commit === null ? undefined : distances.find((known) => sameCommit(known.commit, commit));
    if (commit !== null && !entry) {
      const added = { commit, distance: { kind: 'loading' } as MainDistance, done: Promise.resolve() };
      added.done = readDistance(commit).then((distance) => {
        added.distance = distance;
        onUpdate(snapshot());
      });
      distances.push(added);
      entry = added;
    }
    onUpdate(snapshot());
    await entry?.done;
  };

  /** production の最新の成功した配信が v1.x なら、その記録 */
  const readRecord = async (): Promise<RecordedCell | null> => {
    const list = await read(`${GITHUB_API}/deployments?environment=production&per_page=${MAX_DEPLOYMENTS}`);
    const deployments = list.ok ? parseDeployments(list.body) : null;
    for (const deployment of deployments ?? []) {
      const statuses = await read(`${GITHUB_API}/deployments/${deployment.id}/statuses?per_page=100`);
      const state = statuses.ok ? parseLatestState(statuses.body) : null;
      // 状態を読めない配信を飛ばすと、それより古い配信を最新と言うことになる
      if (state === null) return null;
      if (state === 'success') return recordedCell(deployment);
    }
    return null;
  };

  const loadEnvironment = async ({ id, origins, recordedUrls }: EnvironmentTarget): Promise<void> => {
    let record: Promise<RecordedCell | null> | undefined;
    /** `version.json` を読めなかった配信を、記録があればそれで補う */
    const settleOrRecord = async (app: AppId, url: string | null, unavailable: Failure): Promise<void> => {
      if (recordedUrls) {
        record ??= readRecord();
        const recorded = await record;
        if (recorded) return settle(id, app, app === 'workers' ? null : recordedUrls[app], recorded);
      }
      return settle(id, app, url, unavailable);
    };

    // Worker の URL は環境ごとの secret にあるので、その環境の editor が使っている値から決める
    const loadWorkers = async (apiOrigin: string | null): Promise<void> => {
      if (apiOrigin === null) return settle(id, 'workers', null, failure('no-address'));
      const url = `${apiOrigin}/health`;
      // 署名の準備ができていないと 503 になるが、本文には版が載っている
      const result = await read(url, 503);
      const cell = result.ok ? (parseHealth(result.body) ?? failure('format')) : result.failure;
      return settle(id, 'workers', url, cell);
    };

    await Promise.all(
      PAGES_APPS.map(async (app) => {
        const url = `${origins[app]}/`;
        const result = await read(`${url}version.json`);
        const parsed = result.ok ? parseVersionFile(result.body, app) : null;
        if (parsed) {
          await Promise.all([
            settle(id, app, url, parsed.cell),
            ...(app === 'editor' ? [loadWorkers(parsed.apiOrigin)] : []),
          ]);
          return;
        }
        await Promise.all([
          settleOrRecord(app, url, result.ok ? failure('format') : result.failure),
          ...(app === 'editor' ? [settleOrRecord('workers', null, failure('no-address'))] : []),
        ]);
      })
    );
  };

  onUpdate(snapshot());
  await Promise.all(targets.map(loadEnvironment));
}
