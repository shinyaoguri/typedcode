/**
 * 作問画面の配布のビュー (ADR-1445)。左のサイドバーに、エクスプローラーと入れ替わりに出る。DOM の描画だけで、何を選んで
 * いるか・何が書き出せないかは `ExportCenter` が持つ。
 *
 * - 上に試験定義の一覧 (`@typedcode/app-ui/file-tree`。キー操作もその部品の作法)、下に選んだものの「設定を開く」・書き出せない
 *   理由・署名鍵と監督コード (試験だけ)、いちばん下に書き出すボタン。試験定義が無ければ、作るボタンだけを出す
 * - 理由があってもボタンは押せる (最終の判定は押したときに保存済みの内容で行う)
 * - 状態契約: `#author-export` に `data-export-target` (選んでいる試験定義のパス。無ければ空文字)。一覧の行は
 *   `data-export-path`・`data-kind` (`exam` / `class` / `invalid`)・書き出せない理由があれば `data-blocked="true"`。
 *   理由は `button[data-export-reason]` に、直すファイルの `data-open-path`・試験の設定の節なら `data-open-section`・
 *   問題の理由なら `data-problem`。書き出せるが確かめるとよい `.seb` の警告 (#1605) は `button[data-export-seb-warnings]` に
 *   件数。操作は `data-action` = `open-exam` / `save-all` / `new-exam`。書き出すボタン
 *   `#author-build-btn` に `data-kind` (`exam` / `class`。読めない定義なら属性なし) と `data-package-format`、押した後の
 *   誤り `#author-build-error` に `data-reason`
 */

import { FileTree, type FileTreeNode } from '@typedcode/app-ui/file-tree';
import { CAN_EMBED_PUBLIC_KEY, type ExamPackageFormat } from '../config/packageSpec.js';
import { type ConditionProblem, omitsProctorCode } from '../distribution.js';
import { t } from '../i18n/index.js';
import { EXAM_DEFINITION_SUFFIX, type IndexedExam } from '../workspace/authorWorkspace.js';
import type { ExamKind } from '../workspace/definitions.js';
import type { ExamGap, WorkspaceIssue } from '../workspace/examBundle.js';
import type { ExportReason, FixTarget } from '../workspace/exportReasons.js';
import { findingText } from './checkLabels.js';
import { el } from './dom.js';
import { ExportSecrets } from './ExportSecrets.js';
import { renderIssueList } from './issueList.js';

/** 一覧の 1 行 */
export interface ExportEntry {
  readonly exam: IndexedExam;
  readonly reasons: readonly ExportReason[];
  /** 選んだ `.seb` の警告の数 (#1605)。書き出しは止めない */
  readonly sebWarnings: number;
}

export interface ExportViewState {
  readonly entries: readonly ExportEntry[];
  /** 選んでいる試験定義のパス */
  readonly target: string | null;
  readonly format: ExamPackageFormat;
  /** 問題定義のパスから表示名を引く */
  readonly problemName: (path: string) => string;
}

export interface ExportViewHandlers {
  onSelect(path: string): void;
  onOpenExam(path: string): void;
  onFix(target: FixTarget): void;
  onSaveAll(): void;
  onNewExam(): void;
  onBuild(): void;
}

/** 書き出しを止めた理由 (`#author-build-error` の `data-reason`) */
export type BuildErrorReason =
  'unknown-exam' | 'dirty' | 'invalid' | ExamGap | ConditionProblem | 'no-key' | 'reserved-code' | 'failed';

/** 足りないもの・使えない値の文。押す前の一覧と、押した後の誤りで同じ文を使う */
export function gapText(gap: ExamGap | ConditionProblem): string {
  switch (gap) {
    case 'empty':
      return t('author.export.errorEmpty');
    case 'no-languages':
      return t('author.export.errorNoLanguages');
    case 'no-policy':
      return t('author.export.errorNoPolicy');
    case 'invalid-variant':
      return t('author.export.errorInvalidVariant');
  }
}

function button(className: string, action: string, icon: string, label: string): HTMLButtonElement {
  const node = el('button', className);
  node.type = 'button';
  node.dataset.action = action;
  node.append(glyph(icon), ` ${label}`);
  return node;
}

/** 押すと直す場所が開く知らせ 1 件 (「指摘」のパネルと同じ見た目) */
function findingButton(severity: 'error' | 'warning', text = ''): HTMLButtonElement {
  const node = el('button', 'author-finding');
  node.type = 'button';
  node.dataset.severity = severity;
  const icon = severity === 'error' ? 'codicon codicon-error' : 'codicon codicon-warning';
  node.append(glyph(icon), el('span', 'author-finding-text', text));
  return node;
}

function glyph(className: string): HTMLElement {
  const icon = el('i', className);
  icon.setAttribute('aria-hidden', 'true');
  return icon;
}

