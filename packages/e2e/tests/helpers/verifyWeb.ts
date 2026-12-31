import { readFile } from 'node:fs/promises';
import { basename } from 'node:path';
import type { Locator, Page } from '@playwright/test';
import { expect } from '@playwright/test';
import {
  DISPLAYED_REPLAY_CANDIDATES,
  displayedIssueIntervals,
  inputOriginOf,
  replayCandidates,
  type CheckpointReceiptSummary,
  type CoverageIntervalSummary,
  type RecordedOperations,
} from '@typedcode/shared';
import { listProofEntries, type EditorApp } from './app.js';
import type { CliResultEntry, CliResultWithVerdicts, MonitoringObservationValues } from './verifyCli.js';

/**
 * 検証 Web (`packages/verify`) を Playwright から駆動するページオブジェクト。
 *
 * 判定は **data-* の状態契約だけ** を読む (verify/AGENTS.md「状態契約」、ADR-0034)。
 * 翻訳テキスト・色クラス・見た目には依存しない。契約の表と値域を変えるときはこのファイルも
 * 同じ PR で直すこと。
 *
 * `VerifyWebApp` は検証 Web を開き、`#file-input` に ZIP / proof JSON を渡して、`data-*` の状態契約だけを読む。
 * verify-web 系の spec が共有する手順 (`typeAndExport` / `expectWebCliParity` / `proofNames`) もここに置く。
 */

/**
 * `.file-item` / `.tab` の `data-status` (VerificationController が決めた値)。`cancelled` は利用者が
 * 検証をキャンセルした (未検証。判定ではない。#331)。待ちの観点では確定 (settled) に数える。`noted` は、合わない所は無いが
 * 確かめていないことがある (署名の無い練習の記録・fast で PoSW を省いた記録など。合否では success / warning と同じ合格。#1441)。
 */
export type VerifyFileStatus = 'pending' | 'verifying' | 'success' | 'noted' | 'warning' | 'error' | 'cancelled';

/** 検証モード (`?mode=`)。e2e の既定は fast (PoSW full は happy-path の 1 本だけ = 不変条件 4)。 */
export type VerifyMode = 'fast' | 'audit' | 'full';

export interface VerifyFileState {
  /** `data-filename` (表示名。ZIP 内のファイルはベース名)。 */
  filename: string;
  status: VerifyFileStatus;
}

/**
 * 1 ファイルを選択した状態で読んだ判定。属性が付いていない (= 判定を表示していない) ものは null。
 * 検証自体が失敗したファイル (status `error`・結果なし) では assurance / level が null になりうる。
 */
export interface VerifyVerdict extends VerifyFileState {
  /** `#assurance-strip[data-integrity]`: proven / partial / failed / not-evaluated */
  integrity: string | null;
  /** `#assurance-strip[data-temporal]`: anchored / partial / unanchored / exam-t0 */
  temporal: string | null;
  /** `#assurance-strip[data-pure-typing]`: 'true' / 'false' (advisory) */
  pureTyping: string | null;
  /** `#assurance-strip[data-input-origin]`: pure-typing / external / unverified-internal-paste / mixed / not-evaluated (advisory) */
  inputOrigin: string | null;
  /** `#result-status-icon[data-level]`: verified / noted / partial / failed (TrustCalculator) */
  level: string | null;
  /** `#tabbar .editor-tab[data-filename]` の `data-status` (サイドバーと同じ値のはず)。タブが無ければ null。 */
  tabStatus: VerifyFileStatus | null;
}

/**
 * 結果パネルの最上部の 2 つの文の状態契約 (#1441)。判定を出していなければすべて null (`time` は、検査していない記録でも null)。
 * `finding` = 整合性の文の種類、`brokenAt` = 連結が切れたイベントの番号、`time` = 時刻の文の種類 (`data-temporal` と同じ値)
 */
export interface VerifyHeadline {
  finding: string | null;
  brokenAt: number | null;
  time: string | null;
}

/** 結果パネルの「仕様と言語の履歴」カードの状態契約 (`#card-spec[data-spec]`・`.language-history-item[data-sequence][data-language]`。#934) */
export interface VerifySpecInfo {
  /** 仕様の識別子 (shared の `SpecId` の値そのもの)。legacy の proof では null (カードを出さない) */
  spec: string | null;
  /** 言語の切り替えの履歴 (チェーンの順) */
  languageHistory: Array<{ sequence: number; language: string }>;
  /** `unavailable` = 規則に合わず導けなかった / `empty` = 記録が 0 件 / null = 通常 */
  historyState: string | null;
}

/**
 * 結果パネルの「授業の教材の照合」カードの状態契約 (`#card-class-materials` の `data-*`。#1258)。カードを出していなければ `state` は null。
 * `compared` 以外では `code` から下が空
 */
export interface VerifyClassMaterials {
  state: string | null;
  code: string | null;
  listing: string | null;
  missing: string[];
  extra: string[];
  changed: string[];
  /** 生成物。一覧にこの proof が載っていなければ null。`files` は画面に並べた名前 (多ければ先頭だけ) */
  outputs: { status: string; source: string; files: string[] } | null;
}

/** verify-cli の `--result-json` の `classMaterials` を、カードの状態契約と同じ形にする (#1258) */
export function classMaterialsFromCli(check: CliResultEntry['classMaterials']): VerifyClassMaterials {
  if (!check) throw new Error('verify-cli returned no classMaterials (--class-package was not given?)');
  const { missing = [], extra = [], changed = [] } = check.differences ?? {};
  const outputs = check.outputs && {
    status: check.outputs.status,
    source: check.outputs.source,
    files: check.outputs.files.map((file) => file.path),
  };
  return {
    state: 'compared',
    code: check.code,
    listing: check.listing,
    missing,
    extra,
    changed,
    outputs: outputs ?? null,
  };
}

/**
 * 結果パネルの「操作の記録」カードの状態契約 (`#card-recorded-operations[data-state]` と中の `data-*`。#1145・#1146)。
 * `state` が `available` 以外 (この版では記録しない・検査を通らなかった) では中身が無い。
 */
export interface VerifyRecordedOperations {
  state: string | null;
  /** 答案の文字の由来。`state` は `counted` / `not-counted` (数えられなかった。0 文字ではない) / null (節が無い) */
  characterOrigins: {
    state: string | null;
    /** `total` と、区分ごとの累計と残り */
    counts: Record<string, { inserted: number; remaining: number }>;
    /** 内部コピーのうち、写した元が外部のもの。内部コピーが無ければ null */
    copiedFromOutside: { inserted: number; remaining: number } | null;
  };
  editCauses: Array<{ kind: string; edits: number; insertedChars: number }>;
  replacementSources: Array<{ source: string; edits: number; insertedChars: number }>;
  /** 検索と置換 (記録の順)。`texts` は検索語・置換の文字列として出した文字 (空の文字列は出さない) */
  findReplace: Array<{
    action: string;
    eventIndex: number;
    texts: string[];
    querySource: string;
    replacementSource: string | null;
    matchCount: string | null;
  }>;
  /** 何を何に置き換えたかの記録が無い置換 */
  unrecorded: Array<{ eventIndex: number; edits: number }>;
  screenshotFailures: number | null;
  lastProbe: { eventIndex: number; trigger: string; status: string } | null;
}

/**
 * 「時刻アンカー」カードの中の、署名 cp を受け取った記録の節の状態契約 (`#checkpoint-receipts[data-state]` と中の `data-*`。#1147)。
 * `state` が `available` 以外 (この版では記録しない・記録なし・検査を通らなかった) では、件数も区間も無い。
 */
