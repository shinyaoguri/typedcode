/**
 * 作問画面のエクスプローラー (#796)。教材フォルダの索引を「問題」「試験」の節に並べる。
 *
 * - 問題: 問題定義を `title` (無ければ `id`) で出し、その下に本文・初期コード・ヒント・解答例・ケースを並べる。
 *   参照先の無いものは欠損の印 (`data-missing="true"`)。読めない定義は誤りの印 (`data-role="invalid"`) つきで出し、
 *   テキストとして開ける
 * - 試験: `*.exam.yaml` (開くとフォーム。#797)。節の見出しの「新しい試験」(`data-action="new-exam"`) で作る
 * - 状態契約: 項目は `data-explorer-path` (根からの相対パス) と `data-role` (`problem` / `statement` / `starter` /
 *   `hint` / `solution` / `cases` / `exam` / `invalid`)。問題ごとの操作は `data-action` (`add-part` / `assign-part` /
 *   `copy-problem` (#800) / `verify` (#799)。読めない定義には出さない) と
 *   `data-problem-path`。上の操作は `data-action` (`new-problem` / `refresh` / `open-other`)
 * - 問題の行の右に、解答例の確認の状態を短い語で出す (#1444。「ケースなし」「1件 不一致」「古い」など)。行の名前 (読み上げ) にも
 *   入る。状態契約は問題の行の `data-check-state` (`verification/workspaceChecks.ts` の `CheckState`) と、足りないもの・
 *   読めないものの種類を空白で並べた `data-gaps`。問題ごとの操作は、行にポインタかフォーカスがあるときだけ見せる
 * - 行の操作 (#1508): 右クリック・メニューのキー・Shift+F10 でメニュー、F2 で名前の変更 (問題はタイトル、それ以外はファイル名)、
 *   Delete (Mac は Cmd+Backspace も) で削除、Ctrl/Cmd+Z で最後の削除の取り消し。何をするかは `FileCommands.ts` が決める。参照先の
 *   無い行は開けないので、押すとメニューを出す。問題の要素の行は `data-owner` (問題定義のパス) と `data-reference` を持つ
 * - 名前を変えている間は描き直しを待たせる (入力欄を失わない)。描き直しても、フォーカスは同じ項目か、消えていれば同じ位置へ戻す
 *
 * 項目はどれも button なので Tab と Enter / Space で操作できる。
 */

import { escapeHtml } from '@typedcode/shared';
import { t } from '../i18n/index.js';
import type { ProblemCheck } from '../verification/workspaceChecks.js';
import type {
  IndexedProblem,
  PartReference,
  ProblemPart,
  ProblemPartRole,
  WorkspaceIndex,
} from '../workspace/authorWorkspace.js';
import { workspaceBasename } from '../workspace/paths.js';
import { explorerLabel, gapKinds } from './checkLabels.js';
import { type InlineEditOptions, startInlineEdit } from './inlineEdit.js';
import { roleLabel } from './messages.js';

/** 操作する行 */
export interface ExplorerTarget {
  /** 根からの相対パス (参照を解決できない要素は、参照の綴り) */
  readonly path: string;
  readonly role: ProblemPartRole | 'problem' | 'exam' | 'invalid';
  /** 問題の要素の行だけ */
  readonly part?: PartReference;
  /** 参照先のファイルが無い */
  readonly missing: boolean;
}

export interface ExplorerHandlers {
  onOpenFile(path: string): void;
  onNewProblem(): void;
  onNewExam(): void;
  onRefresh(): void;
  onOpenOther(): void;
  onAddPart(problemPath: string): void;
  onAssignPart(problemPath: string): void;
  /** 解答例をテストケースで検証する (#799) */
  onVerify(problemPath: string): void;
  /** 問題を参照ファイルごと別の教材フォルダへコピーする (#800) */
  onCopyProblem(problemPath: string): void;
  /** 行のメニューを (x, y) に出す (#1508)。行の無い所なら null */
  onMenu(target: ExplorerTarget | null, x: number, y: number): void;
  onRename(target: ExplorerTarget): void;
  onDelete(target: ExplorerTarget): void;
  onUndoDelete(): void;
}

const ROLE_ICONS: Record<string, string> = {
  problem: 'codicon codicon-notebook',
  statement: 'codicon codicon-file-text',
  starter: 'codicon codicon-file-code',
  hint: 'codicon codicon-lightbulb',
  solution: 'codicon codicon-check',
  cases: 'codicon codicon-checklist',
  material: 'codicon codicon-attach',
  exam: 'codicon codicon-mortar-board',
  invalid: 'codicon codicon-warning',
};

