/**
 * 記録の再生から、C の構造の変化と実行の時系列を取り出す (#1022)。
 *
 * - 入力は `@typedcode/verifier/replay` の再生。検証はそちらが済ませ、ここの失敗は検証の結論に影響しない
 * - 出すのは事実 (どの構造が、どのイベントで、何回目の実行の後に、どう変わったか) だけ。点数・判定・所見は出さない (ADR-0023)
 * - プログラムは実行しない。実行の結果は、記録された値を並べるだけ
 */

import type { ProofReplay, ReplayEvent } from '@typedcode/verifier/replay';
import type { ProofDecision } from '@typedcode/verifier';
import { CharacterLog } from './characterLog.js';
import type { ConstructKind, ConstructPart, ParsedConstruct, StructureParser } from './cParser.js';
import { comparisonKeyOf, displayTextOf } from './sourceText.js';

/** 両端を含むイベントの範囲 (元の `proof.events` の添字) */
export interface EventRange {
  from: number;
  to: number;
}

export interface PartText {
  name: ConstructPart['name'];
  text: string;
}

export interface PartChange {
  name: ConstructPart['name'];
  /** その部分が無かったら null */
  before: string | null;
  after: string | null;
}

interface ChangeBase {
  kind: ConstructKind;
  /** 外側の構造の見出し (例: `['main', 'for']`) */
  path: string[];
  events: EventRange;
  /** `events.to` より前に始まった最後の実行 (`runs` の添字)。まだ実行していなければ null */
  afterRun: number | null;
}

export type StructureChange =
  /**
   * 新しく書いた。`provided` は、雛形として最初から入っていたもの。`events` が実行をまたいでいれば、その実行の時点では
   * まだ読める形ではなかった
   */
  | (ChangeBase & { type: 'added'; parts: PartText[]; provided: boolean })
  /** 同じ構造の一部を書き換えた */
  | (ChangeBase & { type: 'modified'; parts: PartChange[] })
  /** 構文の誤りを残したまま実行し、その後で読める形になった。`parts` は、実行した時の形と直した形 */
  | (ChangeBase & { type: 'repaired'; brokenAtRun: number; parts: PartChange[] })
  /** 消した。`textRemains` は、文字は残っているが構造ではなくなったもの (コメントにした、など) */
  | (ChangeBase & { type: 'removed'; parts: PartText[]; textRemains: boolean })
  /** 消したものと同じ内容が、1 回の編集で別の所に入った (切り取りと貼り付け・行の入れ替え)。`removed` も別に出る */
  | (ChangeBase & { type: 'moved'; parts: PartText[]; removedAt: number })
  /** 消したものが、元に戻す操作かコメントを外す操作で戻った。`removed` も別に出る */
  | (ChangeBase & { type: 'restored'; parts: PartText[]; removedAt: number });

export interface ProgramRun {
  startEventIndex: number;
  /** 結果の記録が無ければ null */
  resultEventIndex: number | null;
  /** 記録された結果 (`success`・`failure` など)。結果か値の記録が無ければ null */
  outcome: string | null;
  exitCode: number | null;
  /** 実行した時の本文に構文の誤りが無かったか。構造を解析していなければ null */
  syntaxComplete: boolean | null;
  /**
   * 誤りを残して実行した後、本文全体が読める形になるまでの編集。閉じ括弧の欠けのように、1 つの構造の `repaired` に
   * ならない直し方も、ここには出る。誤りが無かった・直していないなら null
   */
  repairedBy: EventRange | null;
}

/** 実行の記録が無いことは、実行しなかったことの証明ではない (記録の外で動かした場合も同じ形になる) */
export type RunHistory = { status: 'recorded'; runs: ProgramRun[] } | { status: 'not-recorded' };

/** 最後の本文にある構造 1 つと、残っている文字が入ったイベント (文字を消しただけの書き換えは、範囲に現れない) */
export interface FinalConstruct {
  kind: ConstructKind;
  path: string[];
  parts: PartText[];
  events: EventRange;
  provided: boolean;
}

