/**
 * 答案に入れた文字の累計と、最後に残った文字を、由来ごとに数える (#1146、ADR-0069 の決定 4)。
 *
 * typing-proof@2 の `edit` と内容の再生だけで決める。editor の申告どおりに数えるもので、判定も評価もしない。文字列の形から
 * 由来を推定せず、決められない文字は `unknown` に入れる。
 *
 * - **区分**は `edit.kind` と置換の `replacementSource` で決まる (`KIND_ORIGINS`・`REPLACEMENT_ORIGINS`)。貼り付けは、
 *   セッションの中の文字列と確かめられたもの (`SessionProvenanceLedger`) だけを内部コピーにする。一部が外部の置換 (`mixed`) は、
 *   どの文字が外部かまでは分からないので、入った文字すべてを外部に数える (上限)
 * - **移動** (ドラッグ・行の移動) は、消えた文字列がそのまま入り直したときだけ、由来を引き継いで累計を増やさない
 * - **undo / redo** は、文字を 1 つずつ対応させるのではなく、内容が同じになる過去の状態を探し、その状態の由来を丸ごと戻す。
 *   Monaco の 1 回の undo が、複数の編集をまとめて戻すため。見つかれば累計を増やさず、見つからなければ不明に数える
 *
 * 文字数は `insertedCharCount` と同じ UTF-16 のコード単位。累計には、IME の変換の途中で入れ替わった文字も入る。
 */

import type { EditKindV2, TextSourceV2 } from './specs/typingProofV2/constants.js';
import type { StoredEvent } from './types/proof.js';
import {
  applyReplayEventTolerant,
  isDivergentContentSnapshot,
  isInternalPasteAuditEvent,
  replayEditOf,
  spliceText,
} from './typingProof/replay.js';
import { SessionProvenanceLedger, hashedEditOf } from './typingProof/structuralEdit.js';

/** 文字の由来の区分 (表示の順) */
export const CHARACTER_ORIGINS = [
  'type',
  'composition',
  'completion',
  'internalCopy',
  'external',
  'template',
  'unknown',
] as const;
export type CharacterOrigin = (typeof CHARACTER_ORIGINS)[number];

/** 入れた文字の累計 (`inserted`) と、答案に残った文字 (`remaining`) */
export interface CharacterCount {
  inserted: number;
  remaining: number;
}

export interface CharacterOriginCounts {
  /** 全区分の合計。`remaining` は答案の長さと同じ */
  total: CharacterCount;
  /** 区分ごと (累計が 1 文字以上のものだけ。`CHARACTER_ORIGINS` の順) */
  origins: Array<CharacterCount & { origin: CharacterOrigin }>;
  /** 内部コピーのうち、写した元の文字が外部のものと、元が 1 つに決まらないもの。元は、写しを重ねても最初の由来を指す */
  internalCopySources: { external: CharacterCount; unknown: CharacterCount };
}

/** 過去の状態を探す材料と量の上限。超えたら、見つからない undo と同じに扱う */
export interface CharacterOriginLimits {
  /** 戻せるように持っておく操作の数 */
  operations: number;
  /** そのために持っておく文字数 (消した文字と入れた文字) */
  heldChars: number;
  /** 1 つの証明で、過去の状態と写した元を探すのに読む文字数 */
  searchedChars: number;
}

/**
 * 普通の記録は超えない。手製の証明で検証が止まらないようにする上限 (操作の数も答案の長さも、証明を書く側が決められる)。
 * `searchedChars` は、2 万文字の答案で 10 万操作ぶん戻せる量
 */
const LIMITS: CharacterOriginLimits = { operations: 50_000, heldChars: 20_000_000, searchedChars: 2_000_000_000 };
/** 探すとき、1 か所ごとに足す量。答案が短くても、探す回数そのものに上限が掛かるようにする */
const SEARCH_STEP_CHARS = 1_000;
/** 印を 1 文字ずつ比べるとき、1 文字あたりに使う量 (文字列の切り貼りと比べて、およその重さ) */
const MARK_COMPARISON_CHARS = 50;

type DirectOrigin = Exclude<CharacterOrigin, 'internalCopy'>;

/**
 * 1 文字ごとの由来の印。本文と同じ長さの文字列に並べ、本文と同じ切り貼りで動かす。内部コピーの文字は、写した元の由来の
 * 印を大文字にしたもの (`E` = 元が外部の内部コピー)
 */
const MARKS: Readonly<Record<DirectOrigin, string>> = {
  type: 't',
  composition: 'i',
  completion: 'c',
  external: 'e',
  template: 's',
  unknown: 'u',
};

