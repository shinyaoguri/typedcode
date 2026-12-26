/**
 * editor の整形挙動が生む複数文字の contentChange を分類する。
 *
 * Monaco では 1 つの実キーストロークに対して editor が複数文字を挿入することがある:
 *   - `(` → auto-closing が `()` を挿入 (`insertReplacementText`, 長さ 2)
 *   - 閉じ括弧を自動閉じの上から打つ → type-over (`replaceContent`, data=`)`)
 *   - `}` を字下げ行で打つ → auto-dedent (`replaceContent`, data=`}`・rangeLength>0)
 *   - 識別子の Tab/IntelliSense 補完 → 単一行の複数文字挿入 (`insertReplacementText`)
 * これらは「1 キー入力 → 複数文字」の **正規な入力** であり、Pure Typing を崩すべきではない。
 *
 * 一方、GitHub Copilot / Cursor のような **AI がコード全体を生成して Tab で一気に投入** する
 * ケースは記録し後から検出できるようにしたい。これは **複数行のコード塊** として現れる。
 * TypedCode 自身はインライン AI 補完を無効化している前提だが、万一混入しても捕捉する。
 *
 * 区別の基準は **複数行かどうか** (ユーザ確認済み):
 *   - benign  = editor 内部の挿入/置換で「構造文字のみ」または「上限長以内の単一行」
 *               (単一行にも長さ上限を置く (#139)。minify した 1 行プログラムの laundering 対策)
 *   - bulk    = 改行＋実コードを含む複数行の挿入 (AI/スニペットの一括投入。記録・検出対象)
 *
 * いずれも `valid` (暗号的合否) や `bulkInsertEvents` の申告メタデータ照合には影響しない。
 * advisory な `isPureTyping` / 外部入力カウント / 分析シグナルの精度を上げるだけ。
 */

import { REPLACE_EDIT_KINDS_V2 } from '../specs/typingProofV2/constants.js';
import type { EditV2 } from '../specs/typingProofV2/events.js';
import type { StoredEvent, EditorAssistDeclaration } from '../types.js';
import { runToEnd } from '../utils/abortGate.js';
import { isDivergentContentSnapshot, replayEditOf, spliceText } from './replay.js';

/**
 * contentChange が挿入した文字数。**ハッシュ対象の `data` の長さ**で数える (#328)。
 *
 * `insertLength` / `insertedText` はハッシュに入らず proof.json の書き換えで動かせるので使わない。
 * プロセス要約 (`processSummary`) と focus-burst 分析器が同じ定義でバースト量を測るための単一定義。
 * `data` が文字列でない (カーソル位置等のオブジェクト・null) イベントは 0。
 */
export function insertedCharCount(event: Pick<StoredEvent, 'data'>): number {
  return typeof event.data === 'string' ? event.data.length : 0;
}

