/**
 * 提出物の一覧 (`#submission-list`。#1443)。提出物 1 件を 1 行にした表と、絞り込み・並べ替え・キーボードの操作。
 *
 * 値は作らず、渡された `SubmissionRow` を出すだけ。行の要素は提出物の数だけ作り、値が変わったらその行の中だけを書き換える
 * (検証が 1 件終わるたびに表を作り直さない)。提出物・ファイルの名前は未信頼なので `textContent` で入れる。
 *
 * 表の意味は保ったまま、行の間を矢印キーで移る (VS Code の一覧と同じ)。Tab で止まるのは、いまの行の名前だけ。
 * 状態契約 (`data-*`) は `docs/state-contract.md`。
 */

import { formatTypingDuration } from '@typedcode/shared';
import { LANE_BINS, TEXT_LANE_HEIGHT, textLanePaths } from '../charts/processLanes.js';
import { t } from '../i18n/index.js';
import {
  countSubmissions,
  matchesName,
  sortSubmissions,
  type MarkTone,
  type RecordKind,
  type SortColumn,
  type SubmissionRow,
  type SubmissionSort,
} from '../services/submissionRows.js';
import { elapsedText } from './elapsedText.js';

/** 行に並べるファイルの数。残りは件数だけ (サイドバーから開ける) */
const SHOWN_FILES = 2;

/** 書き出した proof のファイル名の終わり。どの行も同じなので、並べるときは省く (説明には全部出す) */
const PROOF_SUFFIX = /_proof\.json$/;

const TONE_ICON: Record<MarkTone, string> = {
  fail: 'codicon codicon-error',
  warn: 'codicon codicon-warning',
  unknown: 'codicon codicon-question',
  checking: 'codicon codicon-loading',
  plain: 'codicon codicon-info',
  ok: 'codicon codicon-pass',
};
/** 途切れているものは、ほかの合わない所と形でも見分ける */
const RECORD_ICON: Partial<Record<RecordKind, string>> = {
  'broken-chain': 'codicon codicon-debug-disconnect',
  intact: 'codicon codicon-pass',
  cancelled: 'codicon codicon-circle-slash',
  pending: 'codicon codicon-circle-large-outline',
};

interface RowView {
  row: SubmissionRow;
  el: HTMLTableRowElement;
  name: HTMLButtonElement;
  cells: Record<'files' | 'process' | 'time' | 'length' | 'record' | 'anchor', HTMLTableCellElement>;
}

export class SubmissionListView {
  private readonly container = document.getElementById('submission-list')!;
  private readonly scroller = document.getElementById('submission-scroll')!;
  private readonly body = document.getElementById('submission-rows')!;
  private readonly filter = document.getElementById('submission-filter') as HTMLInputElement;
  private readonly attention = document.getElementById('submission-attention')!;
  private readonly summary = document.getElementById('submission-summary')!;
  private readonly shown = document.getElementById('submission-shown')!;
  private readonly span = document.getElementById('submission-span')!;
  private readonly headers = [...this.container.querySelectorAll<HTMLElement>('th[data-sort]')];

  private readonly rows = new Map<string, RowView>();
  private sort: SubmissionSort = { column: 'name', descending: false };
  /** 帯の横幅の時刻。いちばん長い記録に合わせる */
  private spanMs = 0;
  private currentKey: string | null = null;

