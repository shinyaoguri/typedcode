#!/usr/bin/env node
/**
 * @typedcode/verify-cli - Typing proof file verifier
 *
 * Usage: typedcode-verify <file.json|file.zip>... [--mode <m>] [--exam-package <f>] [--submitted-at <ISO>]
 *                          [--class-package <f>] [--analysis-json <f>] [--result-json <f>]
 */

import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { declaresNewFormat } from './verify.js';
import { loadExternalAnalyzers } from './analyzers.js';
import { createDirNamer } from './extractSources.js';
import { formatMultiSummary, printError, printUsage } from './output.js';
import { createInputRecords, verifyInput } from './verifyInput.js';
import {
  parseExamPackageManifestResult,
  parseExamPackageV2,
  defaultAnalyzers,
  readClassPackage,
  type AnyClassPackage,
  type VerificationMode,
  type Analyzer,
} from '@typedcode/shared';

import { findFlagError, flagValue, flagValues, nonFlagArgs } from './args.js';

function parseModeFlag(args: string[]): VerificationMode {
  const value = flagValue(args, '--mode');
  if (value === undefined) return 'full';
  if (value === 'fast' || value === 'audit' || value === 'full') return value;
  throw new Error(`Invalid --mode value: ${value}. Use fast | audit | full.`);
}

/** 問題パッケージの版が読める版と違うときの案内 (`newer` = この verifier より新しい形式) */
function formatVersionHint(newer: boolean | undefined): string {
  return newer
    ? 'Use an up-to-date verify-cli.'
    : 'This package predates the supported format; ask the exam administrator for a new one.';
}

