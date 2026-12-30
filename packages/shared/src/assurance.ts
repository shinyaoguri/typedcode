/**
 * 三層保証語彙 (ADR-0020)
 *
 * proof が読み手 (採点者・検証者) に与える保証を、強度の異なる 3 つの独立した層として
 * 機械導出する。**自己申告ラベル (proof.mode) は入力に使わず、実証拠のみから導く**
 * (ADR-0011 §6 の宿題)。
 *
 * - 整合性 (integrity):   記録は事後改変されていないか — 暗号検証、決定的
 * - 時刻アンカー (temporal): 記録はいつ存在したか — サーバ署名 / T0 束縛、決定的
 * - 著述性 (provenance):  打鍵が転写でなく著述に見えるか — **常に advisory**。
 *                          レベルを持たず、判定に昇格させてはならない (ADR-0009)
 *
 * 重要な不変条件:
 * - provenance は何があっても integrity / temporal に影響しない (直交)
 * - 本導出は verifyProofFile の valid を置き換えない (表示語彙の導出であって判定ではない)
 */

/**
 * 整合性: 暗号検証の結果 (決定的)。
 *
 * - proven:  実施すべき暗号検査をすべて実施し、すべて通った
 * - partial: **実施していない検査がある**。現状の唯一の発生源は `fast` モード
 *            (PoSW の反復再計算をスキップする)。spec §8.2 のとおり fast で保証されるのは
 *            「申告 PoSW 値が proof 全体とハッシュ的に一貫している」ことまでで、
 *            「実際に 10,000 回反復したか」は確認していない。改ざんの疑いという意味ではない
 * - failed:  暗号検査のどれかが破れた (改ざん検出)
 * - not-evaluated: **検査を 1 つも実施していない** (#995)。この検証器が規則を持たない版・仕様か、仕様の構造を
 *            満たさないので検証器に渡せなかった入力。改ざんを見つけたわけでも、一部を確かめたわけでもない
 *
 * `partial` を `proven` に丸めないこと (#214)。ADR-0020 は保証語彙を**実際に得た証拠から**
 * 導出することを求めており、未実施の検査を「証明済み」と表示するのは overclaim にあたる。
 * `not-evaluated` を `failed` に丸めると、読めないだけの proof を改ざんと告発する。`partial` に丸めると、
 * 何も確かめていない proof を「改ざんは見つからなかった」と読ませる。受理の条件に使うときは
 * `!== 'failed'` と書かず、通してよい値 (`proven` / `partial`) を列挙する (fail-closed)。
 */
export type IntegrityLevel = 'proven' | 'partial' | 'failed' | 'not-evaluated';

/**
 * 時刻アンカー: 記録の存在時刻がどの程度固定されているか。
 * - anchored:   root サーバアンカー + 署名 cp が密で、最後の署名 cp が最終イベントまで届いている
 *               (token と cp の sessionId も一致)。最終状態への署名は「その時点の内容が存在した
 *               時刻の上界」を与える。各イベントの実時刻を直接証明するわけではない (#295)
 * - partial:    何らかのサーバアンカーはあるが弱い (疎 / post-hoc 疑い / 未署名の末尾 /
 *               root か cp の片方のみ)。post-hoc 疑いと疎はイベント時刻 (ハッシュ対象) とサーバ時刻の照合で
 *               測る (#320、`signedCheckpoints.ts`)。通信断の後にまとめて署名された正直なセッションも、
 *               署名の遅れが許容差 (60s) を超えれば partial に倒れる (過小主張側)
 * - unanchored: サーバ由来の時刻証拠なし (完全オフライン捏造の余地)
 * - exam-t0:    試験 proof。T0 束縛 (封印 + 監督コード) が時刻の regime を担う (ADR-0006)。
 *               **束縛が実際に検証済み (package 提供 + verifyExamBinding 合格) のときのみ** —
 *               自己申告の exam ブロックだけでは名乗れない (#131、ADR-0020)。監督コードなしの試験 (#1624) は
 *               束縛が通っても名乗れず、上の 3 つのどれかになる
 */
export type TemporalLevel = 'anchored' | 'partial' | 'unanchored' | 'exam-t0';

/** 著述性: レベルを持たない advisory サマリ。判定に使ってはならない。 */
export interface ProvenanceAdvisory {
  /**
   * ペースト/ドロップ等の外部入力が無いか (入力出自、ADR-0005)。
   * `integrity` が `not-evaluated` のときは確かめていない (false になるが「外部入力があった」ではない)。
   */
  pureTyping: boolean;
  /** severity が info を超える分析シグナル数 (ADR-0009)。分析未実行は null。 */
  notableSignals: number | null;
  /** 分析の要確認度 0..1 (ADR-0009)。分析未実行は null。 */
  reviewPriority: number | null;
}