export interface VerifyCheckpointReceipts {
  state: string | null;
  /** 受領の数 (下界に数えないものを含む)。中身が無ければ null */
  count: number | null;
  /** 区間の総数。並べるのは 2 つの発行の間が長い数件だけなので、`intervals` より多いことがある */
  totalIntervals: number;
  /** 並べた区間 (記録の順)。`after` / `before` は発行の cp の番号 (無い側は `none`)、`times` は文言に出した発行の時刻 */
  intervals: Array<{ from: number; to: number; after: string; before: string; times: string[] }>;
  /** 対応する署名 cp が proof に無く、下界に数えない受領の数 */
  missingCheckpoint: number;
  /** 署名 cp の鍵の環境を信頼しないので、下界に数えない受領の数 */
  untrustedEnvironment: number;
}

/** verify-cli の `--result-json` の `checkpointReceipts` (区間は全件) を、カードに並ぶ分の状態契約の形に直す。 */
export function checkpointReceiptsFromCli(receipts: CheckpointReceiptSummary | undefined): VerifyCheckpointReceipts {
  const available = receipts?.status === 'available' ? receipts : null;
  const intervals = available?.intervals ?? [];
  return {
    state: receipts?.status ?? null,
    count: available?.count ?? null,
    totalIntervals: intervals.length,
    intervals: displayedIssueIntervals(intervals).map(
      ({ fromEventIndex, toEventIndex, issuedAfter, issuedBefore }) => ({
        from: fromEventIndex,
        to: toEventIndex,
        after: String(issuedAfter?.checkpointIndex ?? 'none'),
        before: String(issuedBefore?.checkpointIndex ?? 'none'),
        times: [issuedAfter, issuedBefore].flatMap((issue) => (issue ? [issue.serverTimestamp] : [])),
      })
    ),
    missingCheckpoint: available?.missingCheckpointEventIndexes.length ?? 0,
    untrustedEnvironment: available?.untrustedEnvironmentEventIndexes.length ?? 0,
  };
}

/** verify-cli の `--result-json` の `recordedOperations` を、カードの状態契約の形に直す (`expect` で比べるため)。 */
export function recordedOperationsFromCli(operations: RecordedOperations | undefined): VerifyRecordedOperations {
  const available = operations?.status === 'available' ? operations : null;
  const probe = available?.lastEnvironmentProbe;
  const origins = available?.characterOrigins;
  const counted = origins && origins.origins.length > 0 ? origins : null;
  return {
    state: operations?.status ?? null,
    characterOrigins: {
      state: available ? (origins ? 'counted' : 'not-counted') : null,
      counts: counted
        ? Object.fromEntries([
            ['total', counted.total],
            ...counted.origins.map(({ origin, ...count }) => [origin, count] as const),
          ])
        : {},
      copiedFromOutside: counted?.origins.some((entry) => entry.origin === 'internalCopy')
        ? counted.internalCopySources.external
        : null,
    },
    editCauses: available?.editCauses ?? [],
    replacementSources: available?.replacementSources ?? [],
    findReplace: (available?.findReplace ?? []).map((entry) => ({
      action: entry.action,
      eventIndex: entry.eventIndex,
      texts: [entry.query.text, ...(entry.action === 'replace' ? [entry.replacement.text] : [])].filter(Boolean),
      querySource: entry.querySource,
      replacementSource: entry.action === 'replace' ? entry.replacementSource : null,
      matchCount: entry.action === 'replace' ? String(entry.matchCount ?? 'unknown') : null,
    })),
    unrecorded: (available?.unrecordedReplacements ?? []).map(({ eventIndexes }) => ({
      eventIndex: eventIndexes[0]!,
      edits: eventIndexes.length,
    })),
    screenshotFailures: available?.screenshotFailures.count ?? null,
    lastProbe: probe ? { eventIndex: probe.eventIndex, trigger: probe.trigger, status: probe.status } : null,
  };
}

/**
 * ステータスバーの検証集約 (`#queue-status[data-proof-*]`, #282)。noted と警告は passed に数える
 * (verify-cli の summary の `valid` と同じ軸)。判定が無い間 (検証中・proof 0 件) は属性が無いので null。
 * キャンセルした proof の件数 (`data-proof-cancelled`, #331) は passed にも failed にも入らず、`proofCancelled()` で読む
 * (この形を `toEqual` で比べている既存の spec を変えないため、別の読み手にしてある)。
 */
export interface VerifyProofSummary {
  total: number;
  passed: number;
  failed: number;
}

/**
 * ドラッグ & ドロップの落とし先 (#590)。`drop-zone` は何も入れていないときの案内パネル (WelcomePanel)、
 * `sidebar` はファイルを入れた後のサイドバー (Sidebar)。どちらも `dataTransfer.files` を `#file-input` と
 * 同じ取込 (AppController.handleFilesSelected) へ渡す。
 */
export type VerifyDropTarget = 'drop-zone' | 'sidebar';

/**
 * `openFolder` / `overwriteFolderFile` で置くファイル。文字列はフォルダ直下に同じ名前で、`{ path, from }` は
 * フォルダ内の相対パス `path` (例: `screenshots/manifest.json`) に `from` の中身を置く。
 */
export type VerifyFolderFile = string | { path: string; from: string };

/** 結果パネルのチャートタブ (`#tab-<name>` / `#panel-<name>`)。 */
export type ChartTabName = 'lanes' | 'integrated' | 'timeline' | 'mouse';

/** 結果の下のパネルのタブ (`#result-panel[data-view]`。#1442)。並びは画面と同じ */
export const PANEL_VIEWS = ['process', 'operations', 'evidence', 'screens'] as const;
export type PanelViewName = (typeof PANEL_VIEWS)[number];

/** チャートの canvas の描画バッファと CSS 寸法 (`VerifyWebApp.chartCanvasSize`。#1073)。 */
export interface ChartCanvasSize {
  width: number;
  height: number;
  clientWidth: number;
  clientHeight: number;
  dpr: number;
}

/** 提出物の一覧の 1 行の状態契約 (`#submission-rows .submission-row` の `data-*`。#1443)。検査していないものの値は null */
export interface VerifySubmissionRow {
  /** 提出物の名前 */
  name: string;
  /** 中の proof の status のうち、いちばん重いもの */
  status: VerifyFileStatus;
  files: number;
  /** 「記録」の印の種類 (`services/submissionRows.ts` の `RecordKind`) */
  record: string;
  integrity: string | null;
  brokenAt: number | null;
  temporal: string | null;
  attention: boolean;
}

const UNSETTLED: ReadonlySet<string> = new Set(['pending', 'verifying']);

/**
 * 既定の verify Web の URL。dev 設定 (playwright.config.ts) が `E2E_VERIFY_URL` を置く。
 * 本番ビルド設定では editor の配下 (`/verify/`) にあるので、呼び出し側が明示的に渡す。
 */
export function defaultVerifyUrl(): string {
  const url = process.env.E2E_VERIFY_URL;
  if (!url) throw new Error('E2E_VERIFY_URL is not set (playwright.config.ts sets it for the dev config)');
  return url;
}

/*
 * verify-web 系の spec (verify-web-parity / verify-web-submission / verify-web-ui) が共有する
 * 「editor で打鍵して export → Web と CLI の判定を突き合わせる」手順。#533 で spec を分けるときに
 * 各 spec へ重複させないためここへ置いた。
 */

export const SAMPLE_CODE = 'int main(void) {\n  return 0;\n}\n';

/**
 * editor を開いて SAMPLE_CODE を打鍵し、export (全タブの ZIP。タブは 1 つ) した ZIP のパスを返す。
 * proof は既定の typing-proof@2 (#1386)。`legacy: true` なら dev の上書き (`?tcProofSpec=legacy`) で legacy 1.2.0 の proof を作る
 * (legacy だけが持つ項目 = `version` を書き換える検証器の e2e のため)。
 */