/** 構造文字: 括弧・クォート・空白。これらだけなら「内容 (コード)」を運べない。 */
const STRUCTURAL_CHARS = /^[()[\]{}<>"'`\s]+$/;

/**
 * editor 内部由来の挿入/置換 inputType (実ペースト/ドロップは含めない)。
 * `insertParagraph` は Monaco が「複数行テキストの単一挿入」(auto-indent 展開・AI/snippet の
 * 一括投入・programmatic insertText) に付ける。空白のみなら benign、コードを含めば bulk。
 */
const EDITOR_INTERNAL_INSERT: ReadonlySet<string> = new Set([
  'insertText',
  'insertReplacementText',
  'replaceContent',
  'insertParagraph',
]);

function isEditorInternalInsert(event: StoredEvent): boolean {
  return (
    event.type === 'contentChange' && typeof event.inputType === 'string' && EDITOR_INTERNAL_INSERT.has(event.inputType)
  );
}

/**
 * events の起動時 `environmentProbe` から editorAssist 宣言を取り出す (無ければ null)。
 * editorAssist は proof の独立フィールドではなく environmentProbe イベント内にある (ADR-0019)。
 * 現状の判定では使わないが、宣言を参照したい将来の分析器のために公開しておく。
 */
export function getEditorAssistDeclaration(events: readonly StoredEvent[]): EditorAssistDeclaration | null {
  for (const event of events) {
    if (event?.type === 'environmentProbe') {
      const data = event.data;
      if (data && typeof data === 'object' && 'editorAssist' in data) {
        return (data as { editorAssist?: EditorAssistDeclaration | null }).editorAssist ?? null;
      }
    }
  }
  return null;
}

/**
 * 単一行 benign (補完) とみなす最大文字数 (#139)。現実の補完は識別子〜1 式程度で、これで
 * 十分収まる。上限が無いと minify した 1 行のプログラム全体 (数千文字) を `insertText`
 * 1 イベントで投入しても isPureTyping を保ててしまう (laundering 口)。
 * 構造文字のみ (内容を運べない) の挿入には適用しない。
 */
export const MAX_BENIGN_SINGLE_LINE_INSERT_CHARS = 120;

/**
 * 「1 キー入力 → 複数文字」の正規な editor 挿入か (括弧自動閉じ・type-over・auto-indent・
 * 単一行の補完)。構造文字のみ、または上限長以内の単一行 (改行を含まない) の editor 内部挿入。
 * 上限を超える単一行挿入は補完として現実的でないため benign にしない (#139)。
 */
export function isBenignEditorInsert(event: StoredEvent): boolean {
  if (!isEditorInternalInsert(event)) return false;
  const data = event.data;
  if (typeof data !== 'string' || data.length === 0) return false;
  if (STRUCTURAL_CHARS.test(data)) return true; // 括弧/クォート/空白のみ (内容を運べない)
  return !/[\r\n]/.test(data) && data.length <= MAX_BENIGN_SINGLE_LINE_INSERT_CHARS; // 単一行 = 補完 (上限つき)
}

/**
 * AI/スニペットによる **複数行のコード一括投入** か (改行＋実コードを含む editor 内部挿入)。
 * 記録・検出対象。空白のみの複数行 (auto-indent) は対象外 (benign)。
 */
export function isMultiLineBulkInsert(event: StoredEvent): boolean {
  if (!isEditorInternalInsert(event)) return false;
  const data = event.data;
  if (typeof data !== 'string') return false;
  return /[\r\n]/.test(data) && /\S/.test(data);
}

/**
 * 「疑わしい一括挿入」か (bulkInsertEvents メタデータのカウント対象)。
 *
 * verifier (`verification.ts` の再計算) と editor (`StatisticsCalculator` の申告) の
 * **単一の真実源**。過去に両者へ別実装で置かれ、verifier だけが `insertFromInternalPaste`
 * (rangeOffset 付き・実挿入) を数える分岐を持ってドリフトしていた (#140)。editor が
 * rangeOffset 付き内部ペーストを出し始めた瞬間、申告 < 再計算で `verifyProofMetadata` の
 * bulkInsertEvents 照合が失敗し、正規 proof が invalid になる時限バグだった。
 *
 * **この定義を変えると既存 proof の bulkInsertEvents 照合が壊れ後方互換を失う** (verifier の
 * 再計算値が変わるため)。変更時は proof フォーマット互換性を必ず検討すること。
 */
export function isSuspiciousBulkInsert(event: StoredEvent): boolean {
  if (event.type !== 'contentChange') return false;

  if (event.inputType === 'replaceContent' || event.inputType === 'insertReplacementText') {
    return true;
  }

  // 内容を実際に挿入する大きな insertFromInternalPaste は怪しい。手製 proof がバルク挿入を
  // 「内部ペースト」と偽装して isPureTyping 判定を回避するのを防ぐ (verifier は inputType ラベルを
  // 信用するしかないため)。editor が出す正規の内部ペースト監査イベントは rangeOffset==null で
  // verifyContentReplay 上スキップされる (内容を挿入しない) ので、ここには該当しない。
  if (
    event.inputType === 'insertFromInternalPaste' &&
    event.rangeOffset != null &&
    typeof event.data === 'string' &&
    event.data.length > 1
  ) {
    return true;
  }

  return event.inputType === 'insertText' && typeof event.data === 'string' && event.data.length > 1;
}

/**
 * セッション内在性 (session provenance) の逐次台帳 (#138)。
 *
 * 内部ペースト (自分のコードのコピペ = 許可) の実挿入を AI 一括投入と区別するために使う。
 * 従来は `insertFromInternalPaste` の監査マーカーの data を**無条件に**許可リスト化していた
 * ため、手製 proof で「マーカー(data=AI コード) + insertParagraph(同一 data)」のペアを
 * 作るだけで isPureTyping を保てる laundering 口だった (#138)。マーカーは自己申告であり、
 * 判定の入力にしない (ADR-0020)。
 *
 * 代わりに、editor 側 `SessionContentRegistry` の判定 (コピー登録 or 現文書の部分文字列)
 * を verifier 側で replay により再現する。events を記録順に 1 度ずつ `checkAndApply` へ
 * 通すと、イベント適用**前**の状態に対して「このイベントの内容はセッション由来か」を返す:
 *   (a) それ以前の `copyOperation` の data と完全一致し、かつその data がコピー時点の
 *       replay 文書の部分文字列だった (捏造 copyOperation ごと持ち込む偽装も塞ぐ)。
 *       コピー済み内容は編集で消えても有効 (editor の copiedContent と同じ)
 *   (b) 適用前の replay 文書の部分文字列である
 *   (c) 直前の編集で文書から消えた文字列と完全に一致する (#1310。Alt+↑ / Alt+↓ の行の移動)
 * (b) と (c) は、改行 1 つと 1 行だけの挿入なら、改行を反対の端へ移した形でも見る (`withLineBreakAtOtherEnd`)。
 * 「適用前」が重要 — 事前パスの許可リスト方式だと「実挿入 → マーカー」と並べ替えるだけで
 * 挿入後の文書を根拠に自己検証できてしまう。
 *
 * 限界: 別タブからのコピペは正規でもこの proof (= 1 タブ) 内では検証できず、bulk 扱いに
 * なる (advisory の isPureTyping が崩れるだけで valid は不変)。タブ横断の突合は ZIP 全体を
 * 見る呼び出し側の将来課題。
 */
export class SessionProvenanceLedger {
  private content = '';
  private verifiedCopies = new Set<string>();
  /** 直前の編集で文書から消えた文字列 (無ければ空)。文書を変えないイベントでは変わらない */
  private lastRemoved = '';

  /**
   * 適用済みイベントまでの replay 文書 (読み取り専用)。
   * 呼び出し側が `checkAndApply` の**前**に snapshot 乖離判定 (#175) へ渡すために公開する。
   */
  get currentContent(): string {
    return this.content;
  }

  /** この文字列がセッション由来か (いまの replay 文書か、検証済みのコピーに対する判定)。台帳は進めない */
  isSessionDerived(text: string): boolean {
    return text.length > 0 && (this.verifiedCopies.has(text) || this.content.includes(text));
  }

  /** 直前まで文書にあった文字列を、行の移動のように入れ直したものか (#1310) */
  private isMovedText(text: string): boolean {
    if (text.length === 0) return false;
    if (text === this.lastRemoved) return true;
    const moved = withLineBreakAtOtherEnd(text);
    return moved !== null && (moved === this.lastRemoved || this.content.includes(moved));
  }

  /**
   * イベントを 1 つ進める。返り値は「このイベントの data がセッション由来か」
   * (適用前の文書・直前の編集で消えた文字列・検証済みコピーに対する判定)。events の記録順に全イベントを通すこと。
   */
  checkAndApply(event: StoredEvent): boolean {
    const data = typeof event.data === 'string' ? event.data : null;
    const sessionDerived = data !== null && this.isSessionDerived(data);

    if (event.type === 'copyOperation') {
      // コピー内容が当時の文書に実在したときだけ「セッション由来」と認める。
      if (sessionDerived && data !== null) this.verifiedCopies.add(data);
      return sessionDerived;
    }

    // #175: 乖離した contentSnapshot は台帳に取り込まない。取り込むと持ち込んだ内容の
    // 部分文字列が以後「セッション由来」と誤認され、内部ペースト検証の迂回路になる。
    // 正規 snapshot は replay と常に一致する no-op なので、この分岐は正直な proof に影響しない。
    if (isDivergentContentSnapshot(event, this.content)) {
      return false;
    }

    // 文書と一致する contentSnapshot は何も変えない (直前の編集で消えた文字列も覚えたままにする)
    const edit = event.type === 'contentSnapshot' ? null : replayEditOf(this.content, event);
    if (!edit) return sessionDerived;
    const moved = !sessionDerived && event.type === 'contentChange' && this.isMovedText(edit.text);
    this.lastRemoved = this.content.slice(edit.offset, edit.offset + edit.rangeLength);
    this.content = spliceText(this.content, edit);
    return sessionDerived || moved;
  }
}

/**
 * 改行 1 つと 1 行だけの文字列の、改行を反対の端へ移したもの。それ以外は null。
 * Monaco は行の移動を「改行 + 行」を消して「行 + 改行」を入れる (またはその逆の) 編集で出すので、行の中身が同じでも、
 * 消えた文字列と入った文字列は一致しない (#1310)。
 */
function withLineBreakAtOtherEnd(text: string): string | null {
  const [, before = '', line = '', after = ''] = /^(\r?\n)?([^\r\n]*)(\r?\n)?$/.exec(text) ?? [];
  if (!/\S/.test(line) || (before === '') === (after === '')) return null;
  return after + line + before;
}

/**
 * 複数行 bulk 挿入のうち「記録・検出すべきもの」か (内部ペーストの実挿入は除外する)。
 * `sessionDerived` は `SessionProvenanceLedger.checkAndApply` が当該イベントに返した値
 * (#138: マーカー由来の許可リストではなく、replay で検証したセッション内在性)。
 */
export function isFlaggedBulkInsert(event: StoredEvent, sessionDerived: boolean): boolean {
  if (!isMultiLineBulkInsert(event)) return false;
  // 内部ペースト (自分のコード) の実挿入は許可。AI/外部の一括投入だけ残す。
  return !sessionDerived;
}

/**
 * Pure Typing を崩す「正規でない一括挿入」か。`evaluatePureTyping` の (a) と (b) の条件そのもので、
 * 材料の量の要約 (`analysis/coverage.ts`) が「別の所見が扱う挿入」を同じ条件で見分けるために関数にしてある (#721)。
 * `sessionDerived` は `SessionProvenanceLedger.checkAndApply` が当該イベントに返した値。
 */
export function isNonBenignBulkInsert(event: StoredEvent, sessionDerived: boolean): boolean {
  return (
    (isSuspiciousBulkInsert(event) && !isBenignEditorInsert(event) && !sessionDerived) ||
    isFlaggedBulkInsert(event, sessionDerived)
  );
}

/**
 * イベントの編集の原因 `edit` (typing-proof@2。system-spec §4.12)。**hash の対象に入っているときだけ**返す (#1143)。
 *
 * `edit` が hash の対象に入るのは PoSW を持たない仕様だけ。legacy 1.2.0 と typing-proof@1 のイベントは必ず `posw` を持ち、
 * `edit` を書き足しても hash が変わらないので、`posw` のあるイベントの `edit` は読まない (不変条件 12 と同じ理由。
 * 他人の proof に書き足して Pure Typing を崩せてしまう)。typing-proof@2 のイベントが `posw` を持てば hash の検査が落ちる。
 */
export function hashedEditOf(event: StoredEvent): EditV2 | null {
  const { posw, edit } = event as Omit<StoredEvent, 'posw'> & { posw?: unknown; edit?: EditV2 | null };
  return posw === undefined ? (edit ?? null) : null;
}

const REPLACE_EDIT_KINDS: ReadonlySet<string> = new Set(REPLACE_EDIT_KINDS_V2);

/**
 * 検索・置換の窓からの編集で、置換の文字列に外部から貼った・落としたものが入っているか (#1143、ADR-0069 決定 3)。
 * **外部からの貼り付けと同じに扱う**。コードに入った時点の編集だけで決め、`replacePerformed` の有無は見ない
 * (欠けていても、外部の文字列がコードに入ったことは変わらない)。出どころの分からない `unknown` は数えない。
 */
export function isExternalReplacement(event: StoredEvent): boolean {
  const edit = hashedEditOf(event);
  return (
    edit !== null &&
    REPLACE_EDIT_KINDS.has(edit.kind) &&
    (edit.replacementSource === 'pasted' || edit.replacementSource === 'mixed')
  );
}

/**
 * このイベントが Pure Typing を崩すか。`evaluatePureTyping` の条件そのもので、プロセス要約が「何が崩したか」を同じ条件で
 * 分けるために関数にしてある。`sessionDerived` と `divergentSnapshot` は、イベントを当てる前の文書に対する判定。
 */
export function breaksPureTyping(event: StoredEvent, sessionDerived: boolean, divergentSnapshot: boolean): boolean {
  return (
    event.inputType === 'insertFromPaste' ||
    event.inputType === 'insertFromDrop' ||
    isExternalReplacement(event) ||
    divergentSnapshot ||
    isNonBenignBulkInsert(event, sessionDerived)
  );
}

/** `evaluatePureTyping` の結果。isPureTyping の内訳を呼び出し側へ返す。 */
export interface PureTypingEvaluation {
  /** advisory な「打鍵だけで書かれたか」。決定ロジックは `evaluatePureTyping` だけが持つ。 */
  isPureTyping: boolean;
  /** isPureTyping を崩した bulk 挿入の件数 (benign / 検証済み内部ペーストを除いたもの)。 */
  nonBenignBulkInsertCount: number;
  /** `isSuspiciousBulkInsert` の素のヒット位置。`metadata.bulkInsertEvents` の再計算値。 */
  suspiciousBulkInsertEventIndexes: number[];
  /** replay 文書と乖離した contentSnapshot の位置 (#175)。 */
  divergentContentSnapshotEventIndexes: number[];
}

/**
 * advisory な `isPureTyping` の **単一の判定点** (#235)。
 *
 * 以前は 3 箇所に別々の式があり、export 時の自己申告 (`TypingProof`) は
 * `bulkInsertEvents === 0`、つまり benign 除外なしの厳しい式だった。Monaco の括弧自動閉じ
 * (既定 on) で `(` を 1 つ打つだけで自己申告が false に落ち、採点側 (`verifyProofMetadata`)
 * の true と食い違う値が proof に焼かれていた。判定はこの関数だけが持つ。
 *
 * isPureTyping を崩すのは 5 つ:
 *  - 外部ペースト / ドロップ (禁止入力そのもの)
 *  - 外部から貼った文字列での検索・置換 (`isExternalReplacement`。typing-proof@2 だけ。#1143)
 *  - 「正規でない bulk 挿入」= (a) 従来の suspicious bulk (insertReplacementText /
 *    replaceContent / insertText>1 / 大きな内部ペースト) のうち benign (括弧自動閉じ・
 *    上限内の単一行補完) と検証済み内部ペースト (#138) を除いたもの、(b) 複数行の実コード
 *    一括投入 (AI/snippet)。Monaco は (b) を `insertParagraph` で記録するので (a) の
 *    suspicious 判定には載らず、別途拾う必要がある
 *  - replay 文書と乖離した contentSnapshot (#175。挿入イベント無しで文書を丸ごと差し替え
 *    られる唯一の口)
 *
 * **`metadata.bulkInsertEvents` (= `suspiciousBulkInsertEventIndexes.length`) の定義は
 * ここでも変えない。** `verifyProofMetadata` が申告値との完全一致を要求するため、変えると
 * 既存 proof が invalid になる (`isSuspiciousBulkInsert` の警告コメント参照)。
 */
export function evaluatePureTyping(events: readonly StoredEvent[]): PureTypingEvaluation {
  return runToEnd(pureTypingSteps(events));
}

/** `evaluatePureTyping` の本体。1 件ごとに仕事量を `yield` する (中断できる検証が `runSteps` で進める。#1060) */
export function* pureTypingSteps(events: readonly StoredEvent[]): Generator<number, PureTypingEvaluation> {
  let isPureTyping = true;
  let nonBenignBulkInsertCount = 0;
  const suspiciousBulkInsertEventIndexes: number[] = [];
  const divergentContentSnapshotEventIndexes: number[] = [];
  // #138: 内部ペーストの許可はマーカー (自己申告) でなく、replay で検証したセッション内在性。
  const ledger = new SessionProvenanceLedger();

  for (let i = 0; i < events.length; i++) {
    const event = events[i];
    if (!event) continue;

    // 乖離判定は台帳へ適用する**前**の文書に対して行う (適用後だと必ず一致してしまう)。
    const divergentSnapshot = isDivergentContentSnapshot(event, ledger.currentContent);
    if (divergentSnapshot) divergentContentSnapshotEventIndexes.push(i);
    const sessionDerived = ledger.checkAndApply(event);
    if (breaksPureTyping(event, sessionDerived, divergentSnapshot)) isPureTyping = false;
    if (isSuspiciousBulkInsert(event)) suspiciousBulkInsertEventIndexes.push(i);
    if (isNonBenignBulkInsert(event, sessionDerived)) nonBenignBulkInsertCount++;
    yield 1;
  }

  return {
    isPureTyping,
    nonBenignBulkInsertCount,
    suspiciousBulkInsertEventIndexes,
    divergentContentSnapshotEventIndexes,
  };
}