function iconButton(action: string, label: string, icon: string, extra = ''): string {
  const text = escapeHtml(label);
  return `<button type="button" class="author-icon-btn" data-action="${action}" title="${text}" aria-label="${text}"${extra}><i class="${icon}" aria-hidden="true"></i></button>`;
}

function itemOf(target: EventTarget | null): HTMLElement | null {
  return target instanceof Element ? target.closest<HTMLElement>('.author-explorer-item') : null;
}

/** 行の操作ボタンから、その行の項目 */
function rowItem(button: HTMLElement): HTMLElement | null {
  return button.closest('.author-explorer-row')?.querySelector<HTMLElement>('.author-explorer-item') ?? null;
}

function targetOf(item: HTMLElement): ExplorerTarget {
  const { explorerPath = '', role, owner, reference, missing } = item.dataset;
  return {
    path: explorerPath,
    role: role as ExplorerTarget['role'],
    missing: missing === 'true',
    ...(owner !== undefined && reference !== undefined
      ? { part: { problem: owner, role: role as ProblemPartRole, reference } }
      : {}),
  };
}

function sameTarget(a: ExplorerTarget, b: ExplorerTarget): boolean {
  return (
    a.path === b.path &&
    a.role === b.role &&
    a.part?.problem === b.part?.problem &&
    a.part?.reference === b.part?.reference
  );
}

export class ExplorerView {
  readonly element: HTMLElement;
  private readonly title: HTMLElement;
  private readonly body: HTMLElement;
  private checks: readonly ProblemCheck[] = [];
  /** 名前を変えている間に来た、最後の描き直し */
  private editing = false;
  private pendingRender: (() => void) | null = null;

  constructor(private readonly handlers: ExplorerHandlers) {
    const el = document.createElement('aside');
    el.className = 'author-explorer';
    el.id = 'author-explorer';
    el.setAttribute('aria-label', t('author.explorer.heading'));
    el.innerHTML = `
      <div class="author-explorer-head">
        <span class="author-explorer-title" id="author-explorer-folder"></span>
        <span class="author-explorer-tools">
          ${iconButton('new-problem', t('author.explorer.newProblem'), 'codicon codicon-new-file')}
          ${iconButton('refresh', t('author.explorer.refresh'), 'codicon codicon-refresh')}
          ${iconButton('open-other', t('author.explorer.openOther'), 'codicon codicon-folder-opened')}
        </span>
      </div>
      <div class="author-explorer-body"></div>`;
    this.element = el;
    this.title = el.querySelector<HTMLElement>('#author-explorer-folder')!;
    this.body = el.querySelector<HTMLElement>('.author-explorer-body')!;
    el.querySelector('[data-action="new-problem"]')!.addEventListener('click', () => handlers.onNewProblem());
    el.querySelector('[data-action="refresh"]')!.addEventListener('click', () => handlers.onRefresh());
    el.querySelector('[data-action="open-other"]')!.addEventListener('click', () => handlers.onOpenOther());
    // 項目と問題ごとの操作は描き直しのたびに作り直すので、委譲で受ける
    this.body.addEventListener('click', (e) => this.onBodyClick(e));
    this.body.addEventListener('keydown', (e) => this.onBodyKeydown(e));
    this.body.addEventListener('contextmenu', (e) => {
      if ((e.target as HTMLElement).closest('input')) return;
      e.preventDefault();
      const item = itemOf(e.target);
      this.openMenu(item, e.clientX, e.clientY);
    });
  }