export async function typeAndExport(app: EditorApp, opts: { legacy?: boolean } = {}): Promise<string> {
  if (opts.legacy) {
    await app.page.goto('/casual?tcProofSpec=legacy');
    await app.waitReady();
  } else {
    await app.openCasualFresh();
  }
  await app.typeCode(SAMPLE_CODE);
  return app.exportAllTabs();
}

/**
 * Web の判定 (proof ごと) が CLI の判定と一致することを確かめる。
 *
 * 比べられるもの:
 * - 合否: Web の `data-status === 'error'` ⇔ CLI の proof ごとの `valid === false` (どちらも
 *   `isOverallValid` と同じ合成)。総合判定 `data-level === 'failed'` も同じ軸
 * - 三層保証: `data-integrity` / `data-temporal` / `data-pure-typing` ⇔ `--analysis-bundle` の assurance
 * - 入力の出どころ: `data-input-origin` ⇔ `--analysis-bundle` の processSummary
 * - exit code: 全 proof が valid のときだけ 0
 *
 * 比べられないもの: success / noted / warning の区別、verified / noted / partial の区別。どちらも Web だけの
 * TrustCalculator (issue リスト) の導出で、CLI には対応する機械可読な出力が無い。
 */
export function expectWebCliParity(web: VerifyVerdict[], cli: CliResultWithVerdicts): void {
  const cliOutput = cli.stdout + cli.stderr;
  expect(web.map((w) => w.filename).sort(), 'Web と CLI が同じ proof の集合を検証している').toEqual(
    cli.verdicts.map((c) => basename(c.filename)).sort()
  );
  expect(cli.exitCode, cliOutput).toBe(cli.verdicts.every((c) => c.valid) ? 0 : 1);

  for (const c of cli.verdicts) {
    const w = web.find((x) => x.filename === basename(c.filename))!;
    const ctx = `${w.filename}: web=${JSON.stringify(w)} cli=${JSON.stringify(c)}`;
    expect(w.status === 'error', `status error ⇔ CLI invalid (${ctx})`).toBe(!c.valid);
    expect(w.tabStatus, `tab と sidebar の status が一致 (${ctx})`).toBe(w.status);
    if (w.integrity === null) {
      // 判定を表示していないのは「検証自体が失敗したファイル」だけ。
      expect(w.status, `判定なしは error のときだけ (${ctx})`).toBe('error');
      expect(c.valid, ctx).toBe(false);
      continue;
    }
    expect(w.integrity, `integrity (${ctx})`).toBe(c.assurance.integrity);
    expect(w.temporal, `temporal (${ctx})`).toBe(c.assurance.temporal);
    expect(w.pureTyping, `pure typing (${ctx})`).toBe(String(c.assurance.provenance.pureTyping));
    expect(w.inputOrigin, `input origin (${ctx})`).toBe(
      c.assurance.integrity === 'not-evaluated'
        ? 'not-evaluated'
        : inputOriginOf(c.assurance.provenance.pureTyping, c.processSummary)
    );
    expect(w.level === 'failed', `総合判定 failed ⇔ CLI invalid (${ctx})`).toBe(!c.valid);
  }
}

/** ZIP 内の proof のベース名 (= verify Web の `data-filename`)。 */
export async function proofNames(zipPath: string): Promise<string[]> {
  return (await listProofEntries(zipPath)).map((n) => basename(n));
}

/** 分析カードの「分析の材料」の状態契約 (`VerifyWebApp.analysisCoverage`。#721)。 */
export interface VerifyAnalysisCoverage {
  keystrokeSamples: string;
  dwellSamples: number;
  insertedChars: number;
  unattributedChars: number;
  unattributedEdits: number;
}

/** プロセス要約カードの「再生して見る場所の候補」の状態契約 (`VerifyWebApp.coverageIntervals`。#1019) */
export interface VerifyCoverageIntervals {
  /** `candidates` / `no-candidates` / `no-input` / `failed` */
  state: string;
  intervals: number;
  /** 候補の総数。並べるのは先頭の数件だけなので、`shown` より多いことがある */
  candidates: number;
  /** 並べた候補 (対応の取れない文字数の多い順)。`eventIndex` は再生で飛ぶ先 */
  shown: Array<{ from: number; to: number; unattributedChars: number; eventIndex: number }>;
}

/** verify-cli の `--analysis-json` の `coverageIntervals` (全区間) を、カードに並ぶ分の状態契約の形に直す */
export function coverageIntervalsFromCli(summary: CoverageIntervalSummary | undefined): VerifyCoverageIntervals {
  if (summary?.status !== 'available') throw new Error(`verify-cli has no intervals: ${JSON.stringify(summary)}`);
  const candidates = replayCandidates(summary.intervals);
  const empty = summary.intervals.every(({ editEvidence }) => editEvidence.insertedChars === 0);
  return {
    state: candidates.length > 0 ? 'candidates' : empty ? 'no-input' : 'no-candidates',
    intervals: summary.intervals.length,
    candidates: candidates.length,
    shown: candidates.slice(0, DISPLAYED_REPLAY_CANDIDATES).map((candidate) => ({
      from: candidate.fromEventIndex,
      to: candidate.toEventIndex,
      unattributedChars: candidate.editEvidence.unattributedChars,
      eventIndex: candidate.firstUnattributedEventIndex,
    })),
  };
}

/** 試験束縛のカードの、入力条件と記録の照合 (#1324) */
export interface VerifyInputConditions {
  state: string;
  externalInput?: { code: string; count: number; unconfirmed: number };
  assist?: { code: string; turnedOff: string[]; differences: number };
}

export class VerifyWebApp {
  /**
   * @param page    Playwright の Page (editor と同じ page を使い回してよい)
   * @param baseUrl verify Web のルート (末尾 `/`)。既定は dev の verify サーバ
   */
  constructor(
    public readonly page: Page,
    private readonly baseUrl: string = defaultVerifyUrl()
  ) {}

  /** verify Web を開く。`mode` は `?mode=` (初期の検証モード) に入る。 */
  async open(mode: VerifyMode = 'fast'): Promise<void> {
    const url = new URL(this.baseUrl);
    url.searchParams.set('mode', mode);
    await this.page.goto(url.toString());
    await this.page.locator('#file-input').waitFor({ state: 'attached' });
  }

  /**
   * 設定メニューの検証モードのボタン (`#verify-mode-btn`) の `data-verify-mode`: いま選んでいるモード (#1074)。
   * 次に検証する proof に使われる値で、既に出した結果のモードではない。
   */
  async verifyMode(): Promise<VerifyMode | null> {
    return (await this.page.locator('#verify-mode-btn').getAttribute('data-verify-mode')) as VerifyMode | null;
  }

  /**
   * 設定メニュー (`#settings-btn`) を開いて検証モードのボタン (`#verify-mode-btn`) を 1 回押し、メニューを閉じる (#1074)。
   * ボタンは fast → audit → full → fast と巡回する。押した後のモードは `verifyMode()` で読む。
   *
   * ボタンを押してもメニューは開いたまま (クリックを外へ伝えない) で、サイドバーの上に重なるので、
   * `#settings-btn` をもう一度押して閉じる (閉じたことは見えなくなるまで待つ)。
   */
  async clickVerifyMode(): Promise<void> {
    const button = this.page.locator('#verify-mode-btn');
    await this.page.locator('#settings-btn').click();
    await button.click({ timeout: 10_000 });
    await this.page.locator('#settings-btn').click();
    await expect(button).toBeHidden();
  }

  /**
   * ファイル (ZIP / proof JSON) を `#file-input` (multiple) に一度に渡し、全ファイルの検証が
   * 終わるまで待つ。サイドバーの全 `.file-item` の状態を返す。
   */
  async load(paths: string[]): Promise<VerifyFileState[]> {
    await this.addFiles(paths);
    return this.waitSettled(paths.length);
  }