export class ExportView {
  readonly element: HTMLElement;
  readonly secrets = new ExportSecrets();
  private readonly empty: HTMLElement;
  private readonly content: HTMLElement;
  private readonly list: HTMLElement;
  private readonly tree: FileTree;
  private readonly openExam: HTMLButtonElement;
  private readonly sebWarnings: HTMLButtonElement;
  private readonly reasons: HTMLElement;
  private readonly reasonList: HTMLElement;
  private readonly saveAll: HTMLButtonElement;
  private readonly foot: HTMLElement;
  private readonly error: HTMLElement;
  private readonly build: HTMLButtonElement;
  private kind: ExamKind | null = null;
  private busy = false;
  private target: string | null = null;
  /** 今出している理由の中身。同じなら作り直さない (打鍵のたびに、選んでいる理由のフォーカスを失わないため) */
  private shownReasons: string | null = null;

  constructor(private readonly handlers: ExportViewHandlers) {
    const root = el('aside', 'author-explorer author-export');
    root.id = 'author-export';
    root.setAttribute('aria-label', t('author.export.heading'));
    root.hidden = true;
    this.element = root;

    const head = el('div', 'pane-header');
    head.append(el('h2', 'pane-title', t('author.export.heading')));

    this.empty = el('div', 'author-export-block');
    const create = button(
      'btn btn-secondary btn-block',
      'new-exam',
      'codicon codicon-new-file',
      t('author.export.createExam')
    );
    create.id = 'author-export-create';
    create.addEventListener('click', () => handlers.onNewExam());
    this.empty.append(create);

    this.content = el('div', 'author-explorer-body');
    this.list = el('div');
    this.tree = new FileTree({ container: this.list, label: t('author.export.heading'), onSelect: handlers.onSelect });

    this.openExam = button(
      'btn btn-secondary',
      'open-exam',
      'codicon codicon-settings',
      t('author.export.openSettings')
    );
    this.openExam.addEventListener('click', () => this.target !== null && handlers.onOpenExam(this.target));
    const actions = el('div', 'author-export-block');
    actions.append(this.openExam);

    this.sebWarnings = findingButton('warning');
    this.sebWarnings.title = t('author.export.openSettings');
    this.sebWarnings.dataset.openSection = 'seb';
    this.sebWarnings.addEventListener(
      'click',
      () => this.target !== null && handlers.onFix({ path: this.target, section: 'seb' })
    );

    this.reasons = el('section', 'author-export-reasons');
    const heading = el('h3', 'author-export-subhead', t('author.export.reasons'));
    heading.id = 'author-export-reasons-heading';
    this.reasons.setAttribute('aria-labelledby', heading.id);
    this.reasonList = el('ul', 'author-findings');
    this.saveAll = button('btn btn-secondary', 'save-all', 'codicon codicon-save-all', t('author.editor.saveAll'));
    this.saveAll.addEventListener('click', () => handlers.onSaveAll());
    const save = el('div', 'author-export-block');
    save.append(this.saveAll);
    this.reasons.append(heading, this.reasonList, save);

    this.content.append(this.list, actions, this.sebWarnings, this.reasons, this.secrets.element);

    this.foot = el('div', 'author-export-foot');
    this.error = el('div', 'author-error');
    this.error.id = 'author-build-error';
    this.error.setAttribute('role', 'alert');
    this.error.hidden = true;
    this.build = el('button', 'btn btn-primary btn-block');
    this.build.type = 'button';
    this.build.id = 'author-build-btn';
    this.build.addEventListener('click', () => {
      if (!this.busy) handlers.onBuild();
    });
    this.foot.append(this.error, this.build);

    root.append(head, this.empty, this.content, this.foot);
  }

  render({ entries, target, format, problemName }: ExportViewState): void {
    this.target = target;
    this.element.dataset.exportTarget = target ?? '';
    const selected = entries.find(({ exam }) => exam.path === target);
    this.empty.hidden = selected !== undefined;
    this.content.hidden = this.foot.hidden = selected === undefined;
    this.tree.render(entries.map((entry) => entryNode(entry, entry === selected)));

    this.kind = selected?.exam.status === 'ok' ? selected.exam.definition.kind : null;
    this.secrets.element.hidden = this.kind !== 'exam';
    this.secrets.setProctorCodeRequired(
      selected?.exam.status !== 'ok' || !omitsProctorCode(selected.exam.definition, format)
    );
    this.secrets.setCanEmbedPublicKey(CAN_EMBED_PUBLIC_KEY[format]);
    this.build.dataset.packageFormat = format;
    if (this.kind) this.build.dataset.kind = this.kind;
    else delete this.build.dataset.kind;
    this.renderBuildButton();
    this.renderSebWarnings(selected?.sebWarnings ?? 0);
    this.renderReasons(selected?.reasons ?? [], problemName);
  }

