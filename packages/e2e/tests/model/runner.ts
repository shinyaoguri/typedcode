import { writeFile } from 'node:fs/promises';
import type { Browser, BrowserContext, TestInfo } from '@playwright/test';
import * as fc from 'fast-check';
import { type ModelCheckFailure, modelEnv, runModelCheck } from '../../scripts/model-check.mjs';
import { type EditorDriver, type EditorModel, AddTab, editorCommandArbitraries } from './editorModel.js';
import { PlaywrightEditorDriver } from './playwrightDriver.js';

/**
 * model-based E2E (#436) の実行と失敗の報告。
 *
 * 1 本の列 = 新しいブラウザコンテキストで `openCasualFresh()` → コマンド列 (各手の後にモデルと突き合わせ) →
 * 全タブ export の検証。列ごとにコンテキストを作り直すのは、同じページで `openCasualFresh()` を
 * 繰り返しても前の列の状態が残るため (URL を開くだけで保存データを消す仕組みは無い。#323。各 spec は
 * 新しいコンテキストで始まるので普段は表に出ない)。縮約は同じ列を何度も流し直すので、列どうしが独立でないと
 * 縮約が壊れる。
 * fast-check の回し方と合否 (時間切れで予定の本数に届かなければ、反例が無くても落とす。#1075) は
 * scripts/model-check.mjs。ここはブラウザで 1 列を流す処理と、失敗の報告を持つ。
 * 失敗したら fast-check が操作列を縮約し、シード・path・縮約後の操作列と、同じ列を再実行するコマンドを
 * テスト出力と `model-failure.md` (テストの出力ディレクトリ。nightly はこれを Issue に集める) に出す。
 * 時間切れで予定の本数に届かなかったときも、完了本数・予定本数・シードと再実行のコマンドを同じ所に出す。
 *
 * 再実行の入口 (環境変数。どのテストでも効く。読み取りは scripts/model-check.mjs の `modelEnv`):
 *   FC_SEED / FC_PATH / FC_REPLAY_PATH  fast-check の seed・path と fc.commands の replayPath
 *   FC_STEPS / FC_RUNS                  列の長さ (maxCommands) と本数 (numRuns)。1 以上
 *   FC_NO_SHRINK=1                      縮約せず最初の失敗で止める (調査用)
 */
export interface ModelRunOptions {
  /** 列ごとに新しいコンテキストを作る元 (config の `use` の設定 = baseURL・クリップボード権限を引き継ぐ) */
  browser: Browser;
  testInfo: TestInfo;
  /** `-g` で再実行するときにこのテストだけを選べる、タイトル中の一意な語 */
  grepToken: string;
  seed: number;
  steps: number;
  runs: number;
  /**
   * 列と縮約を合わせた fast-check の持ち時間。超えたら走っている列も待たずに打ち切る。反例があればそこまでの
   * 最小の反例で、無ければ (予定の本数に届かなかったので) 完了本数と予定本数で落ちる (#1075)
   */
  timeLimitMs: number;
  /**
   * 失敗したら縮約するか。false なら最初の失敗で止めて縮約前の列を報告する (PR ゲートの retry。#771)。
   * FC_NO_SHRINK=1 はどちらでも縮約しない
   */
  shrink: boolean;
  /** `@nightly` のテストか (再実行コマンドに NIGHTLY=1 を付ける) */
  nightly: boolean;
}

/** 1 本の列 (fc.commands が生成する手の並び) */
type Commands = Iterable<fc.AsyncCommand<EditorModel, EditorDriver, false>>;

export async function runModelBased(o: ModelRunOptions): Promise<void> {
  const env = modelEnv();
  let context: BrowserContext | null = null;
  /** fast-check が戻った後か (時間切れで打ち切られ、結果を捨てられた列がまだ走っていれば、コンテキストを閉じて止める) */
  let checkEnded = false;
  /** 落ちた列の操作ログ (列の番号ごと)。報告するのは反例の値を流した列のもの (`failingRunNo`) */
  const failingLogs = new Map<number, string[]>();
  console.log(
    `[model] seed=${o.seed} steps=${o.steps} runs=${o.runs}` +
      (env.path ? ` path=${env.path}` : '') +
      (env.replayPath ? ` replayPath=${env.replayPath}` : '')
  );

  await runModelCheck<Commands>({
    // size: 'max' で列の長さを maxCommands まで散らす (既定の small だと 15 手を指定しても 10 手前後で終わる)
    arbitrary: fc.commands(editorCommandArbitraries(), {
      maxCommands: o.steps,
      size: 'max',
      replayPath: env.replayPath,
    }),
    runSequence: async (cmds, runNo) => {
      // 列ごとに新しいコンテキスト (#446 の回避。上の説明を参照)
      await context?.close();
      context = await o.browser.newContext();
      const driver = new PlaywrightEditorDriver(await context.newPage());
      let model: EditorModel | undefined;
      try {
        await fc.asyncModelRun(async () => {
          model = await driver.start(`#${runNo}`);
          return { model, real: driver };
        }, cmds);
        await finish(model!, driver);
      } catch (e) {
        if (checkEnded) {
          driver.log('stopped: cut off by the time limit (fast-check discarded this run)');
        } else {
          driver.log(`FAILED: ${errorText(e)}`);
          failingLogs.set(runNo, [...driver.lines]);
        }
        throw e;
      }
    },
    seed: o.seed,
    runs: o.runs,
    timeLimitMs: o.timeLimitMs,
    shrink: o.shrink && !env.noShrink,
    path: env.path,
    // 時間切れで打ち切られた列は裏で走り続けるので、報告の前にそのコンテキストを閉じて止める
    afterRuns: async () => {
      checkEnded = true;
      await context?.close();
    },
    report: async (failure) => {
      if (failure.details.interrupted) {
        console.log(
          `[model] interrupted after ${o.timeLimitMs}ms (runs=${failure.details.numRuns}, failed=${failure.details.failed})`
        );
      }
      const report =
        failure.kind === 'counterexample'
          ? formatReport(o, failure.details, failingLogs.get(failure.failingRunNo ?? -1) ?? [])
          : formatIncompleteReport(o, failure, env);
      console.log(report);
      const reportPath = o.testInfo.outputPath('model-failure.md');
      await writeFile(reportPath, report);
      await o.testInfo.attach('model-failure.md', { path: reportPath, contentType: 'text/markdown' });
      return report;
    },
  });
}