  /** `onOpen` は開くファイルの ID を受け取る */
  constructor(private readonly onOpen: (fileId: string) => void) {
    this.filter.addEventListener('input', () => this.applyFilter());
    this.filter.addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowDown' || e.isComposing) return;
      e.preventDefault();
      this.moveTo(this.visibleRows()[0]);
    });
    this.attention.addEventListener('click', () => {
      this.attention.setAttribute('aria-pressed', String(!this.attentionOnly()));
      this.applyFilter();
    });
    for (const header of this.headers) {
      header.querySelector('button')!.addEventListener('click', () => this.sortBy(header.dataset.sort as SortColumn));
    }
    this.body.addEventListener('click', (e) => this.onRowClick(e));
    this.body.addEventListener('keydown', (e) => this.onRowKey(e));
    this.body.addEventListener('focusin', (e) => {
      const view = this.viewOf(e.target);
      if (view) this.setCurrent(view);
    });
    this.showSort();
  }

  show(): void {
    this.container.hidden = false;
  }

  hide(): void {
    this.container.hidden = true;
  }

  /** いまの行 (最後に開いた行。まだ無ければ先頭) へフォーカスを移す。絞り込みで行が無ければ、入力欄へ */
  focus(): void {
    const visible = this.visibleRows();
    const view = visible.find(({ row }) => row.key === this.currentKey) ?? visible[0];
    if (view) this.moveTo(view);
    else this.filter.focus();
  }

  /** 表にある提出物を `rows` にそろえる。前からある行の要素は作り直さない */
  setRows(rows: readonly SubmissionRow[]): void {
    const keys = new Set(rows.map(({ key }) => key));
    for (const [key, view] of this.rows) {
      if (keys.has(key)) continue;
      view.el.remove();
      this.rows.delete(key);
    }
    for (const row of rows) {
      const known = this.rows.get(row.key);
      if (known) this.paint(known, row);
      else this.rows.set(row.key, this.createRow(row));
    }
    this.place();
    this.settle();
  }

  /** 1 行の値が変わったとき。その行だけを書き換える */
  updateRow(row: SubmissionRow): void {
    const view = this.rows.get(row.key);
    if (!view) return;
    this.paint(view, row);
    // 名前の順なら、値が変わっても行は動かない
    if (this.sort.column !== 'name') this.place();
    this.settle();
  }

  // ---- 行 ----

  private createRow(row: SubmissionRow): RowView {
    const el = document.createElement('tr');
    el.className = 'submission-row';
    const header = document.createElement('th');
    header.scope = 'row';
    const name = document.createElement('button');
    name.type = 'button';
    name.className = 'submission-name';
    name.tabIndex = -1;
    header.append(name);
    const cell = (column: string): HTMLTableCellElement => {
      const td = document.createElement('td');
      td.dataset.column = column;
      return td;
    };
    const cells = {
      files: cell('files'),
      process: cell('process'),
      time: cell('time'),
      length: cell('length'),
      record: cell('record'),
      anchor: cell('anchor'),
    };
    el.append(header, ...Object.values(cells));
    const view = { row, el, name, cells };
    this.paint(view, row);
    return view;
  }

  /** 行の中身を書く。行と名前のボタンの要素は残すので、フォーカスと選んだ行は変わらない */
  private paint(view: RowView, row: SubmissionRow): void {
    const { el, name, cells } = view;
    const inFiles = cells.files.contains(document.activeElement);
    view.row = row;
    Object.assign(el.dataset, { submission: row.name, status: row.status, files: String(row.files.length) });
    setData(el, 'attention', row.attention ? 'true' : undefined);
    setData(el, 'record', row.record.kind);
    setData(el, 'integrity', row.record.integrity);
    setData(el, 'brokenAt', row.record.brokenAt?.toString());
    setData(el, 'temporal', row.time.temporal);

    name.textContent = row.name;
    name.title = row.name;
    this.paintFiles(cells.files, row);
    this.paintProcess(cells.process, row);

    const length = row.chars === null ? '-' : t('submissions.length', { count: row.chars.toLocaleString() });
    for (const [cell, text] of [
      [cells.time, formatTypingDuration(row.typingMs)],
      [cells.length, length],
    ] as const) {
      cell.textContent = text;
      markUnchecked(cell, row);
    }

    const { record, time } = row;
    const recordText = t(`submissions.record.${record.kind}`, { index: record.brokenAt ?? 0 });
    paintMark(
      cells.record,
      record.tone,
      RECORD_ICON[record.kind] ?? TONE_ICON[record.tone],
      withCount(recordText, record.count, row),
      row.notes
    );
    // 検証が終わるまで、時刻の欄には印を出さない
    const timeIcon = time.kind === 'pending' ? null : TONE_ICON[time.tone];
    const timeText = withCount(t(`submissions.anchor.${time.kind}`), time.count, row);
    paintMark(cells.anchor, time.tone, timeIcon, timeText, row.notes);
    if (inFiles) name.focus();
  }

  private paintFiles(cell: HTMLElement, { files }: SubmissionRow): void {
    const names = files.map(({ filename }) => filename);
    cell.title = names.join('\n');
    const line = document.createElement('div');
    line.className = 'submission-files';
    for (const { id, filename } of files.slice(0, SHOWN_FILES)) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'submission-file';
      button.tabIndex = -1;
      button.dataset.fileId = id;
      button.dataset.filename = filename;
      button.textContent = filename.replace(PROOF_SUFFIX, '');
      button.title = filename;
      line.append(button);
    }
    if (files.length > SHOWN_FILES) {
      const more = document.createElement('span');
      more.className = 'submission-more';
      more.textContent = t('submissions.moreFiles', { count: files.length - SHOWN_FILES });
      line.append(more);
    }
    cell.replaceChildren(line);
  }

  private paintProcess(cell: HTMLElement, row: SubmissionRow): void {
    if (!row.lane) {
      cell.replaceChildren();
      markUnchecked(cell, row);
      return;
    }
    const { durationMs, inserted, deleted } = row.lane;
    const label = t('submissions.lane', {
      end: elapsedText(durationMs),
      inserted: sum(inserted).toLocaleString(),
      deleted: sum(deleted).toLocaleString(),
    });
    const paths = textLanePaths(row.lane);
    cell.innerHTML = `
      <svg class="submission-lane" viewBox="0 0 ${LANE_BINS} ${TEXT_LANE_HEIGHT}" preserveAspectRatio="none" role="img">
        <path class="lanes-inserted" d="${paths.inserted}" />
        <path class="lanes-deleted" d="${paths.deleted}" />
      </svg>`;
    cell.firstElementChild!.setAttribute('aria-label', label);
    markUnchecked(cell, row, label);
    this.fitLane(cell, durationMs);
  }

  private fitLane(cell: HTMLElement, durationMs: number): void {
    const lane = cell.querySelector<SVGElement>('.submission-lane');
    if (lane) lane.style.width = `${this.spanMs > 0 ? Math.min(1, durationMs / this.spanMs) * 100 : 100}%`;
  }

  // ---- 表の全体 ----

  /** 行の値がそろった後に、共通の横幅・絞り込み・件数を合わせる */
  private settle(): void {
    const spanMs = Math.max(0, ...[...this.rows.values()].map(({ row }) => row.lane?.durationMs ?? 0));
    if (spanMs !== this.spanMs) {
      this.spanMs = spanMs;
      this.span.textContent = spanMs > 0 ? t('submissions.processSpan', { end: elapsedText(spanMs) }) : '';
      for (const { row, cells } of this.rows.values()) {
        if (row.lane) this.fitLane(cells.process, row.lane.durationMs);
      }
    }
    this.applyFilter();

    const { total, checking, intact } = countSubmissions([...this.rows.values()].map(({ row }) => row));
    this.summary.textContent =
      checking > 0
        ? t('submissions.checking', { total, count: checking })
        : t('submissions.intact', { total, count: intact });
    Object.assign(this.summary.dataset, {
      total: String(total),
      checking: String(checking),
      intact: String(intact),
    });
  }

  private attentionOnly(): boolean {
    return this.attention.getAttribute('aria-pressed') === 'true';
  }

  private applyFilter(): void {
    const query = this.filter.value;
    const attentionOnly = this.attentionOnly();
    let count = 0;
    for (const { row, el } of this.rows.values()) {
      el.hidden = !matchesName(row.name, query) || (attentionOnly && !row.attention);
      if (!el.hidden) count++;
    }
    const filtering = attentionOnly || query.trim() !== '';
    const text = !filtering ? '' : count > 0 ? t('submissions.shown', { count }) : t('submissions.noMatch');
    // 同じ文を入れ直して、読み上げを繰り返さない
    if (this.shown.textContent !== text) this.shown.textContent = text;
    this.keepTabStop();
  }

  private sortBy(column: SortColumn): void {
    this.sort = { column, descending: this.sort.column === column && !this.sort.descending };
    this.showSort();
    this.place();
  }

  private showSort(): void {
    for (const header of this.headers) {
      const sorted = header.dataset.sort === this.sort.column;
      if (sorted) header.setAttribute('aria-sort', this.sort.descending ? 'descending' : 'ascending');
      else header.removeAttribute('aria-sort');
    }
  }

  /** 行を並べ替えの順に置く。動く行だけを動かし、フォーカスを保つ */
  private place(): void {
    const focused = document.activeElement;
    const ordered = sortSubmissions(
      [...this.rows.values()].map(({ row }) => row),
      this.sort
    );
    let before = this.body.firstElementChild;
    for (const { key } of ordered) {
      const { el } = this.rows.get(key)!;
      if (el === before) before = before.nextElementSibling;
      else this.body.insertBefore(el, before);
    }
    if (focused instanceof HTMLElement && this.body.contains(focused)) focused.focus({ preventScroll: true });
  }

  // ---- 操作 ----

  private viewOf(target: EventTarget | null): RowView | undefined {
    const el = target instanceof Element ? target.closest('.submission-row') : null;
    return [...this.rows.values()].find((view) => view.el === el);
  }

  private onRowClick(e: MouseEvent): void {
    const view = this.viewOf(e.target);
    if (!view) return;
    this.setCurrent(view);
    const file = (e.target as Element).closest<HTMLElement>('.submission-file');
    this.onOpen(file?.dataset.fileId ?? view.row.files[0]!.id);
  }

  private onRowKey(e: KeyboardEvent): void {
    const view = this.viewOf(e.target);
    if (!view || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
    const visible = this.visibleRows();
    const at = visible.indexOf(view);
    const row = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: visible.length - 1 }[e.key];
    if (row !== undefined) {
      e.preventDefault();
      this.moveTo(visible[row]);
      return;
    }
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
    e.preventDefault();
    const buttons = [...view.el.querySelectorAll('button')];
    buttons[buttons.indexOf(e.target as HTMLButtonElement) + (e.key === 'ArrowRight' ? 1 : -1)]?.focus();
  }

  private moveTo(view: RowView | undefined): void {
    if (!view) return;
    this.setCurrent(view);
    view.name.focus({ preventScroll: true });
    this.reveal(view.el);
  }

  /** 行を見える所へ寄せる。貼り付いた見出しの下に隠れないようにする */
  private reveal(el: HTMLElement): void {
    const head = this.headers[0]!.offsetHeight;
    const { scrollTop, clientHeight } = this.scroller;
    if (el.offsetTop - head < scrollTop) this.scroller.scrollTop = el.offsetTop - head;
    else if (el.offsetTop + el.offsetHeight > scrollTop + clientHeight) {
      this.scroller.scrollTop = el.offsetTop + el.offsetHeight - clientHeight;
    }
  }

  private visibleRows(): RowView[] {
    const views = new Map([...this.rows.values()].map((view) => [view.el as Element, view]));
    return [...this.body.children].flatMap((el) => views.get(el) ?? []).filter(({ el }) => !el.hidden);
  }

  private setCurrent(view: RowView): void {
    this.currentKey = view.row.key;
    this.keepTabStop();
  }

  /** Tab で止まる行を 1 つにする。いまの行が絞り込みで隠れていれば、見えている先頭の行 */
  private keepTabStop(): void {
    const current = this.currentKey === null ? undefined : this.rows.get(this.currentKey);
    const stop = current && !current.el.hidden ? current : this.visibleRows()[0];
    for (const view of this.rows.values()) {
      view.name.tabIndex = view === stop ? 0 : -1;
      setData(view.el, 'current', view === current ? 'true' : undefined);
    }
  }
}