  /** ファイルを `#file-input` に渡すだけで、検証の完了は待たない (検証中の操作を見る spec 用。#331)。 */
  async addFiles(paths: string[]): Promise<void> {
    await this.page.locator('#file-input').setInputFiles(paths);
  }

  /**
   * ファイルを `target` へドラッグ & ドロップで入れる (#590)。検証の完了は待たない (続けて `waitSettled` を呼ぶ)。
   *
   * Playwright は OS からファイルをドラッグできないので、ページ内で `DataTransfer` に File を積み、
   * dragover → drop の DragEvent を発火する (editor 側の `dropFileOnWorkbench` と同じ手口)。人が落とせる
   * 場所かを確かめるため、落とす前に `target` が見えていることを assert する。
   */
  async dropFiles(paths: string[], target: VerifyDropTarget): Promise<void> {
    const files = await readFilesForPage(paths);
    const dataTransfer = await this.page.evaluateHandle((items) => {
      const dt = new DataTransfer();
      for (const { name, base64 } of items) {
        const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
        dt.items.add(new File([bytes], name, { type: name.endsWith('.zip') ? 'application/zip' : 'application/json' }));
      }
      return dt;
    }, files);
    const zone = this.page.locator(`#${target}`);
    await expect(zone).toBeVisible();
    await zone.dispatchEvent('dragover', { dataTransfer });
    await zone.dispatchEvent('drop', { dataTransfer });
    await dataTransfer.dispose();
  }

  /**
   * `files` を 1 つのフォルダ `folderName` に入れ、サイドバーの見出しの「フォルダを追加」(`#add-folder-btn`) から
   * 開く (#590)。検証の完了は待たない (続けて `waitSettled` を呼ぶ)。
   *
   * フォルダの選択ダイアログ (`showDirectoryPicker`) はブラウザの外の UI で Playwright から操作できないので、
   * そこだけを、Origin Private File System に作った本物のディレクトリのハンドルを返す関数に差し替える。
   * ハンドルの走査・フォルダ内の ZIP の展開・検証は本物の経路を通る。
   */
  async openFolder(folderName: string, files: VerifyFolderFile[]): Promise<void> {
    const entries = await readFolderFilesForPage(files);
    await this.page.evaluate(
      async ({ folderName, entries }) => {
        const root = await navigator.storage.getDirectory();
        const dir = await root.getDirectoryHandle(folderName, { create: true });
        for (const { path, base64 } of entries) {
          const parts = path.split('/');
          let parent = dir;
          for (const part of parts.slice(0, -1)) parent = await parent.getDirectoryHandle(part, { create: true });
          const handle = await parent.getFileHandle(parts[parts.length - 1]!, { create: true });
          const writable = await handle.createWritable();
          await writable.write(Uint8Array.from(atob(base64), (c) => c.charCodeAt(0)));
          await writable.close();
        }
        (window as unknown as { showDirectoryPicker: () => Promise<FileSystemDirectoryHandle> }).showDirectoryPicker =
          async () => dir;
      },
      { folderName, entries }
    );
    await this.page.locator('#add-folder-btn').click();
  }

  /**
   * `openFolder` で作った OPFS のフォルダ `folderName` の中の同じパスのファイルを、`file` の中身で上書きする
   * (無ければ作る。#695 / #703)。外の編集ソフトでファイルを保存し直したのと同じく、ファイルの `lastModified` が
   * 変わるので、verify のフォルダ監視 (FolderSyncManager。3 秒間隔のポーリング) が変更として拾う。拾ったかどうかは
   * 待たない。
   */
  async overwriteFolderFile(folderName: string, file: VerifyFolderFile): Promise<void> {
    const [entry] = await readFolderFilesForPage([file]);
    await this.page.evaluate(
      async ({ folderName, entry }) => {
        const root = await navigator.storage.getDirectory();
        let parent = await root.getDirectoryHandle(folderName);
        const parts = entry.path.split('/');
        for (const part of parts.slice(0, -1)) parent = await parent.getDirectoryHandle(part, { create: true });
        // keepExistingData を付けないので、書き込みは元の中身を捨てた全置換になる
        const handle = await parent.getFileHandle(parts[parts.length - 1]!, { create: true });
        const writable = await handle.createWritable();
        await writable.write(Uint8Array.from(atob(entry.base64), (c) => c.charCodeAt(0)));
        await writable.close();
      },
      { folderName, entry: entry! }
    );
  }

  /**
   * 結果パネルのコードプレビュー (`#code-preview code`) の本文 (行番号を除く)。proof の `content` を表示する場所で、
   * 判定ではないので状態契約の外 (どの proof の本文を出しているかを見るためだけに読む)。改行は `\n` で返す (`\r\n` の `\r` は、
   * HTML に入れると行の終わりの改行になるので除く)。
   */
  async previewContent(): Promise<string> {
    return this.page
      .locator('#code-preview code .line-content')
      .evaluateAll((lines) => lines.map((el) => (el.textContent ?? '').replace(/\n$/, '')).join('\n'));
  }

  /**
   * サイドバーの全 `.file-item` の `data-status` が pending / verifying でなくなるまで待つ。
   * ZIP は展開後にまとめて行が増え、複数ファイルは 1 件ずつ処理されるので、「行が `minItems` 件
   * 以上ある」かつ「確定状態が 2 回続けて同じ」を完了とみなす (途中で 1 件目だけ確定した瞬間を
   * 完了と誤認しないため)。
   */
  async waitSettled(minItems = 1, timeout = 120_000): Promise<VerifyFileState[]> {
    let prev = '';
    let settled: VerifyFileState[] = [];
    await expect
      .poll(
        async () => {
          const states = await this.fileStates();
          const done = states.length >= minItems && states.every((s) => !UNSETTLED.has(s.status));
          const key = JSON.stringify(states);
          const stable = done && key === prev;
          prev = done ? key : '';
          settled = states;
          return stable;
        },
        { timeout, intervals: [250, 500] }
      )
      .toBe(true);
    return settled;
  }

  /** サイドバーの全 `.file-item` (表示順)。 */
  async fileStates(): Promise<VerifyFileState[]> {
    return this.page.locator('#file-list .file-item').evaluateAll((items) =>
      items.map((el) => ({
        filename: (el as HTMLElement).dataset.filename ?? '',
        status: ((el as HTMLElement).dataset.status ?? '') as VerifyFileStatus,
      }))
    );
  }

  /**
   * サイドバーで `filename` の行を選び、そのファイルの判定を読む。
   *
   * 属性は描画で同期的に付け外しされる (TabController.showTabContent)。判定のあるファイルは
   * 属性が現れるまで待ち、`error` のファイルは結果が無ければ属性が外れたまま (= null) を返す。
   * 表示名が重複していると別の行を読むおそれがあるので、1 行に定まらなければ throw する。
   */
  async readVerdict(filename: string): Promise<VerifyVerdict> {
    const item = this.page.locator(`#file-list .file-item[data-filename="${cssEscape(filename)}"]`);
    const count = await item.count();
    if (count !== 1) throw new Error(`expected exactly one .file-item for ${filename}, found ${count}`);
    const status = (await item.getAttribute('data-status')) as VerifyFileStatus;
    if (UNSETTLED.has(status)) throw new Error(`${filename} is still ${status}; call waitSettled() first`);

    await item.click();
    const tab = this.page.locator(`#tabbar .editor-tab[data-filename="${cssEscape(filename)}"]`);
    await expect(tab).toHaveCount(1);

    if (status !== 'error') {
      // 判定を出したファイル。属性が現れるのを待つ (現れなければ契約違反として落ちる)。
      await expect(this.page.locator('#assurance-strip')).toHaveAttribute('data-integrity', /.+/);
      await expect(this.page.locator('#result-status-icon')).toHaveAttribute('data-level', /.+/);
    }

    const strip = this.page.locator('#assurance-strip');
    return {
      filename,
      status,
      integrity: await strip.getAttribute('data-integrity'),
      temporal: await strip.getAttribute('data-temporal'),
      pureTyping: await strip.getAttribute('data-pure-typing'),
      inputOrigin: await strip.getAttribute('data-input-origin'),
      level: await this.page.locator('#result-status-icon').getAttribute('data-level'),
      tabStatus: (await tab.getAttribute('data-status')) as VerifyFileStatus | null,
    };
  }