export interface AssuranceResult {
  integrity: IntegrityLevel;
  temporal: TemporalLevel;
  provenance: ProvenanceAdvisory;
}

/** 導出に必要な最小の実証拠。UI 固有型に依存しない (verify / verify-cli 両方から使う)。 */
export interface AssuranceInput {
  /**
   * 仕様の検証器が検査を実施したか (`SpecSupport.status === 'supported'`。#995)。false なら、下の値が何であっても
   * 整合性は `not-evaluated`、時刻アンカーは `unanchored` になる。
   *
   * **optional にしないこと**: 渡し忘れが「検査していないのに proven」= overclaim か、「読めないだけなのに failed」=
   * 誤った改ざん告発に倒れる (`poswSkipped` と同じ理由、#214)。
   */
  evaluated: boolean;
  /** メタデータ整合 (typingProofHash / root / metadata 再カウント)。 */
  metadataValid: boolean;
  /** ハッシュチェーン整合 (finalHash / content replay / checkpoint 含む複合)。 */
  chainValid: boolean;
  /** 改竄が検出されたスクリーンショット数 (検証していない場合は省略)。 */
  screenshotsTampered?: number;
  /** 試験 proof の束縛 (ADR-0006)。 */
  exam?: {
    present: boolean;
    packageProvided: boolean;
    /** package 提供時のみ意味を持つ。 */
    bindingValid?: boolean;
    /**
     * 監督コードなしの試験か (limitation `exam-start-not-bound`。#1624 / ADR-1624)。true なら `startToken` は公開の固定値で、
     * 開始の合図の後に始めたことを示さない。
     *
     * **optional にしないこと**: 渡し忘れが「開始の証拠が無いのに exam-t0」= overclaim に倒れる (`poswSkipped` と同じ理由、#214)。
     */
    withoutProctorCode: boolean;
  };
  /** root がサーバアンカーされているか (ADR-0017)。 */
  rootAnchored: boolean;
  /** 署名チェックポイント (ADR-0002/0016)。無ければ省略。 */
  signedCheckpoints?: {
    anchored: boolean;
    valid?: boolean;
    /** anchoring が疎か (`density.sparse`。説明できないサーバ時刻の空白・署名で挟まれていないイベント時刻の幅など。#320) */
    sparse?: boolean;
    /** イベント時刻がサーバ時刻を許容差より先行したか (`temporal.postHocSuspected`。#320) */
    postHocSuspected?: boolean;
    /**
     * 最後の署名 cp が最終イベントを指すか (`coverage.terminalAnchored`。#295)。false なら
     * 未署名の末尾があり、そこはオフラインで書き足せる。
     *
     * **optional にしないこと**: 渡し忘れが「末尾が未署名なのに anchored」= overclaim に倒れる
     * (`poswSkipped` と同じ理由、#214/#295)。
     */
    terminal: boolean;
  };
  /**
   * セッション開始トークンと署名 cp の sessionId が食い違ったか (`FullVerificationResult.sessionTokenMismatch`。
   * spec §6.3)。true なら署名 cp は別セッションのもので、この proof の時刻証拠に数えない (#295 / #329 後半)。
   * 改ざんの検出ではないので integrity には流さない。
   *
   * **optional にしないこと**: 渡し忘れが「別セッションの cp で anchored」= overclaim に倒れる
   * (`poswSkipped` と同じ理由、#214/#295)。
   */
  sessionTokenMismatch: boolean;
  /**
   * PoSW の反復再計算をスキップしたか (`fast` モード。`FullVerificationResult.poswSkipped`)。
   *
   * **optional にしないこと** (#214): 渡し忘れが「未検証なのに proven」= overclaim に倒れる。
   * 検証側は常に自分のモードを知っているので「不明」という第三の状態は存在しない。
   */
  poswSkipped: boolean;
  /** ピュアタイピング (外部入力なし)。 */
  isPureTyping: boolean;
  /** 分析レポートのサマリ (ADR-0009)。分析未実行は省略。 */
  analysis?: {
    reviewPriority: number;
    notableSignals: number;
  };
}

/**
 * 実証拠から三層保証を導出する。
 */
