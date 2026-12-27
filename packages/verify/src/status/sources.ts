/**
 * 状況ページ (#1506) の取得。各環境の `version.json` と Worker の `/health`、GitHub の公開 API を読み、読めたものから順に
 * `onUpdate` へ渡す。1 つの失敗はその欄だけの「取得できない」になり、ほかの欄を止めない。
 *
 * GitHub の公開 API は匿名では 1 時間に 60 回までなので、main との差は同じコミットに 1 回だけ、配信の記録は要るときだけ読む。
 * main のコミットの一覧は `history.ts` が読む。
 */

import type { EnvironmentTarget } from './environments.js';
import type { MainHistory } from './history.js';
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
import { failure, GITHUB_API, type ReadJson } from './request.js';

/** 配信の記録をさかのぼる件数。失敗した配信が続いても、匿名の回数の上限を使い切らないように抑える */
const MAX_DEPLOYMENTS = 10;

export interface LoadStatusOptions {
  readonly targets: readonly EnvironmentTarget[];
  readonly onUpdate: (snapshot: StatusSnapshot) => void;
  readonly read: ReadJson;
  /** main の先頭を決める一覧 */
  readonly history: MainHistory;
}

/** 全部の欄を読む。欄が 1 つ決まるたびに、その時点の全体を `onUpdate` に渡す */
export async function loadStatus({ targets, onUpdate, read, history }: LoadStatusOptions): Promise<void> {
  let main: StatusSnapshot['main'] = { kind: 'loading' };
  const cells = new Map<string, { url: string | null; cell: Cell }>();
  const distances: { commit: string; distance: MainDistance; done: Promise<void> }[] = [];
  const keyOf = (environment: EnvironmentId, app: AppId) => `${environment}/${app}`;

  const snapshot = (): StatusSnapshot => ({
    main,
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
    // 途中で main が進んでも数がずれないよう、先に決めた先頭と比べる。先頭が分からないときだけ、枝の名前で比べる
    const head = await history.head;
    const target = head.kind === 'known' ? head.commit : 'main';
    // 2 ページ目を頼むと、使わない差分の本文 (1 MB を超えうる) が付かない
    const result = await read(`${GITHUB_API}/compare/${commit}...${target}?per_page=1&page=2`);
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

  /** その環境の最新の成功した配信が、`version.json` を持たない版なら、その記録 */
  const readRecord = async (environment: EnvironmentId): Promise<RecordedCell | null> => {
    const list = await read(`${GITHUB_API}/deployments?environment=${environment}&per_page=${MAX_DEPLOYMENTS}`);
    const deployments = list.ok ? parseDeployments(list.body) : null;
    for (const deployment of deployments ?? []) {
      const statuses = await read(`${GITHUB_API}/deployments/${deployment.id}/statuses?per_page=100`);
      const latest = statuses.ok ? parseLatestState(statuses.body) : null;
      // 状態を読めない配信を飛ばすと、それより古い配信を最新と言うことになる
      if (latest === null) return null;
      if (latest.state === 'success') return recordedCell(deployment, latest.at);
    }
    return null;
  };

  const loadEnvironment = async ({ id, origins, recordedUrls }: EnvironmentTarget): Promise<void> => {
    let record: Promise<RecordedCell | null> | undefined;
    /** `version.json` を読めなかった配信を、記録があればそれで補う */
    const settleOrRecord = async (app: AppId, url: string | null, unavailable: Failure): Promise<void> => {
      if (recordedUrls) {
        record ??= readRecord(id);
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
  const readHead = async (): Promise<void> => {
    main = await history.head;
    onUpdate(snapshot());
  };
  await Promise.all([readHead(), ...targets.map(loadEnvironment)]);
}