/** 編集の原因だけで決まる由来。`paste`・置換・移動・undo / redo は、ほかの材料も見る */
const KIND_ORIGINS: Readonly<Partial<Record<EditKindV2, DirectOrigin>>> = {
  type: 'type',
  composition: 'composition',
  suggest: 'completion',
  snippet: 'completion',
  inlineCompletion: 'completion',
  drop: 'external',
};

const REPLACEMENT_ORIGINS: Readonly<Record<TextSourceV2, CharacterOrigin>> = {
  typed: 'type',
  pasted: 'external',
  internal: 'internalCopy',
  mixed: 'external',
  unknown: 'unknown',
};

/** 本文と、同じ長さの印の列 */
interface Marked {
  text: string;
  marks: string;
}

/** 1 か所の置き換え */
interface Change {
  offset: number;
  removed: Marked;
  inserted: Marked;
}

const markAll = (origin: DirectOrigin, text: string): string => MARKS[origin].repeat(text.length);

/**
 * 元の文字列を参照しない写し。JS エンジンの `slice` は元の文字列を抱えたままになることがあり、操作ごとに持っておくと、
 * 数文字のために本文の全文が残る
 */
const detached = (text: string): string => JSON.parse(JSON.stringify(text)) as string;

function splice(document: Marked, offset: number, removed: Marked, inserted: Marked): Marked {
  const rangeLength = removed.text.length;
  return {
    text: spliceText(document.text, { offset, rangeLength, text: inserted.text }),
    marks: spliceText(document.marks, { offset, rangeLength, text: inserted.marks }),
  };
}

/** 1 回の操作の編集を順に当てる。入った文字の印は `marksOf` が決める */
function applyOperation(
  document: Marked,
  events: readonly StoredEvent[],
  marksOf: (text: string, event: StoredEvent) => string
): { document: Marked; changes: Change[] } {
  const changes: Change[] = [];
  for (const event of events) {
    const edit = replayEditOf(document.text, event);
    if (!edit) continue;
    const { offset, rangeLength, text } = edit;
    const removed = {
      text: detached(document.text.slice(offset, offset + rangeLength)),
      marks: detached(document.marks.slice(offset, offset + rangeLength)),
    };
    const inserted = { text, marks: text === '' ? '' : marksOf(text, event) };
    document = splice(document, offset, removed, inserted);
    changes.push({ offset, removed, inserted });
  }
  return { document, changes };
}

/** 探す量の残り */
class SearchBudget {
  constructor(private left: number) {}

  /** `chars` 文字を読む 1 回分を使う。残りが足りなければ false */
  spend(chars: number): boolean {
    this.left -= chars + SEARCH_STEP_CHARS;
    return this.left >= 0;
  }
}

/**
 * 過去の状態の列と、今の位置。Monaco の undo の積み方と同じで、ふつうの操作をすると位置より後ろを捨てる。状態そのものではなく
 * 操作ごとの差分を持ち、探すときに今の本文から 1 つずつ作り直す (状態ごとに全文を持つと、長い記録でメモリが足りなくなる)
 */
class OperationHistory {
  /** 状態 k を k + 1 にした操作 */
  private readonly operations = new Map<number, Change[]>();
  private oldest = 0;
  private current = 0;
  private newest = 0;
  private heldChars = 0;

  constructor(
    private readonly limits: CharacterOriginLimits,
    private readonly budget: SearchBudget
  ) {}

  record(changes: Change[]): void {
    while (this.newest > this.current) this.drop(--this.newest);
    this.operations.set(this.current, changes);
    this.heldChars += charsOf(changes);
    this.newest = ++this.current;
    while (this.operations.size > this.limits.operations || this.heldChars > this.limits.heldChars) {
      this.drop(this.oldest++);
    }
  }

  /** 今の状態 `from` から前 (undo) か後ろ (redo) へ、本文が `text` になる最も近い状態を探し、あればそこへ移る */
  seek(from: Marked, text: string, direction: 'undo' | 'redo'): Marked | null {
    const back = direction === 'undo';
    const end = back ? this.oldest : this.newest;
    let document = from;
    for (let at = this.current; at !== end; ) {
      const changes = this.operations.get(back ? at - 1 : at)!;
      for (const { offset, removed, inserted } of back ? [...changes].reverse() : changes) {
        if (!this.budget.spend(document.text.length)) return null;
        document = back ? splice(document, offset, inserted, removed) : splice(document, offset, removed, inserted);
      }
      at += back ? -1 : 1;
      if (document.text.length === text.length && document.text === text) {
        this.current = at;
        return document;
      }
    }
    return null;
  }