export function deriveAssurance(input: AssuranceInput): AssuranceResult {
  // --- 整合性: 暗号検証はどれか 1 つでも破れたら failed (決定的)。
  //     破れていなくても、実施していない検査が残っていれば proven は名乗らない (#214)。
  const examBindingFailed =
    input.exam?.present === true && input.exam.packageProvided && input.exam.bindingValid === false;
  const cryptoChecksPassed =
    input.metadataValid && input.chainValid && (input.screenshotsTampered ?? 0) === 0 && !examBindingFailed;
  // 改ざん検出は fast モードでも成立する (hash 連鎖・content 再生・metadata は実施済み) ので、
  // failed が partial に優先する。
  // 検査を実施していない入力は、他の値が何であっても not-evaluated (#995)。false で埋まった検査の値を改ざんと読まない。
  const integrity: IntegrityLevel = !input.evaluated
    ? 'not-evaluated'
    : !cryptoChecksPassed
      ? 'failed'
      : input.poswSkipped
        ? 'partial'
        : 'proven';

  // --- 時刻アンカー。検証していない署名を時刻の証拠に数えない。
  const temporal = input.evaluated ? deriveTemporal(input) : 'unanchored';

  // --- 著述性: 常に advisory。レベル化しない。
  const provenance: ProvenanceAdvisory = {
    pureTyping: input.evaluated && input.isPureTyping,
    notableSignals: input.analysis ? input.analysis.notableSignals : null,
    reviewPriority: input.analysis ? input.analysis.reviewPriority : null,
  };

  return { integrity, temporal, provenance };
}

function deriveTemporal(input: AssuranceInput): TemporalLevel {
  // 試験 proof は T0 束縛 (封印 + 監督コード = proctor) が時刻 regime を担う (ADR-0006)。
  // 署名 cp は best-effort の補強であり、有無で regime は変わらない。
  // ただし exam-t0 を名乗れるのは束縛が**実際に検証済み**のときだけ (#131)。exam ブロックは
  // 自己申告で root が自己整合するため、存在だけで昇格させると捏造 proof が時刻 regime を
  // 詐称できる (ADR-0020「自己申告を判定に昇格させない」)。未検証 (package 未提供含む) は
  // 通常のサーバ時刻証拠の導出に落とす。監督コードなしの試験 (#1624) も、コードを知った時刻が証拠にならないので落とす。
  if (
    input.exam?.present &&
    input.exam.packageProvided &&
    input.exam.bindingValid === true &&
    !input.exam.withoutProctorCode
  ) {
    return 'exam-t0';
  }

  const sc = input.signedCheckpoints;
  // 有効な署名 cp 連鎖があるか (anchored だが invalid は時刻証拠として数えない)。
  // token と sessionId が食い違う cp は別セッションのもの (spec §6.3) なので、これも数えない (#295)。
  const hasValidCheckpoints = sc?.anchored === true && sc.valid !== false && !input.sessionTokenMismatch;
  // 最終イベントまで署名が届いていなければ (未署名の末尾)、末尾はオフラインで書き足せる (#295)。
  const checkpointsClean =
    hasValidCheckpoints && sc?.sparse !== true && sc?.postHocSuspected !== true && sc?.terminal === true;

  if (input.rootAnchored && checkpointsClean) {
    return 'anchored';
  }
  if (input.rootAnchored || hasValidCheckpoints) {
    // 片方のみ / 疎 / post-hoc 疑い / 未署名の末尾 — 何らかのサーバ時刻証拠はある
    return 'partial';
  }
  return 'unanchored';
}

/**
 * AnalysisReport から AssuranceInput.analysis を作るヘルパ。
 * notableSignals = severity が 'info' を超える signal 数。
 *
 * `ok` で終わった分析器が 1 つも無ければ (全滅・分析器なし) `undefined` を返す (#301)。
 * 呼び出し側はそれをそのまま `AssuranceInput.analysis` に渡し、provenance の
 * `reviewPriority` / `notableSignals` を `null` (= 分析未実行) にする。signal 0 件の
 * `reviewPriority: 0` を「手掛かりなし」と見せないため。
 */
export function summarizeAnalysisForAssurance(report: {
  reviewPriority: number;
  signals: ReadonlyArray<{ severity: 'info' | 'notice' | 'review' }>;
  analyzerStatus: Readonly<Record<string, { status: string }>>;
}): AssuranceInput['analysis'] {
  const anyAnalyzerOk = Object.values(report.analyzerStatus).some((s) => s.status === 'ok');
  if (!anyAnalyzerOk) return undefined;
  return {
    reviewPriority: report.reviewPriority,
    notableSignals: report.signals.filter((s) => s.severity !== 'info').length,
  };
}