/** 失敗の要約 (expect の差分まで。呼び出し履歴は落とす)。 */
function errorText(e: unknown): string {
  const text = (e instanceof Error ? e.message : String(e)).replace(ANSI, '');
  return text.split('\nCall Log:')[0]!.split('\n').slice(0, 40).join('\n');
}

/**
 * 列の最後: 全タブを export して verify-cli で検証し、proof (と `tab-switches.json`) と保存データをモデルと突き合わせる。
 * タブ 0 本 (全部閉じてウェルカム) で終わった列は、ウェルカム画面からタブを 1 本足してから export する
 * (export するものが無いと検証が空振りになるため)。足した手は縮約後の操作列には出ない (操作ログには出る)。
 */
async function finish(model: EditorModel, driver: PlaywrightEditorDriver): Promise<void> {
  if (model.tabs.length === 0) {
    driver.log('finish: no tabs left, adding one from the welcome screen');
    await new AddTab().run(model, driver);
  }
  driver.log('finish: ExportAllTabs()');
  await driver.exportAllTabsAfterSync(model);
  // 保存データ (tabs レコードの集合・内容・保存されたチェーン) もモデルと一致する (#616)
  driver.log('finish: expectStoredStateMatches()');
  await driver.expectStoredStateMatches(model);
}

// biome-ignore lint/suspicious/noControlCharactersInRegex: ANSI のエスケープ列を落とすための意図した制御文字
const ANSI = /\u001b\[[0-9;]*m/g;

function formatReport(o: ModelRunOptions, details: fc.RunDetails<[Commands]>, failingLog: readonly string[]): string {
  const commands = details.counterexample ? String(details.counterexample[0]) : '(none)';
  const replayPath = /replayPath="([^"]*)"/.exec(commands)?.[1];
  const error =
    details.errorInstance instanceof Error
      ? (details.errorInstance.stack ?? details.errorInstance.message)
      : String(details.errorInstance);
  return [
    `### model-based E2E failure: ${o.testInfo.title}`,
    '',
    `- seed: \`${details.seed}\``,
    `- path: \`${details.counterexamplePath ?? ''}\``,
    `- shrinks: ${details.numShrinks}${details.interrupted ? ' (interrupted by the time limit: may not be minimal)' : ''}${o.shrink ? '' : ' (not shrunk on this attempt: see the first attempt for the shrunk sequence)'}`,
    '',
    '縮約後の操作列 (実行された手だけ):',
    '',
    '```',
    commands,
    '```',
    '',
    '再実行:',
    '',
    '```sh',
    rerunCommand(o, { seed: details.seed, path: details.counterexamplePath ?? '', replayPath }),
    '```',
    '',
    '<details><summary>エラー</summary>',
    '',
    '```',
    error.replace(ANSI, ''),
    '```',
    '',
    '</details>',
    '',
    '<details><summary>反例の列の操作ログ</summary>',
    '',
    '```',
    ...failingLog,
    '```',
    '',
    '</details>',
    '',
  ].join('\n');
}

/**
 * 時間切れで予定の本数に届かなかった (反例は無い) ときの報告 (#1075)。同じシードで流し直すと、打ち切られた列から
 * 先を確かめられる (列の生成はシードで決まる)。
 */
function formatIncompleteReport(
  o: ModelRunOptions,
  failure: Extract<ModelCheckFailure<Commands>, { kind: 'incomplete' }>,
  env: { path?: string; replayPath?: string }
): string {
  return [
    `### model-based E2E incomplete: ${o.testInfo.title}`,
    '',
    `- seed: \`${failure.details.seed}\``,
    '',
    failure.message,
    '',
    '再実行:',
    '',
    '```sh',
    rerunCommand(o, { seed: failure.details.seed, path: env.path, replayPath: env.replayPath }),
    '```',
    '',
  ].join('\n');
}

/** 同じ列を流し直すコマンド (path・replayPath は有るときだけ付ける。反例の報告は空の path も付ける)。 */
function rerunCommand(o: ModelRunOptions, at: { seed: number; path?: string; replayPath?: string }): string {
  const env = [
    `FC_SEED=${at.seed}`,
    ...(at.path !== undefined ? [`FC_PATH=${at.path}`] : []),
    ...(at.replayPath ? [`FC_REPLAY_PATH='${at.replayPath}'`] : []),
    `FC_STEPS=${o.steps}`,
    `FC_RUNS=${o.runs}`,
    ...(o.nightly ? ['NIGHTLY=1'] : []),
  ].join(' ');
  return `${env} npm run test -w @typedcode/e2e -- tests/model/model-based.spec.ts -g '${o.grepToken}'`;
}