/** `text` と、そうなっている proof の数 (全部がそうなら付けない) */
function withCount(text: string, count: number, { files }: SubmissionRow): string {
  return count === files.length ? text : t('submissions.ofFiles', { text, count, total: files.length });
}

function paintMark(cell: HTMLElement, tone: MarkTone, icon: string | null, text: string, notes: string[]): void {
  cell.dataset.tone = tone;
  cell.title = [text, ...notes].join('\n');
  const mark = document.createElement('div');
  mark.className = 'submission-mark';
  if (icon) {
    const sign = document.createElement('i');
    sign.className = icon;
    sign.setAttribute('aria-hidden', 'true');
    mark.append(sign);
  }
  const label = document.createElement('span');
  label.textContent = text;
  mark.append(label);
  cell.replaceChildren(mark);
}

/** 検査していない記録から取った値に、確かめた値と違う見た目と説明を付ける。`title` は値そのものの説明 */
function markUnchecked(cell: HTMLElement, { checked, chars }: SubmissionRow, title = ''): void {
  const unchecked = !checked && chars !== null;
  setData(cell, 'unchecked', unchecked ? 'true' : undefined);
  cell.title = [title, unchecked ? t('submissions.notCheckedValues') : ''].filter(Boolean).join('\n');
}

function setData(el: HTMLElement, key: string, value: string | undefined): void {
  if (value === undefined) delete el.dataset[key];
  else el.dataset[key] = value;
}

const sum = (values: readonly number[]): number => values.reduce((total, value) => total + value, 0);