export type StructureResult =
  | {
      status: 'analyzed';
      /** 最後の本文に構文の誤りが無いか。`incomplete` なら、読めた構造だけを返している */
      finalSyntax: 'complete' | 'incomplete';
      /** 構造の変化。見つけた順 */
      changes: StructureChange[];
      /** 最後の本文の構造。本文の順 */
      constructs: FinalConstruct[];
      /** 本文を解析した回数と、そのうち構文の誤りが残っていた回数 */
      parsed: { total: number; incomplete: number };
    }
  | { status: 'unsupported-language'; language: string }
  /** 言語の記録が無い (legacy の proof など)。呼び出し側が `language` を渡せば解析する */
  | { status: 'language-not-recorded' }
  /** 記録の一部を再生できない。残りから推測しない */
  | { status: 'replay-incomplete'; fromEventIndex: number }
  | { status: 'analysis-failed'; message: string };

export interface StructureHistory {
  /** 元の記録の検証の結論。検証せずに開いた再生なら `not-verified` */
  verification: ProofDecision | 'not-verified';
  runs: RunHistory;
  structure: StructureResult;
}

export interface StructureHistoryOptions {
  /** 言語の記録が無い proof の言語 */
  language?: string;
}

const SUPPORTED_LANGUAGE = 'c';

/** 対応づけのために覚えておく、部分 1 つの内容 */
interface KnownPart extends PartText {
  key: string;
  ids: number[];
}

interface KnownConstruct {
  kind: ConstructKind;
  path: string[];
  parts: KnownPart[];
  /** 構文の誤りを残したまま実行したときの、その実行 */
  brokenAtRun: number | null;
  /** 変化として出したことがあるか。誤りを残して実行しただけの構造は、直るまで出さない */
  announced: boolean;
}

interface AddedConstruct {
  id: number;
  construct: KnownConstruct;
}

interface RemovedConstruct {
  id: number;
  at: number;
}

const keyOf = (construct: KnownConstruct): string =>
  [construct.kind, ...construct.parts.map((part) => `${part.name}\n${part.key}`)].join('\n\n');

const textsOf = (parts: KnownPart[]): PartText[] => parts.map(({ name, text }) => ({ name, text }));

function rangeOf(events: number[]): EventRange {
  let from = events[0]!;
  let to = from;
  for (const event of events) {
    if (event < from) from = event;
    if (event > to) to = event;
  }
  return { from, to };
}

/** 編集の続きとして打って越えられるもの。自動で入った閉じ括弧を打って越えても、編集は記録されない */
const CLOSERS = /^[\s)\]}"';]*$/;

interface PreviousEdit {
  start: number;
  end: number;
  group: number | null;
}

class StructureTracker {
  readonly changes: StructureChange[] = [];
  readonly parsed = { total: 0, incomplete: 0 };
  /** 実行ごとの、その時の本文の構文 */
  readonly syntaxAtRuns: Array<Pick<ProgramRun, 'repairedBy'> & { syntaxComplete: boolean }> = [];
  readonly #parser: StructureParser;
  readonly #runStarts: number[];
  readonly #log = new CharacterLog();
  readonly #templateEvents = new Set<number>();
  readonly #undoEvents = new Set<number>();
  /** 構造を見分ける文字の番号 → 最後に読めたときの内容 */
  readonly #known = new Map<number, KnownConstruct>();
  /** 消した構造。内容ごとに、消した順 */
  readonly #removed = new Map<string, RemovedConstruct[]>();
  #content = '';
  #lastEditEvent = -1;
  #previousEdit: PreviousEdit | null = null;
  #pending = false;
  /** 最後の実行の後の、最初の編集 */
  #firstEditAfterRun: number | null = null;
  #latest: { constructs: ParsedConstruct[]; complete: boolean } = { constructs: [], complete: true };

  constructor(parser: StructureParser, runStarts: number[]) {
    this.#parser = parser;
    this.#runStarts = runStarts;
  }