  private drop(key: number): void {
    this.heldChars -= charsOf(this.operations.get(key)!);
    this.operations.delete(key);
  }
}

const charsOf = (changes: readonly Change[]): number =>
  changes.reduce((sum, { removed, inserted }) => sum + removed.text.length + inserted.text.length, 0);

/**
 * 同じ操作で消えた文字列の印を、入り直した文字列へ渡す。行の移動では、Monaco は「改行 + 行」を消して「行 + 改行」を入れる
 * (上へ動かすときは逆) ので、行と改行の順だけが違う文字列も、同じ行が入り直したとみなす
 */
class MovedText {
  /** 消えた文字列ごとの印 (消えた順) と、次に渡す位置。配列の先頭から抜くと、件数の 2 乗の時間が掛かる */
  private readonly removed = new Map<string, { marks: string[]; next: number }>();

  constructor(changes: readonly Change[]) {
    for (const { removed } of changes) {
      const found = this.removed.get(removed.text);
      if (found) found.marks.push(removed.marks);
      else this.removed.set(removed.text, { marks: [removed.marks], next: 0 });
    }
  }

  /** 入った文字列に対応する、消えた文字列の印 (1 度だけ渡す)。無ければ undefined */
  take(text: string): string | undefined {
    const same = this.takeSame(text);
    if (same !== undefined) return same;
    for (const eol of ['\r\n', '\n']) {
      const length = eol.length;
      if (text.endsWith(eol)) {
        const marks = this.takeSame(eol + text.slice(0, -length));
        if (marks !== undefined) return marks.slice(length) + marks.slice(0, length);
      }
      if (text.startsWith(eol)) {
        const marks = this.takeSame(text.slice(length) + eol);
        if (marks !== undefined) return marks.slice(-length) + marks.slice(0, -length);
      }
    }
    return undefined;
  }

  private takeSame(text: string): string | undefined {
    const found = this.removed.get(text);
    return found?.marks[found.next++];
  }
}

/** 印ごとの文字数 */
class MarkCounts {
  private readonly counts = new Map<string, number>();

  add(marks: string): void {
    for (const mark of marks) this.counts.set(mark, (this.counts.get(mark) ?? 0) + 1);
  }

  of(...marks: string[]): number {
    return marks.reduce((sum, mark) => sum + (this.counts.get(mark) ?? 0), 0);
  }
}

class OriginReplay {
  private document: Marked = { text: '', marks: '' };
  private readonly inserted = new MarkCounts();
  /** 貼り付けが内部のものかを決める台帳。操作の編集をすべて見た後で進める */
  private readonly ledger = new SessionProvenanceLedger();
  /** コピーした文字列の、コピーした時点の由来の印 */
  private readonly copies = new Map<string, string>();
  private readonly budget: SearchBudget;
  private readonly history: OperationHistory;

  constructor(limits: CharacterOriginLimits) {
    this.budget = new SearchBudget(limits.searchedChars);
    this.history = new OperationHistory(limits, this.budget);
  }

  /** 1 回の操作 (同じ番号の編集すべて、またはコピー・雛形・スナップショット 1 件) を進める */
  advance(events: readonly StoredEvent[]): void {
    const event = events[0]!;
    if (event.type === 'copyOperation') {
      if (this.ledger.checkAndApply(event)) {
        const text = event.data as string;
        this.copies.set(text, detached(this.sourcesOf(text)));
      }
      return;
    }
    // 再生と一致するスナップショットは、何も変えない
    if (event.type === 'contentSnapshot' && !isDivergentContentSnapshot(event, this.document.text)) return;
    this.edit(events);
    for (const applied of events) this.ledger.checkAndApply(applied);
  }

  private edit(events: readonly StoredEvent[]): void {
    const before = this.document;
    const kind = hashedEditOf(events[0]!)?.kind;
    if (kind === 'undo' || kind === 'redo') {
      const restored = this.history.seek(before, events.reduce(applyReplayEventTolerant, before.text), kind);
      if (restored) {
        this.document = restored;
        return;
      }
    }
    const moved =
      kind === 'drag' || kind === 'command'
        ? new MovedText(applyOperation(before, events, (text) => markAll('unknown', text)).changes)
        : null;
    const { document, changes } = applyOperation(before, events, (text, event) => {
      const carried = moved?.take(text);
      if (carried !== undefined) return carried;
      const marks = this.marksOf(text, event);
      this.inserted.add(marks);
      return marks;
    });
    this.document = document;
    this.history.record(changes);
  }