  /** いま開いている結果の最上部の文 (#1441)。`readVerdict` などでファイルを選んだ後に読む。見出しと時刻の文は見えていることも確かめる */
  async headline(): Promise<VerifyHeadline> {
    const title = this.page.locator('#result-status-title');
    const time = this.page.locator('#result-status-time');
    const [finding, brokenAt, temporal] = await Promise.all([
      title.getAttribute('data-finding'),
      title.getAttribute('data-broken-at'),
      time.getAttribute('data-temporal'),
    ]);
    if (finding !== null) await expect(title).toBeVisible();
    await expect(time).toBeVisible({ visible: temporal !== null });
    return { finding, brokenAt: brokenAt === null ? null : Number(brokenAt), time: temporal };
  }

  /**
   * サイドバーの行とタブに、状態の印 (アイコン・点) が見えているか (#1441)。`data-status` は印の有無にかかわらず付くので、
   * 何も確かめていないファイルに緑の印が出ないことは、描かれたものを見る。開いていないタブは null
   */
  async statusMarks(filename: string): Promise<{ row: boolean; tab: boolean | null }> {
    const row = this.page.locator(`#file-list .file-item[data-filename="${cssEscape(filename)}"] .file-item-status`);
    const tab = this.page.locator(`#tabbar .editor-tab[data-filename="${cssEscape(filename)}"] .tab-status`);
    return {
      row: (await row.locator('i').count()) > 0,
      tab:
        (await tab.count()) === 0
          ? null
          : await tab.evaluate((el) => getComputedStyle(el).backgroundColor !== 'rgba(0, 0, 0, 0)'),
    };
  }

  /**
   * いま開いている結果に見えている、警告・エラーの色や印を持つ要素 (#1441)。最上部・チップ・issue の一覧・カードを見る。
   * 分析のカードは除く: 打鍵の間隔の参考情報で、Playwright の合成打鍵は間隔がそろうので、記録の状態にかかわらず出うる。
   * 下のパネルは 4 つのタブを順に開いて見る
   */
  async alarmMarks(): Promise<string[]> {
    const marks = this.page.locator(
      ['.warning', '.error', '.text-warning', '.text-danger', '.codicon-warning', '.codicon-error']
        .map((selector) => `#result-content ${selector}:visible`)
        .join(', ')
    );
    const found = new Set<string>();
    await this.eachPanelView(async () => {
      const shown = await marks.evaluateAll((els) =>
        els
          .filter((el) => !el.closest('#card-analysis'))
          .map((el) => `${el.id || el.className}: ${el.textContent?.trim()}`)
      );
      for (const mark of shown) found.add(mark);
    });
    return [...found];
  }

  /** 結果の下のパネルのタブを押して、中身が見えるのを待つ (#1442) */
  async openPanelView(view: PanelViewName): Promise<void> {
    await this.page.locator(`#panel-tab-${view}`).click({ timeout: 10_000 });
    await expect(this.page.locator(`#panel-view-${view}`)).toBeVisible();
  }

  /** 右のサイドバーを `open` の状態にする (狭い画面では、初めは閉じている)。元の状態を返す */
  async setSideOpen(open: boolean): Promise<boolean> {
    const side = this.page.locator('#result-side');
    const before = (await side.getAttribute('data-open')) === 'true';
    // 画面の幅を変えた直後は、押す前に既定の開閉が変わることがある
    await expect(async () => {
      if ((await side.getAttribute('data-open')) !== String(open)) {
        await this.page.locator('#result-side-toggle').click({ timeout: 10_000 });
      }
      await expect(side).toBeVisible({ visible: open, timeout: 1000 });
    }).toPass({ timeout: 15_000 });
    return before;
  }

  /** 4 つのタブを順に開いて `visit` を呼び、終わったら元のタブへ戻す */
  async eachPanelView(visit: (view: PanelViewName) => Promise<void>): Promise<void> {
    const before = (await this.page.locator('#result-panel').getAttribute('data-view')) as PanelViewName;
    for (const view of PANEL_VIEWS) {
      await this.openPanelView(view);
      await visit(view);
    }
    await this.openPanelView(before);
  }

  /** 下のパネルの上の境目をドラッグして、パネルを一番高くする (内側でスクロールさせずに全体を見る検査のため) */
  async growPanel(): Promise<void> {
    const handle = (await this.page.locator('#result-panel-resize-handle').boundingBox())!;
    await this.page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
    await this.page.mouse.down();
    await this.page.mouse.move(handle.x + handle.width / 2, 0);
    await this.page.mouse.up();
  }

  /**
   * いま開いている結果の「タイピング」カード (`#card-typing[data-input-origin]` と `#internal-paste-count[data-verified]`)。
   * 検査を実施しなかった proof ではどちらも null。`readVerdict` などでそのファイルを選んだ後に読む。
   */
  async typingCard(): Promise<{ inputOrigin: string | null; verifiedInternalPastes: number | null }> {
    const verified = await this.page.locator('#internal-paste-count').getAttribute('data-verified');
    return {
      inputOrigin: await this.page.locator('#card-typing').getAttribute('data-input-origin'),
      verifiedInternalPastes: verified === null ? null : Number(verified),
    };
  }

  /**
   * いま開いている結果の PoSW カード (`#card-posw[data-posw-check]`。shared の `PoswCheckStatus` の値)。検査を実施しなかった
   * proof では null。`readVerdict` などでそのファイルを選んだ後に読む。
   */
  async poswCheck(): Promise<string | null> {
    return this.page.locator('#card-posw').getAttribute('data-posw-check');
  }

  /**
   * いま開いている結果の、監督コードの有無 (`#exam-proctor-code-row[data-proctor-code]`。#1624)。監督コードなしの試験で `none`、
   * ほかは null。
   */
  async proctorCode(): Promise<string | null> {
    return this.page.locator('#exam-proctor-code-row').getAttribute('data-proctor-code');
  }

  /**
   * いま開いている結果の、SEB の記録の照合 (`#exam-seb-row[data-seb]`。shared の `SebMatchCode` の値。#1053)。照合の対象外
   * (問題パッケージを渡していない・SEB を指定していないなど) では null。
   */
  async sebCheck(): Promise<string | null> {
    return this.page.locator('#exam-seb-row').getAttribute('data-seb');
  }

  /**
   * いま開いている結果の、入力条件と記録の照合 (`#exam-input-conditions`。#1324)。問題パッケージを渡していないときと、記録しない
   * 仕様の proof では null。`externalInput` と `assist` は、照合したとき (`state: 'compared'`) だけ入る。
   */
  async inputConditions(): Promise<VerifyInputConditions | null> {
    return this.page.locator('#exam-input-conditions').evaluate((container) => {
      const state = container.dataset.state;
      if (state === undefined) return null;
      const external = container.querySelector<HTMLElement>('#exam-external-input')?.dataset;
      const assist = container.querySelector<HTMLElement>('#exam-assist')?.dataset;
      return {
        state,
        externalInput: external && {
          code: external.code!,
          count: Number(external.count),
          unconfirmed: Number(external.unconfirmed),
        },
        assist: assist && {
          code: assist.code!,
          turnedOff: assist.turnedOff!.split(' ').filter(Boolean),
          differences: Number(assist.differences),
        },
      };
    });
  }