  private renderSebWarnings(count: number): void {
    this.sebWarnings.hidden = count === 0;
    this.sebWarnings.dataset.exportSebWarnings = String(count);
    this.sebWarnings.querySelector('span')!.textContent = t('author.export.sebWarnings', { n: count });
  }

  /** 書き出している間。押せない間も、終わった後に続けられるようにフォーカスは外さない */
  setBusy(busy: boolean): void {
    this.busy = busy;
    this.renderBuildButton();
  }

  showError(reason: BuildErrorReason, message: string, issues: readonly WorkspaceIssue[] = []): void {
    this.error.replaceChildren(el('p', undefined, message), ...(issues.length > 0 ? [renderIssueList(issues)] : []));
    this.error.dataset.reason = reason;
    this.error.hidden = false;
  }

  clearError(): void {
    this.error.hidden = true;
    this.error.replaceChildren();
    delete this.error.dataset.reason;
  }

  /** 一覧の、選んでいる行へフォーカスを移す */
  focusSelected(): void {
    this.list.querySelector<HTMLElement>('[aria-selected="true"]')?.focus();
  }

  private renderBuildButton(): void {
    const isClass = this.kind === 'class';
    const label = isClass ? t('author.export.buttonClass') : t('author.export.buttonExam');
    this.build.setAttribute('aria-disabled', String(this.busy));
    this.build.replaceChildren(
      glyph(
        this.busy
          ? 'codicon codicon-loading codicon-modifier-spin'
          : isClass
            ? 'codicon codicon-book'
            : 'codicon codicon-package'
      ),
      ` ${this.busy ? t('author.export.working') : label}`
    );
  }

  private renderReasons(reasons: readonly ExportReason[], problemName: (path: string) => string): void {
    const rows = reasons.map((reason) => ({ reason, text: reasonText(reason, problemName) }));
    const next = JSON.stringify(rows);
    if (next === this.shownReasons) return;
    this.shownReasons = next;
    const active = document.activeElement;
    const focusedReason = this.reasonList.contains(active) ? active!.textContent : null;
    this.reasons.hidden = rows.length === 0;
    this.saveAll.parentElement!.hidden = !reasons.some(({ kind }) => kind === 'dirty');
    this.reasonList.replaceChildren(
      ...rows.map(({ reason, text }) => {
        const item = el('li');
        item.append(this.reasonButton(reason, text));
        return item;
      })
    );
    // フォーカスのあった理由が作り直されたら同じ理由へ、直して消えたら、次に押すもの (残った理由か、書き出すボタン) へ移す
    if (focusedReason === null && !(active === this.saveAll && this.saveAll.parentElement!.hidden)) return;
    const buttons = [...this.reasonList.querySelectorAll<HTMLElement>('button')];
    (buttons.find(({ textContent }) => textContent === focusedReason) ?? buttons[0] ?? this.build).focus();
  }

  private reasonButton(reason: ExportReason, text: string): HTMLButtonElement {
    const { path, section } = reason.target;
    const node = findingButton('error', text);
    node.dataset.exportReason = reason.kind === 'finding' ? reason.finding.issue.kind : reason.kind;
    node.dataset.openPath = path;
    if (section) node.dataset.openSection = section;
    if (reason.kind === 'finding' && reason.finding.problem !== null) node.dataset.problem = reason.finding.problem;
    node.title = section ? t('author.export.openSettings') : t('author.findings.open', { path });
    node.addEventListener('click', () => this.handlers.onFix(reason.target));
    return node;
  }
}

function reasonText(reason: ExportReason, problemName: (path: string) => string): string {
  if (reason.kind === 'dirty') return t('author.export.reasonDirty', { path: reason.target.path });
  if (reason.kind === 'finding') return findingText(reason.finding, problemName);
  return gapText(reason.kind);
}

function entryNode({ exam, reasons }: ExportEntry, selected: boolean): FileTreeNode {
  const definition = exam.status === 'ok' ? exam.definition : null;
  const blocked = reasons.length > 0;
  const facts = definition
    ? [
        definition.kind === 'class' ? t('author.export.kindClass') : t('author.export.kindExam'),
        t('author.export.problems', { n: definition.problems.length }),
      ]
    : [];
  return {
    id: exam.path,
    label: exam.path.slice(0, -EXAM_DEFINITION_SUFFIX.length),
    description: [...facts, ...(blocked ? [t('author.export.blocked')] : [])].join(t('author.checks.separator')),
    icon: {
      className: blocked
        ? 'codicon codicon-warning author-check-blocked'
        : definition?.kind === 'class'
          ? 'codicon codicon-book'
          : 'codicon codicon-mortar-board',
    },
    title: exam.path,
    selected,
    dataset: {
      exportPath: exam.path,
      kind: definition?.kind ?? 'invalid',
      ...(blocked ? { blocked: 'true' } : {}),
    },
  };
}
