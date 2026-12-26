import type { EnvironmentTracker } from '../tracking/EnvironmentTracker.js';
import type { SebMode } from '../core/mode.js';

/**
 * 試験の解錠の前に、入力環境を確かめる (#1325 / ADR-1024)。結果は開始画面に出すだけで、解錠は止めず、記録もしない
 * (解錠の前にはチェーンが無い。証明に残るのは、始めた直後に確かめ直した `environmentProbe` と `sebAbsent`)。
 */

/** 開始画面に出すこと。条件どおりなら何も無い */
export type ExamEnvironmentFinding =
  /** 合わない: SEB の指定があるのに、SEB の外で開いた */
  | 'seb-outside'
  /** 確かめられない: 読み取りが失敗した、または `EXAM_ENVIRONMENT_TIMEOUT_MS` で終わらない */
  | 'not-checked'
  /** 参考: 自動操作の兆候。支援技術や、組織が管理するブラウザでも出うるので、「合わない」とは扱わない */
  | 'automation-signs';

/** これより長くかかる確認は待たず、確かめられなかったことにする */
export const EXAM_ENVIRONMENT_TIMEOUT_MS = 3000;

export interface ExamEnvironmentSource {
  /** 起動時に決めた SEB との関係。開き直すまで変わらないので、確かめ直しても同じになる (`core/mode.ts`) */
  sebMode: SebMode;
  /** いまの環境を読む。始めた後の `environmentProbe` と同じ読み取り (`EnvironmentTracker.probe`) を使う */
  probe: () => ReturnType<EnvironmentTracker['probe']> | Promise<ReturnType<EnvironmentTracker['probe']>>;
}

/** いまの環境を確かめる。投げず、`EXAM_ENVIRONMENT_TIMEOUT_MS` より長くは待たせない */
export async function checkExamEnvironment({
  sebMode,
  probe,
}: ExamEnvironmentSource): Promise<ExamEnvironmentFinding[]> {
  const data = await withinTimeout(async () => (await probe()).data);
  const findings: ExamEnvironmentFinding[] = [];
  if (sebMode === 'outside') findings.push('seb-outside');
  if (!data || data.status === 'failed') findings.push('not-checked');
  if (data && (data.webdriver === true || data.automationGlobals.length > 0)) findings.push('automation-signs');
  return findings;
}

async function withinTimeout<T>(read: () => Promise<T>): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), EXAM_ENVIRONMENT_TIMEOUT_MS);
  });
  try {
    return await Promise.race([read(), timeout]);
  } catch (error) {
    console.error('[examEnvironment] Check failed:', error);
    return null;
  } finally {
    clearTimeout(timer);
  }
}