  private onBodyKeydown(e: KeyboardEvent): void {
    if (e.isComposing) return;
    const mod = e.ctrlKey || e.metaKey;
    if (mod && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'z') {
      e.preventDefault();
      this.handlers.onUndoDelete();
      return;
    }
    const item = itemOf(e.target);
    if (!item) return;
    const plain = !mod && !e.altKey && !e.shiftKey;
    if (e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)) {
      e.preventDefault();
      const { left, bottom } = item.getBoundingClientRect();
      this.openMenu(item, left + 24, bottom);
    } else if (e.key === 'F2' && plain) {
      e.preventDefault();
      this.handlers.onRename(targetOf(item));
    } else if ((e.key === 'Delete' && plain) || (e.key === 'Backspace' && e.metaKey)) {
      e.preventDefault();
      this.handlers.onDelete(targetOf(item));
    }
  }

  private openMenu(item: HTMLElement | null, x: number, y: number): void {
    item?.focus();
    this.handlers.onMenu(item && targetOf(item), x, y);
  }

  /** 行の名前をその場で変える。終わったら行へフォーカスを戻し、決めたかを返す。行が無ければ何もしない */
  editName(target: ExplorerTarget, options: Omit<InlineEditOptions, 'onEnd'>): Promise<boolean> {
    const item = this.find(target);
    if (!item || this.editing) return Promise.resolve(false);
    this.editing = true;
    return new Promise((resolve) => {
      startInlineEdit(item, {
        ...options,
        onEnd: (committed) => {
          this.editing = false;
          const render = this.pendingRender;
          this.pendingRender = null;
          render?.();
          if (document.activeElement === document.body) this.find(target)?.focus();
          resolve(committed);
        },
      });
    });
  }

  /** このパスの行へフォーカスを移す (一覧の外にフォーカスがあるときは動かさない) */
  focusPath(path: string): void {
    const active = document.activeElement;
    if (active !== null && active !== document.body && !this.body.contains(active)) return;
    this.items()
      .find((item) => item.dataset.explorerPath === path)
      ?.focus();
  }

  private items(): HTMLElement[] {
    return [...this.body.querySelectorAll<HTMLElement>('.author-explorer-item')];
  }

  private find(target: ExplorerTarget): HTMLElement | undefined {
    return this.items().find((item) => sameTarget(targetOf(item), target));
  }

  private onBodyClick(e: Event): void {
    const target = (e.target as HTMLElement).closest<HTMLElement>('button');
    if (!target || !this.body.contains(target)) return;
    const problemPath = target.dataset.problemPath;
    if (target.dataset.action === 'new-exam') {
      this.handlers.onNewExam();
      return;
    }
    if (target.dataset.action === 'add-part' && problemPath) {
      this.handlers.onAddPart(problemPath);
      return;
    }
    if (target.dataset.action === 'assign-part' && problemPath) {
      this.handlers.onAssignPart(problemPath);
      return;
    }
    if (target.dataset.action === 'copy-problem' && problemPath) {
      this.handlers.onCopyProblem(problemPath);
      return;
    }
    if (target.dataset.action === 'verify' && problemPath) {
      this.handlers.onVerify(problemPath);
      return;
    }
    const path = target.dataset.explorerPath;
    if (!path) return;
    if (target.dataset.missing === 'true') {
      const { left, bottom } = target.getBoundingClientRect();
      this.openMenu(target, left + 24, bottom);
      return;
    }
    this.handlers.onOpenFile(path);
  }

  render(index: WorkspaceIndex, folderName: string, activePath: string | null): void {
    if (this.editing) {
      this.pendingRender = () => this.render(index, folderName, activePath);
      return;
    }
    const focused = this.focusedRow();
    this.title.textContent = folderName;
    this.title.title = folderName;
    const problems = index.problems.map((problem) => this.problemItem(problem, activePath)).join('');
    const exams = index.exams
      .map((path) => `<li>${this.item(path, 'exam', workspaceBasename(path), path, activePath)}</li>`)
      .join('');
    this.body.innerHTML = `
      <section class="author-explorer-section" aria-labelledby="author-explorer-problems">
        <h2 class="author-explorer-section-head" id="author-explorer-problems">${escapeHtml(t('author.explorer.problems'))}</h2>
        ${problems ? `<ul class="author-explorer-list">${problems}</ul>` : `<p class="author-explorer-empty">${escapeHtml(t('author.explorer.noProblems'))}</p>`}
      </section>
      <section class="author-explorer-section" aria-labelledby="author-explorer-exams">
        <div class="author-explorer-section-row">
          <h2 class="author-explorer-section-head" id="author-explorer-exams">${escapeHtml(t('author.explorer.exams'))}</h2>
          <span class="author-explorer-actions">${iconButton('new-exam', t('author.explorer.newExam'), 'codicon codicon-new-file')}</span>
        </div>
        ${exams ? `<ul class="author-explorer-list">${exams}</ul>` : `<p class="author-explorer-empty">${escapeHtml(t('author.explorer.noExams'))}</p>`}
      </section>`;
    this.renderChecks();
    if (focused) this.restoreFocus(focused);
  }

  private focusedRow(): { target: ExplorerTarget; at: number; action: string | undefined } | null {
    const active = document.activeElement;
    if (!(active instanceof HTMLElement) || !this.body.contains(active)) return null;
    const item = active.closest<HTMLElement>('.author-explorer-item') ?? rowItem(active);
    return item && { target: targetOf(item), at: this.items().indexOf(item), action: active.dataset.action };
  }

  private restoreFocus({ target, at, action }: NonNullable<ReturnType<ExplorerView['focusedRow']>>): void {
    const items = this.items();
    const same = this.find(target);
    const button = action && same?.parentElement?.querySelector<HTMLElement>(`[data-action="${action}"]`);
    (button || same || items[Math.min(at, items.length - 1)])?.focus();
  }

  /** 問題ごとの確認の状態を出す (#1444)。項目は作り直さない (フォーカスとスクロールの位置を保つ) */
  setChecks(checks: readonly ProblemCheck[]): void {
    this.checks = checks;
    this.renderChecks();
  }

  private renderChecks(): void {
    const byPath = new Map(this.checks.map((check) => [check.path, check]));
    for (const item of this.body.querySelectorAll<HTMLElement>('[data-role="problem"], [data-role="invalid"]')) {
      const check = byPath.get(item.dataset.explorerPath ?? '');
      if (!check) {
        delete item.dataset.checkState;
        delete item.dataset.gaps;
        continue;
      }
      item.dataset.checkState = check.state;
      item.dataset.gaps = gapKinds(check).join(' ');
      const status = item.querySelector<HTMLElement>('.author-explorer-status');
      // 読めない定義は、行の名前がもう理由を言っている
      if (status) status.textContent = explorerLabel(check);
    }
  }

  private problemItem(problem: IndexedProblem, activePath: string | null): string {
    if (problem.status !== 'ok') {
      const label = `${workspaceBasename(problem.path)} — ${t('author.explorer.invalid')}`;
      return `<li class="author-explorer-problem">${this.item(problem.path, 'invalid', label, problem.path, activePath)}</li>`;
    }
    const { definition } = problem;
    const name = definition.title ?? definition.id;
    const actions = [
      iconButton(
        'add-part',
        `${t('author.explorer.addPart')}: ${name}`,
        'codicon codicon-add',
        ` data-problem-path="${escapeHtml(problem.path)}"`
      ),
      iconButton(
        'assign-part',
        `${t('author.explorer.assignPart')}: ${name}`,
        'codicon codicon-link',
        ` data-problem-path="${escapeHtml(problem.path)}"`
      ),
      iconButton(
        'copy-problem',
        `${t('author.explorer.copyProblem')}: ${name}`,
        'codicon codicon-copy',
        ` data-problem-path="${escapeHtml(problem.path)}"`
      ),
      iconButton(
        'verify',
        `${t('author.verify.explorerAction')}: ${name}`,
        'codicon codicon-beaker',
        ` data-problem-path="${escapeHtml(problem.path)}"`
      ),
    ].join('');
    const parts = problem.parts.map((part) => `<li>${this.partItem(problem.path, part, activePath)}</li>`).join('');
    return `
      <li class="author-explorer-problem">
        <div class="author-explorer-row">
          ${this.item(problem.path, 'problem', name, `${t('author.explorer.definition')}: ${problem.path}`, activePath)}
          <span class="author-explorer-actions">${actions}</span>
        </div>
        <ul class="author-explorer-parts">${parts}</ul>
      </li>`;
  }

  private partItem(owner: string, part: ProblemPart, activePath: string | null): string {
    const path = part.path ?? part.reference;
    const label = `${roleLabel(part.role)}: ${workspaceBasename(path)}`;
    const title = part.exists ? path : `${path} — ${t('author.explorer.missing')}`;
    const extra = `data-owner="${escapeHtml(owner)}" data-reference="${escapeHtml(part.reference)}"`;
    return this.item(path, part.role, label, title, activePath, !part.exists, extra);
  }

  private item(
    path: string,
    role: string,
    label: string,
    title: string,
    activePath: string | null,
    missing = false,
    extra = ''
  ): string {
    const active = path === activePath;
    const attrs = [
      `type="button"`,
      `class="author-explorer-item${active ? ' active' : ''}${missing ? ' missing' : ''}"`,
      `data-explorer-path="${escapeHtml(path)}"`,
      `data-role="${role}"`,
      `title="${escapeHtml(title)}"`,
      missing ? 'data-missing="true" aria-haspopup="menu"' : '',
      extra,
      active ? 'aria-current="true"' : '',
    ].join(' ');
    const icon = ROLE_ICONS[role] ?? 'codicon codicon-file';
    const mark = missing
      ? ` <i class="codicon codicon-warning author-explorer-missing" aria-hidden="true"></i><span class="visually-hidden">${escapeHtml(t('author.explorer.missing'))}</span>`
      : role === 'problem'
        ? ' <span class="author-explorer-status"></span>'
        : '';
    return `<button ${attrs}><i class="${icon}" aria-hidden="true"></i><span class="author-explorer-label">${escapeHtml(label)}</span>${mark}</button>`;
  }
}