  /**
   * いま開いている結果の信頼バッジの issue (`#trust-issues-list .trust-issue-item` の
   * `data-component` / `data-severity`)。`readVerdict(filename)` などでそのファイルを選んだ後に読む。
   * issue が無ければ空配列 (リストごと無い)。
   */
  async trustIssues(): Promise<Array<{ component: string; severity: string }>> {
    return this.page.locator('#trust-issues-list .trust-issue-item').evaluateAll((items) =>
      items.map((el) => ({
        component: (el as HTMLElement).dataset.component ?? '',
        severity: (el as HTMLElement).dataset.severity ?? '',
      }))
    );
  }

  /**
   * いま開いている結果の「離脱と撮影」の行 (`#monitoring-observation`。#724)。共有の記録が無い proof では行ごと隠れて null。
   * `readVerdict` などでそのファイルを選んだ後に読む。
   */
  async monitoringObservation(): Promise<MonitoringObservationValues | null> {
    return this.page.locator('#monitoring-observation').evaluate((el) => {
      const { absences, shortAbsences, shortAbsenceTotalMs, absencesWithoutCapture, longestCaptureIntervalMs } =
        el.dataset;
      if (absences === undefined) return null;
      return {
        absences: Number(absences),
        shortAbsences: Number(shortAbsences),
        shortAbsenceTotalMs: Number(shortAbsenceTotalMs),
        absencesWithoutCapture: Number(absencesWithoutCapture),
        longestCaptureIntervalMs: Number(longestCaptureIntervalMs),
      };
    });
  }

  /**
   * いま開いている結果の「仕様と言語の履歴」カード (`#card-spec`。#934)。legacy の proof ではカードごと隠れて `spec` は null、
   * 履歴は空。履歴を導けなかった (規則違反) ときは `historyState` が `unavailable`、記録が 0 件なら `empty` (通常は null)。
   * `readVerdict` などでそのファイルを選んだ後に読む。
   */
  async specInfo(): Promise<VerifySpecInfo> {
    const card = this.page.locator('#card-spec');
    const history = this.page.locator('#spec-language-history');
    return {
      spec: await card.getAttribute('data-spec'),
      languageHistory: await this.page.locator('#spec-language-history .language-history-item').evaluateAll((items) =>
        items.map((el) => ({
          sequence: Number((el as HTMLElement).dataset.sequence),
          language: (el as HTMLElement).dataset.language ?? '',
        }))
      ),
      historyState: await history.getAttribute('data-state'),
    };
  }

  /**
   * いま開いている結果の「操作の記録」カード (`#card-recorded-operations`。#1145)。検査を実施しなかった proof ではカードごと
   * 隠れて `state` は null。`readVerdict` などでそのファイルを選んだ後に読む。
   */
  async recordedOperations(): Promise<VerifyRecordedOperations> {
    return this.page.locator('#card-recorded-operations').evaluate((card) => {
      const all = (selector: string) => [...card.querySelectorAll<HTMLElement>(selector)];
      const counts = (el: HTMLElement) => ({
        edits: Number(el.dataset.edits),
        insertedChars: Number(el.dataset.chars),
      });
      const characters = (el: HTMLElement) => ({
        inserted: Number(el.dataset.inserted),
        remaining: Number(el.dataset.remaining),
      });
      const copied = card.querySelector<HTMLElement>('[data-copy-source="external"]');
      const probe = card.querySelector<HTMLElement>('#recorded-last-probe:not([data-status="none"])');
      const failures = card.querySelector<HTMLElement>('#recorded-screenshot-failures');
      return {
        state: card.getAttribute('data-state'),
        characterOrigins: {
          state: card.querySelector<HTMLElement>('#recorded-character-origins')?.dataset.state ?? null,
          counts: Object.fromEntries(all('[data-origin]').map((el) => [el.dataset.origin!, characters(el)])),
          copiedFromOutside: copied ? characters(copied) : null,
        },
        editCauses: all('[data-edit-kind]').map((el) => ({ kind: el.dataset.editKind!, ...counts(el) })),
        replacementSources: all('.process-stat[data-replacement-source]').map((el) => ({
          source: el.dataset.replacementSource!,
          ...counts(el),
        })),
        findReplace: all('[data-action]:not([data-action="unrecorded"])').map((el) => ({
          action: el.dataset.action!,
          eventIndex: Number(el.dataset.eventIndex),
          texts: [...el.querySelectorAll('.recorded-text')].map((found) => found.textContent),
          querySource: el.dataset.querySource!,
          replacementSource: el.dataset.replacementSource ?? null,
          matchCount: el.dataset.matchCount ?? null,
        })),
        unrecorded: all('[data-action="unrecorded"]').map((el) => ({
          eventIndex: Number(el.dataset.eventIndex),
          edits: Number(el.dataset.edits),
        })),
        screenshotFailures: failures ? Number(failures.dataset.count) : null,
        lastProbe: probe
          ? {
              eventIndex: Number(probe.dataset.eventIndex),
              trigger: probe.dataset.trigger!,
              status: probe.dataset.status!,
            }
          : null,
      };
    });
  }

  /**
   * いま開いている結果の、署名 cp を受け取った記録の節 (`#checkpoint-receipts`。#1147)。検査を実施しなかった proof では節ごと隠れて
   * `state` は null。`readVerdict` などでそのファイルを選んだ後に読む。
   */
  async checkpointReceipts(): Promise<VerifyCheckpointReceipts> {
    return this.page.locator('#card-anchoring #checkpoint-receipts').evaluate((section) => {
      const one = (selector: string) => section.querySelector<HTMLElement>(selector)?.dataset;
      const count = one('[data-count]')?.count;
      return {
        state: section.getAttribute('data-state'),
        count: count === undefined ? null : Number(count),
        totalIntervals: Number(one('[data-total]')?.total ?? 0),
        intervals: [...section.querySelectorAll<HTMLElement>('.issue-interval')].map((el) => ({
          from: Number(el.dataset.from),
          to: Number(el.dataset.to),
          after: el.dataset.after!,
          before: el.dataset.before!,
          times: el.textContent.match(/\d{4}-\d\d-\d\dT[\d:.]+Z/g) ?? [],
        })),
        missingCheckpoint: Number(one('[data-missing-checkpoint]')?.missingCheckpoint ?? 0),
        untrustedEnvironment: Number(one('[data-untrusted-environment]')?.untrustedEnvironment ?? 0),
      };
    });
  }

  /** プロセス要約カードの「再生して見る場所の候補」の節 (#1019)。節が無ければ null */
  async coverageIntervals(): Promise<VerifyCoverageIntervals | null> {
    return this.page.evaluate(() => {
      const section = document.querySelector<HTMLElement>('#process-summary-content .coverage-intervals');
      if (!section) return null;
      return {
        state: section.dataset.state ?? '',
        intervals: Number(section.dataset.intervals),
        candidates: Number(section.dataset.candidates),
        shown: [...section.querySelectorAll<HTMLElement>('.replay-candidate')].map((row) => ({
          from: Number(row.dataset.from),
          to: Number(row.dataset.to),
          unattributedChars: Number(row.dataset.unattributedChars),
          eventIndex: Number(row.querySelector<HTMLElement>('[data-event-index]')?.dataset.eventIndex),
        })),
      };
    });
  }

  /**
   * いま開いている結果の分析カードの「分析の材料」(`.analysis-coverage` の data-*。#721)。`readVerdict` などで
   * そのファイルを選んだ後に読む。節が無ければ (coverage を持たないレポート) null。
   */
  async analysisCoverage(): Promise<VerifyAnalysisCoverage | null> {
    return this.page.locator('#analysis-content').evaluate((content) => {
      const section = content.querySelector<HTMLElement>('.analysis-coverage');
      if (!section) return null;
      const shares = [...section.querySelectorAll<HTMLElement>('[data-edit-evidence]')];
      return {
        keystrokeSamples: section.dataset.keystrokeSamples ?? '',
        dwellSamples: Number(section.dataset.dwellSamples),
        insertedChars: Number(section.dataset.insertedChars),
        unattributedChars: Number(shares.find((el) => el.dataset.editEvidence === 'unattributed')?.dataset.chars),
        unattributedEdits: Number(section.dataset.unattributedEdits),
      };
    });
  }