async function main(): Promise<void> {
  // fail-closed (#315): 既定は失敗。0 に下ろすのは `--help` と成功の集計だけ。
  // 終了は自然終了 (#283) なので、解決しない Promise (外部 analyzer など) で途中のまま
  // イベントループが空になると、ここで立てた値のまま終わる。既定 0 だと改ざん proof が exit 0 になる。
  process.exitCode = 1;
  const args = process.argv.slice(2);

  if (args.length === 0 || args.includes('--help') || args.includes('-h')) {
    printUsage();
    process.exitCode = args.length === 0 ? 1 : 0;
    return;
  }

  // 未知フラグ・タイポ・値欠落は黙殺せず usage error (#148)。
  // タイポでセキュリティゲート (--require-root-anchor 等) が無効のまま exit 0 になるのを防ぐ。
  const flagError = findFlagError(args);
  if (flagError !== null) {
    printError(flagError);
    printUsage();
    process.exitCode = 1;
    return;
  }

  const mode = parseModeFlag(args);
  const positional = nonFlagArgs(args);
  if (positional.length === 0) {
    printError('No proof file given.');
    printUsage();
    process.exitCode = 1;
    return;
  }
  // anchoring 密度 gate (ADR-0016): boolean フラグ。指定すると密度が疎な proof を fail させる。
  const requireAnchorDensity = args.includes('--require-anchor-density');

  // root アンカー gate (ADR-0017): boolean フラグ。指定すると root 未アンカー proof を fail させる。
  const requireRootAnchor = args.includes('--require-root-anchor');

  // 受理ポリシー (#296 / ADR-0043): 署名 cp の存在・最終イベントへの署名を受理条件にする。
  // 違反は整合性の失敗と分けて `--- Acceptance policy ---` に出し、exit 1 にする。
  const requireSignedCheckpoints = args.includes('--require-signed-checkpoints');
  const requireTerminalAnchor = args.includes('--require-final-anchor');

  // 監視証拠の要件 (#722 / ADR-0061): その proof のチェーンが記録した画像がそろうこと・画面共有の記録があること。
  // 既定は従来どおり warning だけ。違反は受理ポリシーの違反 (整合性とは別) として出し、exit 1 にする。
  const requireScreenshots = args.includes('--require-screenshots');
  const requireScreenShare = args.includes('--require-screen-share');
  // SEB の要件 (#1053 / ADR-0064): SEB の記録が、--exam-package の Config Key にすべて合うこと。形は監視証拠の要件と同じ。
  const requireSeb = args.includes('--require-seb');
  // 入力条件の要件 (#1324 / ADR-1017): 記録が、--exam-package の指定した貼り付けと入力の補助の条件に合うこと。
  const requireInputConditions = args.includes('--require-input-conditions');

  // staging の鍵 (#321): 既定では staging の Worker が署名した token / 署名 cp を時刻証拠に数えない。
  // staging で作った proof を staging の鍵込みで確かめるとき (staging の E2E など) だけ明示する。
  const allowStagingKeys = args.includes('--allow-staging-keys');
  // beta の鍵 (#845): 同じく既定では数えない。beta 環境で作った proof を確かめるときだけ明示する (staging とは独立)。
  const allowBetaKeys = args.includes('--allow-beta-keys');

  // 分析レポートの JSON 出力 (ADR-0009): 評価ハーネス/集計スクリプトの機械可読な入口。
  // advisory であって判定ではない — exit code には一切影響しない。
  const analysisJsonPath = flagValue(args, '--analysis-json');

  // 検証の結論の JSON 出力 (#588): proof ごとに「どの検査で落ちたか」(failedCheck) まで載せる。
  // e2e が stdout の文言ではなくこれを assert する。読めなかった入力も載る。advisory・exit code 非干渉。
  const resultJsonPath = flagValue(args, '--result-json');

  // Tier A バンドル出力 (ADR-0024): content-free な {ProcessSummary, Analysis, Assurance}
  // をファイルへ。コホート基準 (ADR-0025) の入力フォーマット。advisory・exit code 非干渉。
  const analysisBundlePath = flagValue(args, '--analysis-bundle');

  // Tier S 集計バンドル (ADR-0024 Amendment, #304): Tier A から数値とカテゴリだけを allowlist で
  // 書き出す (自由記述・ファイル名・event index なし)。研究・集計向け。advisory・exit code 非干渉。
  const aggregateBundlePath = flagValue(args, '--aggregate-bundle');

  // 提出物の書き出し (#409): ZIP の proof ごとに submitted / verified / report.json を書く。
  // 検証の判定には触れない (書き出しの失敗だけ exit 1 に倒す)。元のソースと既存のファイルは上書きしない。
  const extractSourcesDir = flagValue(args, '--extract-sources');
  const dirNamer = createDirNamer();

  // 外部アナライザ (ADR-0009 / プラットフォーム方針): 採点者/研究者が自前の Analyzer を
  // フォークせず差し込む口。`--analyzer <path>` 反復可、`--no-default-analyzers` で既定を外す。
  // すべて advisory — exit code には一切影響しない。
  const analyzerPaths = flagValues(args, '--analyzer');
  const noDefaultAnalyzers = args.includes('--no-default-analyzers');
  let analyzers: readonly Analyzer[] | undefined;
  if (analyzerPaths.length > 0 || noDefaultAnalyzers) {
    if (noDefaultAnalyzers && analyzerPaths.length === 0) {
      printError('--no-default-analyzers requires at least one --analyzer <path>.');
      process.exitCode = 1;
      return;
    }
    let external: Analyzer[];
    try {
      external = await loadExternalAnalyzers(analyzerPaths);
    } catch (err) {
      printError(err instanceof Error ? err.message : String(err));
      process.exitCode = 1;
      return;
    }
    analyzers = noDefaultAnalyzers ? external : [...defaultAnalyzers, ...external];
    const names = analyzers.map((a) => `${a.id}@${a.version}`).join(', ');
    console.log(`Analyzers: ${names}${noDefaultAnalyzers ? ' (defaults disabled)' : ''}`);
  }

  // 試験モード (ADR-0006): 任意の問題パッケージ + 提出時刻
  const examPackagePath = flagValue(args, '--exam-package');
  const submittedAtRaw = flagValue(args, '--submitted-at');
  let submittedAtMs: number | undefined;
  if (submittedAtRaw !== undefined) {
    submittedAtMs = Date.parse(submittedAtRaw);
    if (Number.isNaN(submittedAtMs)) {
      printError(`Invalid --submitted-at value: ${submittedAtRaw}. Use an ISO 8601 timestamp.`);
      process.exitCode = 1;
      return;
    }
    // #218: --submitted-at は time-box (advisory) の判定にしか使われず、time-box は package の
    // manifest にしか無い。単独で渡しても黙って捨てられるので、その旨を出す (advisory なので
    // exit code は変えない — 束縛ゲートの無効化とは性質が違う)。
    if (examPackagePath === undefined) {
      console.warn(
        'Warning: --submitted-at has no effect without --exam-package (the time-box comes from the package).'
      );
    }
  }

  // 問題パッケージ (.tcexam / exam-package@2) の読込・パース (任意)。全入力に共通で適用するので一度だけ読む。
  // 読めない・不正なら、どの入力も検証できないので全体を失敗にする。
  // 形式は中身で分ける (#933): `kind` / `specVersion` を持てば新形式 (exam-package@2)、無ければ
  // legacy の `.tcexam`。新形式の違う版は、壊れたファイルではなく「対応していない版」と言う (#1403)。
  // ここでは形だけを確かめ、束縛の検証は proof ごとに shared の `verifyProofBySpec` が行う (#995)。
  let examPackage: unknown;
  if (examPackagePath !== undefined) {
    try {
      const raw = await readFile(resolve(examPackagePath), 'utf-8');
      const json: unknown = JSON.parse(raw);
      if (declaresNewFormat(json)) {
        const parsed = parseExamPackageV2(json);
        if (!parsed.ok) {
          const { code, path, unsupportedVersion } = parsed;
          // code・path は shared の固定の語彙、版は検査済みの整数 (パッケージ由来の文字列を含まない)
          printError(
            unsupportedVersion === undefined
              ? `Invalid exam package (exam-package@2): ${code}${path ? ` at ${path}` : ''}. (${examPackagePath})`
              : `Unsupported exam package (exam-package@${unsupportedVersion}): ${formatVersionHint(unsupportedVersion > 2)} (${examPackagePath})`
          );
          process.exitCode = 1;
          return;
        }
      } else {
        const parsed = parseExamPackageManifestResult(json);
        if (!parsed.ok) {
          // #223: 「壊れている」と「この verifier より新しい形式」を出し分ける (reason は shared の固定文言)。
          const hint = parsed.code === 'unsupportedFormatVersion' ? ` ${formatVersionHint(parsed.newer)}` : '';
          // printError は 200 字で切り詰めるので、理由と案内を先に、(長くなりうる) パスを最後に置く。
          printError(`Invalid exam package (.tcexam): ${parsed.reason}.${hint} (${examPackagePath})`);
          process.exitCode = 1;
          return;
        }
      }
      examPackage = json;
    } catch (error) {
      printError(error instanceof Error ? error.message : String(error));
      process.exitCode = 1;
      return;
    }
  }

  // 授業の配布物の原本 (.tcclass。ADR-0715 / #1258): 提出 ZIP の教材の一覧 (attachments.json) を proof ごとに照合する。
  // 照合は参考の表示で、valid も exit code も変えない。読めない・不正なら、渡した照合ができないので全体を失敗にする
  // (--exam-package と同じ)。
  const classPackagePath = flagValue(args, '--class-package');
  let classPackage: AnyClassPackage | undefined;
  if (classPackagePath !== undefined) {
    try {
      const read = readClassPackage(JSON.parse(await readFile(resolve(classPackagePath), 'utf-8')));
      if (!read.ok) {
        // reason は shared の固定の語彙。printError は 200 字で切り詰めるので、パスを最後に置く
        const hint = read.reason === 'newer-version' ? ' Use an up-to-date verify-cli.' : '';
        printError(`Invalid class package (.tcclass): ${read.reason}.${hint} (${classPackagePath})`);
        process.exitCode = 1;
        return;
      }
      classPackage = read.package;
    } catch (error) {
      printError(error instanceof Error ? error.message : String(error));
      process.exitCode = 1;
      return;
    }
  }

  // 位置引数はすべて検証する (#294)。入力ごとの読込・パース・拡張子の失敗は全体を落とさず、
  // summary に失敗として積んで残りの入力へ進む。1 件でも失敗なら最後に exit 1。
  // 入力 1 つの読み込み・検証・表示は verifyInput.ts (#1260。読み込みと照合は @typedcode/verifier の 1 本を通す)。
  const records = createInputRecords();
  const inputOptions = {
    multiInput: positional.length > 1,
    verify: {
      mode,
      examPackage,
      submittedAtMs,
      requireAnchorDensity,
      requireRootAnchor,
      requireSignedCheckpoints,
      requireTerminalAnchor,
      requireScreenshots,
      requireScreenShare,
      requireSeb,
      requireInputConditions,
      allowStagingKeys,
      allowBetaKeys,
      analyzers,
    },
    extractSourcesDir,
    dirNamer,
    classPackage,
    analysisBundle: analysisBundlePath !== undefined,
    aggregateBundle: aggregateBundlePath !== undefined,
  };
  for (const input of positional) {
    await verifyInput(input, inputOptions, records);
  }
  const { summary, extractFailures } = records;

  try {
    // --analysis-json: AnalysisReport を機械可読でファイルへ (advisory、exit code 非干渉)。
    // 読めなかった入力は分析が無いので載らない (失敗は summary と exit code に出る)。
    if (analysisJsonPath !== undefined) {
      await writeFile(resolve(analysisJsonPath), JSON.stringify(records.analyses, null, 2), 'utf-8');
      console.log(`\nAnalysis report written to ${analysisJsonPath}`);
    }

    // --result-json: 検証の結論 (failedCheck まで) を機械可読でファイルへ (#588)。
    // analysis-json と違い読めなかった入力も `failedCheck: 'unreadable'` で載る。advisory・exit code 非干渉。
    if (resultJsonPath !== undefined) {
      await writeFile(resolve(resultJsonPath), JSON.stringify(records.results, null, 2), 'utf-8');
      console.log(`\nVerification result written to ${resultJsonPath}`);
    }

    // --analysis-bundle: Tier A バンドル群 (ProcessSummary + Analysis + Assurance、content-free)
    // を機械可読でファイルへ。コホート基準 (ADR-0025) の入力。advisory・exit code 非干渉。
    if (analysisBundlePath !== undefined) {
      await writeFile(resolve(analysisBundlePath), JSON.stringify(records.bundles, null, 2), 'utf-8');
      console.log(`\nAnalysis bundle (Tier A) written to ${analysisBundlePath}`);
    }

    // --aggregate-bundle: Tier S 集計バンドル群 (数値とカテゴリだけ。filename なし)。advisory・exit code 非干渉。
    if (aggregateBundlePath !== undefined) {
      await writeFile(resolve(aggregateBundlePath), JSON.stringify(records.aggregates, null, 2), 'utf-8');
      console.log(`\nAggregate bundle (Tier S) written to ${aggregateBundlePath}`);
    }

    if (summary.length > 1) {
      console.log(formatMultiSummary(summary));
    }

    process.exitCode = summary.every((s) => s.valid) && extractFailures === 0 ? 0 : 1;
  } catch (error) {
    printError(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}

main();