  /** 入った文字の印。操作の前の本文と台帳で決める (2 つのカーソルへの貼り付けで、1 つめを 2 つめの元にしない) */
  private marksOf(text: string, event: StoredEvent): string {
    if (event.type === 'templateInjection') return markAll('template', text);
    const edit = hashedEditOf(event);
    if (!edit) return markAll('unknown', text);
    const origin =
      edit.kind === 'paste'
        ? this.ledger.isSessionDerived(text)
          ? 'internalCopy'
          : 'external'
        : edit.replacementSource !== null
          ? REPLACEMENT_ORIGINS[edit.replacementSource]
          : (KIND_ORIGINS[edit.kind] ?? 'unknown');
    return origin === 'internalCopy' ? this.sourcesOf(text).toUpperCase() : markAll(origin, text);
  }

  /**
   * 写した元の由来の印。元の候補は、台帳が内部と認める範囲 (コピーした文字列と、今の本文の中の同じ文字列) のすべてで、
   * 候補どうしで由来が違う文字は不明にする
   */
  private sourcesOf(text: string): string {
    const { text: content, marks } = this.document;
    let sources = this.copies.get(text);
    for (let at = content.indexOf(text); at >= 0; at = content.indexOf(text, at + 1)) {
      const found = marks.slice(at, at + text.length).toLowerCase();
      const agrees = sources === undefined || sources === found;
      if (!this.budget.spend(text.length * (agrees ? 1 : MARK_COMPARISON_CHARS))) return markAll('unknown', text);
      sources = agrees ? found : agreed(sources!, found);
    }
    return sources ?? markAll('unknown', text);
  }

  /** 残った文字の合計が答案の長さと合わなければ null */
  counts(content: string): CharacterOriginCounts | null {
    const remaining = new MarkCounts();
    remaining.add(this.document.marks);
    const direct = Object.values(MARKS);
    const copied = direct.map((mark) => mark.toUpperCase());
    const count = (...marks: string[]): CharacterCount => ({
      inserted: this.inserted.of(...marks),
      remaining: remaining.of(...marks),
    });
    const total = count(...direct, ...copied);
    if (this.document.text !== content || total.remaining !== content.length) return null;
    return {
      total,
      origins: CHARACTER_ORIGINS.flatMap((origin) => {
        const found = origin === 'internalCopy' ? count(...copied) : count(MARKS[origin]);
        return found.inserted > 0 ? [{ origin, ...found }] : [];
      }),
      internalCopySources: {
        external: count(MARKS.external.toUpperCase()),
        unknown: count(MARKS.unknown.toUpperCase()),
      },
    };
  }
}

/** 2 つの印の列で同じ所だけを残し、違う所は不明にする */
const agreed = (a: string, b: string): string =>
  Array.from(a, (mark, index) => (mark === b[index] ? mark : MARKS.unknown)).join('');

/** 本文か、写した元の候補を変えるイベント */
const OPERATION_TYPES: ReadonlySet<StoredEvent['type']> = new Set([
  'contentChange',
  'templateInjection',
  'contentSnapshot',
  'copyOperation',
]);

/** 記録を 1 回の操作ごとに区切る。同じ番号 (`edit.group`) と原因で続く編集は、1 回の操作 (複数カーソル・すべて置換など) */
function* operationsOf(events: readonly StoredEvent[]): Generator<StoredEvent[]> {
  let operation: StoredEvent[] = [];
  for (const event of events) {
    if (!OPERATION_TYPES.has(event.type) || isInternalPasteAuditEvent(event)) continue;
    const edit = hashedEditOf(event);
    const previous = operation.length > 0 ? hashedEditOf(operation[0]!) : null;
    if (operation.length > 0 && !(edit && edit.group === previous?.group && edit.kind === previous.kind)) {
      yield operation;
      operation = [];
    }
    operation.push(event);
  }
  if (operation.length > 0) yield operation;
}

/**
 * イベントの列を再生して数える (純関数)。`events` は typing-proof@2 のチェーンの検査を通ったもの、`content` はその答案。
 * 残った文字の合計が答案の長さと合わなければ、数えられなかったとして null を返す
 */
export function countCharacterOrigins(
  events: readonly StoredEvent[],
  content: string,
  limits: CharacterOriginLimits = LIMITS
): CharacterOriginCounts | null {
  const replay = new OriginReplay(limits);
  for (const operation of operationsOf(events)) replay.advance(operation);
  return replay.counts(content);
}