  /**
   * `#queue-status` の `data-proof-total/passed/failed`。3 つとも付いていなければ null (= 集約を出していない)。
   * ステータスバーの更新は検証完了の次のタスク (setTimeout 0) で走るので、`waitSettled()` の直後は
   * `expect.poll(() => web.proofSummary())` で読む。
   */
  async proofSummary(): Promise<VerifyProofSummary | null> {
    const status = this.page.locator('#queue-status');
    const [total, passed, failed] = await Promise.all(
      ['total', 'passed', 'failed'].map((k) => status.getAttribute(`data-proof-${k}`))
    );
    if (total === null || passed === null || failed === null) return null;
    return { total: Number(total), passed: Number(passed), failed: Number(failed) };
  }

  /**
   * `#queue-status[data-proof-cancelled]` (#331): 集約のうちキャンセルした proof の件数。集約を出していなければ null
   * (付くときは `data-proof-total` などと同時)。
   */
  async proofCancelled(): Promise<number | null> {
    const value = await this.page.locator('#queue-status').getAttribute('data-proof-cancelled');
    return value === null ? null : Number(value);
  }

  /**
   * 表示中のタブの検証をキャンセルする (`#vp-cancel-btn`, #331)。ボタンは表示中のタブが pending / verifying の
   * 間だけ出るので、`selectFile` でその行を選んでから押す。押した結果は `fileStates()` の `cancelled` で読む。
   */
  async cancelVerification(): Promise<void> {
    await this.page.locator('#vp-cancel-btn').click({ timeout: 10_000 });
  }

  /** キャンセルした表示中のタブを再検証する (`#vp-retry-btn`, #331)。 */
  async retryVerification(): Promise<void> {
    await this.page.locator('#vp-retry-btn').click({ timeout: 10_000 });
  }

  /**
   * 表示中のタブ (exam の proof) に問題パッケージ (`.tcexam`) を渡す (#229)。試験束縛カードの
   * `#exam-load-btn` を押し、verify が動的に作る file input を `filechooser` で受けて `packagePath` を入れる。
   * カードは問題パッケージ未提供の exam proof を表示しているときだけ出るので、`readVerdict` / `selectFile` で
   * その行を選んでから呼ぶ。
   *
   * 渡すと verify は同じタブを再検証する (`reverifyWithManifest`)。再検証の始まりと終わりを区別できる
   * 状態契約は無く、fast の小さい proof では一瞬で終わる (`waitSettled` が渡す前の確定状態を完了と見誤りうる)。
   * そのため完了は待たない。呼び出し側は期待する判定 (例: `data-temporal` が `exam-t0`) が現れるのを
   * `expect(async () => { ... await web.readVerdict(name) ... }).toPass()` で待つ (`readVerdict` は検証中だと
   * throw するので、throw を再試行に数える `toPass` を使う)。
   */
  async loadExamPackage(packagePath: string): Promise<void> {
    await this.openPanelView('evidence');
    const chooser = this.page.waitForEvent('filechooser');
    await this.page.locator('#exam-load-btn').click({ timeout: 10_000 });
    await (await chooser).setFiles(packagePath);
  }

  /**
   * 表示中のタブの提出物に、授業の配布物の原本 (`.tcclass`) を渡す (#1258)。教材の照合のカードの `#class-materials-load-btn` を押す
   * (カードは最初から開いている)。渡し方は `loadExamPackage` と同じ。再検証はしないので、結果は `classMaterials()` を poll して待つ。
   */
  async loadClassPackage(packagePath: string): Promise<void> {
    await this.openPanelView('evidence');
    const chooser = this.page.waitForEvent('filechooser');
    await this.page.locator('#class-materials-load-btn').click({ timeout: 10_000 });
    await (await chooser).setFiles(packagePath);
  }

  /** いま開いている結果の「授業の教材の照合」カード (`#card-class-materials`。#1258)。`readVerdict` などでファイルを選んだ後に読む。 */
  async classMaterials(): Promise<VerifyClassMaterials> {
    return this.page.locator('#card-class-materials').evaluate((card) => {
      const names = (selector: string) =>
        [...card.querySelectorAll(`${selector} code`)].map((name) => name.textContent ?? '');
      const outputs = card.querySelector<HTMLElement>('#class-materials-outputs');
      return {
        state: card.getAttribute('data-state'),
        code: card.getAttribute('data-code'),
        listing: card.getAttribute('data-listing'),
        missing: names('[data-difference="missing"]'),
        extra: names('[data-difference="extra"]'),
        changed: names('[data-difference="changed"]'),
        outputs: outputs && {
          status: outputs.dataset.outputs ?? '',
          source: outputs.dataset.source ?? '',
          files: names('#class-materials-outputs'),
        },
      };
    });
  }

  /**
   * 同じカードの、SEB の記録と配布物の Config Key の照合の code (`#class-materials-seb[data-code]`。#1639)。
   * 行を出していない (配布物を渡していない・SEB を指定していない) ときは null
   */
  async classSebCode(): Promise<string | null> {
    return this.page
      .locator('#card-class-materials')
      .evaluate((card) => card.querySelector('#class-materials-seb')?.getAttribute('data-code') ?? null);
  }

  /** ステータスバーの集約 (失敗を含むときだけ押せる) を押す。失敗した proof のタブが開く。 */
  async clickProofSummary(): Promise<void> {
    await this.page.locator('#queue-status').click({ timeout: 10_000 });
  }

  /** いま表示している結果のカードを、下のパネルの全部のタブと時刻アンカーの「検証の根拠」も含めてすべて開く。見ているタブは変えない。 */
  async openAllCards(): Promise<void> {
    await this.eachPanelView(async () => {
      for (const closed of [
        '.result-card:not(.expanded) > .result-card-header:visible',
        '#anchoring-details:not([open]) > summary:visible',
      ]) {
        // 開くたびに一致する要素が減るので、先頭を押し続ける (`all()` の並びは押すたびにずれる)
        const header = this.page.locator(closed);
        while ((await header.count()) > 0) await header.first().click();
      }
    });
  }

  /** サイドバーで `filename` の行を選ぶ (対応するタブが開く)。 */
  async selectFile(filename: string): Promise<void> {
    const item = this.page.locator(`#file-list .file-item[data-filename="${cssEscape(filename)}"]`);
    await expect(item).toHaveCount(1);
    await item.click();
    await expect(this.page.locator(`#tabbar .editor-tab[data-filename="${cssEscape(filename)}"]`)).toHaveCount(1);
  }

  /** `filename` のタブの閉じるボタンを押す (ファイルはサイドバーに残る)。 */
  async closeTab(filename: string): Promise<void> {
    await this.page.locator(`#tabbar .editor-tab[data-filename="${cssEscape(filename)}"] .tab-close-btn`).click();
  }

  /** 提出物の一覧 (#1443) に見えている行を、上から順に返す。絞り込みで隠れた行は入らない */
  async submissionRows(): Promise<VerifySubmissionRow[]> {
    return this.page.locator('#submission-rows .submission-row:not([hidden])').evaluateAll((rows) =>
      rows.map((row) => {
        const { submission, status, files, record, integrity, brokenAt, temporal, attention } = (row as HTMLElement)
          .dataset;
        return {
          name: submission ?? '',
          status: (status ?? '') as VerifyFileStatus,
          files: Number(files),
          record: record ?? '',
          integrity: integrity ?? null,
          brokenAt: brokenAt === undefined ? null : Number(brokenAt),
          temporal: temporal ?? null,
          attention: attention === 'true',
        };
      })
    );
  }