  edit(
    event: ReplayEvent,
    edit: { offset: number; deletedLength: number; insertedText: string },
    content: string
  ): void {
    const group = event.editReason?.status === 'recorded' ? event.editReason.value.group : null;
    if (!this.#continues(edit, group)) this.settle();
    this.#log.apply(edit, this.#content, event.index);
    if (content !== this.#content) {
      this.#pending = true;
      this.#lastEditEvent = event.index;
      this.#firstEditAfterRun ??= event.index;
    }
    if (event.effect === 'template') this.#templateEvents.add(event.index);
    if (event.inputType === 'historyUndo' || event.inputType === 'historyRedo') this.#undoEvents.add(event.index);
    this.#content = content;
    // 記録と同じ本文で全体を置き換える snapshot は、編集の位置を動かさない
    if (event.effect === 'edit') {
      this.#previousEdit = { start: edit.offset, end: edit.offset + edit.insertedText.length, group };
    } else if (event.effect === 'template') {
      this.settle();
    }
  }

  #continues(edit: { offset: number; deletedLength: number }, group: number | null): boolean {
    const previous = this.#previousEdit;
    if (!previous) return true;
    if (group !== null && group === previous.group) return true;
    // 前へ戻った編集は、書いたものを見直したとみなす
    if (edit.offset + edit.deletedLength < previous.start) return false;
    return edit.offset <= previous.end || CLOSERS.test(this.#content.slice(previous.end, edit.offset));
  }

  /** 実行の直前の本文を読む。誤りを残したままの構造を覚える */
  run(): void {
    this.settle();
    const runIndex = this.syntaxAtRuns.length;
    for (const parsed of this.#latest.constructs) {
      if (parsed.intact) continue;
      const id = this.#log.idAt(parsed.anchor);
      const announced = this.#known.get(id)?.announced ?? false;
      this.#known.set(id, { ...this.#contentOf(parsed), brokenAtRun: runIndex, announced });
    }
    this.syntaxAtRuns.push({ syntaxComplete: this.#latest.complete, repairedBy: null });
    this.#firstEditAfterRun = null;
  }

  /** たまった編集の後の本文を解析し、前に読めたときと比べる */
  settle(): void {
    if (!this.#pending) return;
    this.#pending = false;
    this.#latest = this.#parser.parse(this.#content);
    this.parsed.total++;
    if (this.#latest.complete) this.#noteRepair();
    else this.parsed.incomplete++;
    this.#compareWithKnown(false);
  }

  #noteRepair(): void {
    const run = this.syntaxAtRuns.at(-1);
    if (!run || run.syntaxComplete || run.repairedBy || this.#firstEditAfterRun === null) return;
    run.repairedBy = { from: this.#firstEditAfterRun, to: this.#lastEditEvent };
  }

  /** 記録の最後。誤りが残ったままなら、立て直せない範囲の中の構造も、これ以上待たずに出す */
  finish(): void {
    this.settle();
    if (!this.#latest.complete) this.#compareWithKnown(true);
  }

  #compareWithKnown(isFinal: boolean): void {
    const present = new Set<number>();
    const added: AddedConstruct[] = [];
    const modified: Array<() => void> = [];
    for (const parsed of this.#latest.constructs) {
      const id = this.#log.idAt(parsed.anchor);
      const known = this.#known.get(id);
      // 立て直せない範囲の中の構造は、誤りが直るまで信じない。書いた時点は文字の側に残るので、待っても失われない
      if (!parsed.intact || (parsed.insideError && !isFinal)) {
        if (known?.kind === parsed.kind) present.add(id);
        continue;
      }
      const construct = this.#contentOf(parsed);
      if (known?.kind === construct.kind) {
        present.add(id);
        this.#known.set(id, construct);
        modified.push(() => this.#compare(known, construct));
      } else {
        added.push({ id, construct });
      }
    }

    const renamed = this.#matchByRemainingText(present, added);
    this.#dropMissing(present, new Set(added.map(({ id }) => id)));
    for (const { id, construct } of added) {
      this.#known.set(id, construct);
      const before = renamed.get(id);
      if (before) this.#compare(before, construct);
      else this.#add(id, construct);
    }
    for (const compare of modified) compare();
  }

  /**
   * 見分ける文字ごと書き換えた構造 (変数や関数の名前を変えた、など) を、残っているほかの文字で対応づける。
   * 対応した前の構造は `#known` から外す
   */
  #matchByRemainingText(present: ReadonlySet<number>, added: AddedConstruct[]): Map<number, KnownConstruct> {
    const matched = new Map<number, KnownConstruct>();
    if (added.length === 0) return matched;
    const owners = new Map<number, number>();
    for (const [id, construct] of this.#known) {
      if (present.has(id) || this.#log.deletedAt(id) === null) continue;
      for (const part of construct.parts) for (const each of part.ids) owners.set(each, id);
    }
    for (const { id, construct } of added) {
      for (const each of construct.parts.flatMap((part) => part.ids)) {
        const owner = owners.get(each);
        const before = owner === undefined ? undefined : this.#known.get(owner);
        if (owner === undefined || before?.kind !== construct.kind) continue;
        matched.set(id, before);
        this.#known.delete(owner);
        break;
      }
    }
    return matched;
  }

  /** 最後の本文にある構造 */
  finalConstructs(): FinalConstruct[] {
    return this.#latest.constructs
      .filter((parsed) => parsed.intact)
      .map((parsed) => {
        const construct = this.#contentOf(parsed);
        const events = this.#writtenAt(this.#log.idAt(parsed.anchor), construct);
        return {
          kind: construct.kind,
          path: construct.path,
          parts: textsOf(construct.parts),
          events,
          provided: this.#isProvided(events),
        };
      });
  }

  get finalSyntax(): 'complete' | 'incomplete' {
    return this.#latest.complete ? 'complete' : 'incomplete';
  }

  #contentOf(parsed: ParsedConstruct): KnownConstruct {
    const parts = parsed.parts.map(({ name, start, end }) => {
      const source = this.#content.slice(start, end);
      return { name, text: displayTextOf(source), key: comparisonKeyOf(source), ids: this.#log.idsIn(start, end) };
    });
    return { kind: parsed.kind, path: parsed.path, parts, brokenAtRun: null, announced: true };
  }

  /**
   * 前に読めた構造のうち、もう無いもの。見分ける文字が残っていて本文に誤りがあるときは、誤りのせいで読めないだけ
   * かもしれないので、消したことにせず次に読めるまで待つ
   */
  #dropMissing(present: ReadonlySet<number>, replaced: ReadonlySet<number>): void {
    for (const [id, construct] of this.#known) {
      if (present.has(id)) continue;
      const deletedAt = this.#log.deletedAt(id);
      if (deletedAt === null && !this.#latest.complete && !replaced.has(id)) continue;
      this.#known.delete(id);
      if (!construct.announced) continue;
      const at = deletedAt ?? this.#lastEditEvent;
      const key = keyOf(construct);
      this.#removed.set(key, [...(this.#removed.get(key) ?? []), { id, at }]);
      this.changes.push({
        type: 'removed',
        ...this.#base(construct, { from: at, to: at }),
        parts: textsOf(construct.parts),
        textRemains: deletedAt === null,
      });
    }
  }

  #add(id: number, construct: KnownConstruct): void {
    const events = this.#writtenAt(id, construct);
    const base = this.#base(construct, events);
    const parts = textsOf(construct.parts);
    const key = keyOf(construct);
    const candidates = this.#removed.get(key) ?? [];
    const source = candidates.find((entry) => entry.id === id) ?? candidates.at(-1);
    const isSameText = source?.id === id;
    // 1 文字ずつ打った同じ文は、動かしたのではなく書いたもの
    if (source && construct.parts.length > 0 && (isSameText || events.from === events.to)) {
      this.#removed.set(
        key,
        candidates.filter((entry) => entry !== source)
      );
      const type = isSameText || this.#undoEvents.has(events.to) ? 'restored' : 'moved';
      this.changes.push({ type, ...base, parts, removedAt: source.at });
    } else {
      this.changes.push({ type: 'added', ...base, parts, provided: this.#isProvided(events) });
    }
  }

  #compare(before: KnownConstruct, after: KnownConstruct): void {
    const names = new Set([...before.parts, ...after.parts].map((part) => part.name));
    const parts: PartChange[] = [];
    const events: number[] = [];
    for (const name of names) {
      const old = before.parts.find((part) => part.name === name);
      const now = after.parts.find((part) => part.name === name);
      if (old?.key === now?.key) continue;
      parts.push({ name, before: old?.text ?? null, after: now?.text ?? null });
      const oldIds = new Set(old?.ids);
      for (const id of oldIds) {
        const deletedAt = this.#log.deletedAt(id);
        if (deletedAt !== null) events.push(deletedAt);
      }
      for (const id of now?.ids ?? []) if (!oldIds.has(id)) events.push(this.#log.insertedAt(id));
    }
    // 括弧や `;` のように部分の外にある誤りを直したときは、部分の文字は変わらない
    if (parts.length === 0 && before.brokenAtRun === null) return;
    const base = this.#base(after, rangeOf(events.length > 0 ? events : [this.#lastEditEvent]));
    if (before.brokenAtRun === null) this.changes.push({ type: 'modified', ...base, parts });
    else this.changes.push({ type: 'repaired', ...base, brokenAtRun: before.brokenAtRun, parts });
  }

  #base(construct: KnownConstruct, events: EventRange): ChangeBase {
    let afterRun = -1;
    while (afterRun + 1 < this.#runStarts.length && this.#runStarts[afterRun + 1]! < events.to) afterRun++;
    return { kind: construct.kind, path: construct.path, events, afterRun: afterRun === -1 ? null : afterRun };
  }

  #writtenAt(id: number, construct: KnownConstruct): EventRange {
    return rangeOf([id, ...construct.parts.flatMap((part) => part.ids)].map((each) => this.#log.insertedAt(each)));
  }

  #isProvided(events: EventRange): boolean {
    return events.from === events.to && this.#templateEvents.has(events.from);
  }
}

/** 記録された実行。結果は、直前の開始に対応させる */
function runsOf(replay: ProofReplay): ProgramRun[] {
  const runs: ProgramRun[] = [];
  for (let index = 0; index < replay.eventCount; index++) {
    const { execution } = replay.event(index);
    if (!execution) continue;
    const open = runs.at(-1);
    if (execution.phase === 'start') {
      runs.push({
        startEventIndex: index,
        resultEventIndex: null,
        outcome: null,
        exitCode: null,
        syntaxComplete: null,
        repairedBy: null,
      });
    } else if (open && open.resultEventIndex === null) {
      open.resultEventIndex = index;
      open.outcome = execution.outcome.status === 'recorded' ? execution.outcome.value : null;
      open.exitCode = execution.exitCode.status === 'recorded' ? execution.exitCode.value : null;
    }
  }
  return runs;
}

/** 最後に記録された言語 */
function recordedLanguageOf(replay: ProofReplay): string | null {
  for (let index = replay.eventCount - 1; index >= 0; index--) {
    const { type, data } = replay.event(index);
    if (type !== 'languageSet') continue;
    const language = (data as { language?: unknown } | null)?.language;
    return typeof language === 'string' ? language : null;
  }
  return null;
}

function analyzeStructure(
  replay: ProofReplay,
  parser: StructureParser,
  runs: ProgramRun[],
  language: string | null
): StructureResult {
  if (language === null) return { status: 'language-not-recorded' };
  if (language !== SUPPORTED_LANGUAGE) return { status: 'unsupported-language', language };

  const tracker = new StructureTracker(
    parser,
    runs.map((run) => run.startEventIndex)
  );
  for (const { event, edit, state } of replay.frames()) {
    if (state.status !== 'exact') return { status: 'replay-incomplete', fromEventIndex: state.gap.fromEventIndex };
    if (edit) tracker.edit(event, edit, state.content);
    if (event.execution?.phase === 'start') tracker.run();
  }
  tracker.finish();
  for (const [index, syntax] of tracker.syntaxAtRuns.entries()) Object.assign(runs[index]!, syntax);
  return {
    status: 'analyzed',
    finalSyntax: tracker.finalSyntax,
    changes: tracker.changes,
    constructs: tracker.finalConstructs(),
    parsed: tracker.parsed,
  };
}

/**
 * 再生 1 件の、構造の変化と実行の時系列。
 *
 * 解析の失敗は例外にせず `structure.status` で返す。記録の検証の結論 (`replay.verification`) は読むだけで変えない
 */
export function analyzeStructureHistory(
  replay: ProofReplay,
  parser: StructureParser,
  options: StructureHistoryOptions = {}
): StructureHistory {
  const runs = runsOf(replay);
  let structure: StructureResult;
  try {
    structure = analyzeStructure(replay, parser, runs, recordedLanguageOf(replay) ?? options.language ?? null);
  } catch (error) {
    structure = { status: 'analysis-failed', message: error instanceof Error ? error.message : String(error) };
  }
  return {
    verification: replay.verification.status === 'checked' ? replay.verification.result.decision : 'not-verified',
    runs: runs.length > 0 ? { status: 'recorded', runs } : { status: 'not-recorded' },
    structure,
  };
}