  submissionRow(name: string): Locator {
    return this.page.locator(`#submission-rows .submission-row[data-submission="${cssEscape(name)}"]`);
  }

  /** 一覧の件数 (`#submission-summary` の `data-*`) */
  async submissionCounts(): Promise<{ total: number; checking: number; intact: number }> {
    const { total, checking, intact } = await this.page
      .locator('#submission-summary')
      .evaluate((el) => ({ ...(el as HTMLElement).dataset }));
    return { total: Number(total), checking: Number(checking), intact: Number(intact) };
  }

  /** `#tabbar .editor-tab[data-active="true"]` の表示名。アクティブなタブが無ければ null。 */
  async activeTabFilename(): Promise<string | null> {
    return this.singleFilename('#tabbar .editor-tab[data-active="true"]');
  }

  /** `#file-list .file-item[data-active="true"]` の表示名。アクティブな行が無ければ null。 */
  async activeFileItemFilename(): Promise<string | null> {
    return this.singleFilename('#file-list .file-item[data-active="true"]');
  }

  /** `#result-status-card[data-filename]`: 結果パネルが判定を出しているファイルの表示名。無ければ null。 */
  async displayedFilename(): Promise<string | null> {
    return this.page.locator('#result-status-card').getAttribute('data-filename');
  }

  /**
   * 結果パネルのチャートタブ (`#tab-<name>`) を **force なしで** 押す。人の操作と同じく、別の要素に
   * 覆われていれば Playwright が押せずに落ちる (#395)。押した結果は `activeChartTab()` で読む。
   */
  async clickChartTab(name: ChartTabName): Promise<void> {
    await this.page.locator(`#tab-${name}`).click({ timeout: 10_000 });
  }

  /** `.chart-tab[data-active="true"]` の `data-tab`。選択中のタブが 1 つに定まらなければ null。 */
  async activeChartTab(): Promise<string | null> {
    const loc = this.page.locator('#chart-section .chart-tab[data-active="true"]');
    return (await loc.count()) === 1 ? loc.getAttribute('data-tab') : null;
  }

  /** `.chart-panel[data-active="true"]` の id から `panel-` を除いたもの。表示中のパネルが 1 つに定まらなければ null。 */
  async activeChartPanel(): Promise<string | null> {
    const loc = this.page.locator('#chart-section .chart-panel[data-active="true"]');
    if ((await loc.count()) !== 1) return null;
    return (await loc.getAttribute('id'))?.replace(/^panel-/, '') ?? null;
  }

  /**
   * `#panel-<name>[data-drawn-events]`: そのパネルのグラフを描いた答案のイベント数 (#1073 / #1077)。
   * 表示中の答案でまだ描いていない (非表示のパネルは表示されるまで描かない) 間は null。
   */
  async chartDrawnEvents(name: ChartTabName): Promise<number | null> {
    const raw = await this.page.locator(`#panel-${name}`).getAttribute('data-drawn-events');
    return raw === null ? null : Number(raw);
  }

  /**
   * `#panel-<name>` の canvas の描画バッファ (`width` × `height`)・CSS 寸法 (`clientWidth` × `clientHeight`)・
   * `devicePixelRatio` (#1073)。描画が画面に反映されるよう 2 フレーム待ってから読む。
   */
  async chartCanvasSize(name: ChartTabName): Promise<ChartCanvasSize> {
    await this.page.evaluate(
      () => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
    );
    return this.page.locator(`#panel-${name} canvas`).evaluate((el) => {
      const canvas = el as HTMLCanvasElement;
      return {
        width: canvas.width,
        height: canvas.height,
        clientWidth: canvas.clientWidth,
        clientHeight: canvas.clientHeight,
        dpr: window.devicePixelRatio,
      };
    });
  }

  /**
   * チャートの共通統計 (`#chart-stats[data-keydown-count][data-mouse-event-count]`。#1077)。結果を描いて
   * いない間は null。
   */
  async chartStats(): Promise<{ keydown: number; mouse: number } | null> {
    const stats = this.page.locator('#chart-stats');
    const keydown = await stats.getAttribute('data-keydown-count');
    const mouse = await stats.getAttribute('data-mouse-event-count');
    return keydown === null || mouse === null ? null : { keydown: Number(keydown), mouse: Number(mouse) };
  }

  /**
   * `#chart-section[data-state]` (#1098)。`no-readable-events` = 表示中の答案に読めるイベントが無いので、チャートの区画
   * (グラフ・共通統計・シークバー) を隠している。読めるイベントのある答案を描いている間は null。
   */
  async chartSectionState(): Promise<string | null> {
    return this.page.locator('#chart-section').getAttribute('data-state');
  }

  /** シークバー (`#seekbar-slider`) の範囲と位置。max は表示中の答案のイベント数、value は適用済みのイベント数。 */
  async seekbarRange(): Promise<{ max: number; value: number }> {
    return this.page.locator('#seekbar-slider').evaluate((el) => {
      const slider = el as HTMLInputElement;
      return { max: Number(slider.max), value: Number(slider.value) };
    });
  }

  /** シークバーを位置 `position` (適用済みのイベント数) へ動かす。 */
  async seekTo(position: number): Promise<void> {
    await this.page.locator('#seekbar-slider').fill(String(position));
    await expect.poll(async () => (await this.seekbarRange()).value).toBe(position);
  }

  /**
   * 表示中の位置を記録どおりに再現できているか (`#seekbar-replay-state[data-state]`)。`fromEvent` は再現できていない
   * 最初のイベントの index で、すべて再現できていれば null (#812)。
   */
  async replayState(): Promise<{ state: string | null; fromEvent: number | null; visible: boolean }> {
    const el = this.page.locator('#seekbar-replay-state');
    const fromEvent = await el.getAttribute('data-from-event');
    return {
      state: await el.getAttribute('data-state'),
      fromEvent: fromEvent === null ? null : Number(fromEvent),
      visible: await el.isVisible(),
    };
  }

  /** セレクタに一致する要素がちょうど 1 つならその `data-filename`、0 個なら null。2 個以上は契約違反。 */
  private async singleFilename(selector: string): Promise<string | null> {
    const loc = this.page.locator(selector);
    const count = await loc.count();
    if (count > 1) throw new Error(`expected at most one ${selector}, found ${count}`);
    return count === 0 ? null : loc.getAttribute('data-filename');
  }

  /** `filenames` を順に選んで判定を読む (選び直すたびに描画し直されることも同時に見る)。 */
  async readVerdicts(filenames: string[]): Promise<VerifyVerdict[]> {
    const out: VerifyVerdict[] = [];
    for (const f of filenames) out.push(await this.readVerdict(f));
    return out;
  }
}

/** フォルダ内の相対パス (`/` 区切り) で置く。無ければ常に読み元のファイル名にする。 */
async function readFolderFilesForPage(files: VerifyFolderFile[]): Promise<Array<{ path: string; base64: string }>> {
  return Promise.all(
    files.map(async (f) => {
      const { path, from } = typeof f === 'string' ? { path: basename(f), from: f } : f;
      return { path, base64: (await readFile(from)).toString('base64') };
    })
  );
}

/** ページへ渡すためにファイルを読む (ページ側で File / OPFS のファイルに戻す)。名前はベース名。 */
async function readFilesForPage(paths: string[]): Promise<Array<{ name: string; base64: string }>> {
  return Promise.all(paths.map(async (p) => ({ name: basename(p), base64: (await readFile(p)).toString('base64') })));
}

/** 属性セレクタの値に入れる文字列のエスケープ (ファイル名の `"` と `\` だけ気にすればよい)。 */
function cssEscape(value: string): string {
  return value.replace(/["\\]/g, '\\$&');
}
