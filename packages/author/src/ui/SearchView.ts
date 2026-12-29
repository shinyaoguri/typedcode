/**
 * 教材フォルダ全体の検索と置き換えのビュー (Ctrl/Cmd+Shift+F・H。#1512 / #1577)。左のサイドバーに出る。
 *
 * - 打つと探し始める。結果はファイル → 一致した行の木で、行を選ぶとその場所が開く。開いている文書は、未保存の内容で探す
 * - 文書やフォルダが変わったら、出ている間は探し直す
 * - 置き換えの欄を開くと、結果の行に「置き換える」ボタンが付く。置き換えるのは、出ている結果を探したときの条件に一致する所。
 *   書き込みと取り消しは `workspace/fileOperations.ts` が持つ
 * - 状態契約: `#author-search` に `data-search-state` (`idle` = 何も打っていない / `running` / `done` / `invalid` = 正しくない
 *   正規表現)・`data-match-count`・`data-file-count`。入力欄は `[data-field="query"]` と `[data-field="replacement"]`、条件は
 *   `data-action` の `match-case` / `whole-word` / `regex` の `aria-pressed`、置き換えの欄の開閉は `toggle-replace` の
 *   `aria-expanded`、置き換えは `replace-all` と、結果の行の `replace-file` / `replace`。木の行は `data-search-path`、
 *   一致した行は `data-line` も持つ
 */

import { FileTree, type FileTreeNode } from '@typedcode/app-ui/file-tree';
import { sharedIcon } from '@typedcode/app-ui/icons';
import { t } from '../i18n/index.js';
import { parentPath, workspaceBasename } from '../workspace/paths.js';
import {
  escapeRegExp,
  replaceInText,
  type SearchOptions,
  searchPattern,
  type SearchResult,
  searchFiles,
  type TextMatch,
  type TextReplacement,
} from '../workspace/textSearch.js';
import { confirmReplaceAll } from './authorDialogs.js';
import { el, iconButton } from './dom.js';

const TYPING_DELAY_MS = 200;
const REFRESH_DELAY_MS = 600;

export interface SearchViewHost {
  files(): readonly string[];
  /** ファイルの今のテキスト。テキストでなければ null */
  read(path: string): Promise<string | null>;
  isDirty(path: string): boolean;
  open(path: string, match: TextMatch): void;
  /** ファイルの今の中身を `edit` で書き換え、結果を利用者に知らせる */
  replace(paths: readonly string[], edit: (text: string) => TextReplacement): Promise<void>;
}

interface Search {
  readonly query: string;
  readonly options: Required<SearchOptions>;
}

export class SearchView {
  readonly element: HTMLElement;
  private readonly input = textInput('query', t('author.search.placeholder'));
  private readonly replacement = textInput('replacement', t('author.search.replacePlaceholder'));
  private readonly matchCase = toggleButton(
    'match-case',
    t('author.search.matchCase'),
    'codicon codicon-case-sensitive'
  );
  private readonly wholeWord = toggleButton('whole-word', t('author.search.wholeWord'), 'codicon codicon-whole-word');
  private readonly regex = toggleButton('regex', t('author.search.regex'), 'codicon codicon-regex');
  private readonly replaceToggle = iconButton('toggle-replace', t('author.search.toggleReplace'), '', 'view-replace');
  private readonly replaceAllButton = iconButton(
    'replace-all',
    t('author.search.replaceAll'),
    'codicon codicon-replace-all'
  );
  private readonly replaceRow = el('div', 'author-search-row');
  private readonly summary = el('p', 'author-search-summary');
  private readonly tree: FileTree;
  /** 出ている結果と、それを探した条件 */
  private shown: { readonly search: Search; readonly result: SearchResult } | null = null;
  private targets = new Map<string, { path: string; match: TextMatch }>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  /** 検索の通し番号 (後から始めた検索が勝つ) */
  private seq = 0;
  private replacing = false;

  constructor(private readonly host: SearchViewHost) {
    const root = el('aside', 'author-explorer author-search');
    root.id = 'author-search';
    root.setAttribute('aria-label', t('author.search.heading'));
    root.hidden = true;
    const head = el('div', 'pane-header');
    head.append(el('h2', 'pane-title', t('author.search.heading')));

    const { input, summary, replaceRow } = this;
    const toggles = [this.matchCase, this.wholeWord, this.regex];
    const box = el('div', 'author-search-box');
    const conditions = el('div', 'author-search-toggles');
    conditions.append(...toggles);
    box.append(input, conditions);
    replaceRow.append(this.replacement, this.replaceAllButton);
    const rows = el('div', 'author-search-rows');
    rows.append(box, replaceRow);
    const field = el('div', 'author-search-field');
    field.append(this.replaceToggle, rows);
    summary.id = 'author-search-summary';
    summary.setAttribute('role', 'status');
    input.setAttribute('aria-describedby', summary.id);
    const body = el('div', 'author-explorer-body');
    root.append(head, field, summary, body);
    this.element = root;

    this.tree = new FileTree({
      container: body,
      label: t('author.search.results'),
      onSelect: (id) => {
        const target = this.targets.get(id);
        if (target) this.host.open(target.path, target.match);
      },
      onAction: (id) => {
        const target = this.targets.get(id);
        void this.replace([target?.path ?? id], target?.match);
      },
    });
    input.addEventListener('input', () => this.schedule(TYPING_DELAY_MS));
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.isComposing) this.schedule(0);
    });
    for (const button of toggles) {
      button.addEventListener('click', () => {
        button.setAttribute('aria-pressed', String(!isPressed(button)));
        this.schedule(0);
      });
    }
    this.replaceToggle.addEventListener('click', () => this.setReplaceShown(!this.replaceShown));
    this.replaceAllButton.addEventListener('click', () => void this.replaceAll());
    this.setReplaceShown(false);
  }

  /** 入力欄へ移る。`text` があれば、それを探す */
  focus(text = ''): void {
    if (text !== '') this.input.value = isPressed(this.regex) ? escapeRegExp(text) : text;
    this.input.focus();
    this.input.select();
    this.schedule(0);
  }

  /** 置き換えの欄も開いて、入力欄へ移る */
  showReplace(text = ''): void {
    this.setReplaceShown(true);
    this.focus(text);
  }

  /** 文書かフォルダが変わった */
  refresh(): void {
    if (!this.element.hidden && this.input.value !== '') this.schedule(REFRESH_DELAY_MS);
  }

  /** 別のフォルダを開いた */
  reset(): void {
    this.input.value = '';
    this.schedule(0);
  }

  private get replaceShown(): boolean {
    return this.replaceToggle.getAttribute('aria-expanded') === 'true';
  }

  private setReplaceShown(shown: boolean): void {
    this.replaceToggle.setAttribute('aria-expanded', String(shown));
    this.replaceToggle.firstElementChild!.className = sharedIcon(shown ? 'expanded' : 'collapsed');
    this.replaceRow.hidden = !shown;
    this.render();
  }

  private schedule(delay: number): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.run(), delay);
  }

  private currentSearch(): Search {
    return {
      query: this.input.value,
      options: {
        matchCase: isPressed(this.matchCase),
        wholeWord: isPressed(this.wholeWord),
        regex: isPressed(this.regex),
      },
    };
  }

  private async run(): Promise<void> {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    const seq = ++this.seq;
    const search = this.currentSearch();
    const { query, options } = search;
    const compiled = searchPattern(query, options);
    this.input.setAttribute('aria-invalid', String(!compiled.ok));
    if (query === '' || !compiled.ok) {
      this.shown = null;
      this.render(compiled.ok ? 'idle' : 'invalid');
      if (!compiled.ok) {
        this.summary.textContent = t('author.search.invalidPattern', { message: compiled.message });
      }
      return;
    }
    this.element.dataset.searchState = 'running';
    const read = (path: string): Promise<string | null> => this.host.read(path);
    const result = await searchFiles(this.host.files(), read, query, options, () => seq === this.seq);
    if (!result) return;
    this.shown = { search, result };
    this.render('done');
  }

  private render(state = this.element.dataset.searchState ?? 'idle'): void {
    const result = this.shown?.result;
    const { dataset } = this.element;
    if (state === 'done' || state !== dataset.searchState) this.summary.textContent = result ? describe(result) : '';
    dataset.searchState = state;
    dataset.matchCount = String(result?.count ?? 0);
    dataset.fileCount = String(result?.files.length ?? 0);
    this.replaceAllButton.disabled = !result?.count || result.limited;
    this.replaceAllButton.title = t(result?.limited ? 'author.search.replaceLimited' : 'author.search.replaceAll');
    this.targets = new Map();
    this.tree.render((result?.files ?? []).map(({ path, matches }) => this.fileNode(path, matches)));
  }

  private fileNode(path: string, matches: readonly TextMatch[]): FileTreeNode {
    const action = (id: string, label: string, icon: string): Pick<FileTreeNode, 'actions'> =>
      this.replaceShown ? { actions: [{ id, label, icon }] } : {};
    return {
      id: path,
      label: workspaceBasename(path),
      icon: { className: 'codicon codicon-file' },
      description: [parentPath(path), String(matches.length)].filter(Boolean).join(' · '),
      title: path,
      dataset: { searchPath: path },
      ...action('replace-file', t('author.search.replaceFile'), 'codicon codicon-replace-all'),
      children: matches.map((match) => {
        const id = `${path}:${match.line}:${match.column}`;
        this.targets.set(id, { path, match });
        return {
          id,
          label: match.preview,
          highlight: match.highlight,
          icon: { className: 'codicon codicon-blank' },
          title: `${path}:${match.line}`,
          dataset: { searchPath: path, line: String(match.line) },
          ...action('replace', t('author.search.replaceOne'), 'codicon codicon-replace'),
        };
      }),
    };
  }

  private async replaceAll(): Promise<void> {
    if (!this.shown || this.shown.result.limited) return;
    const { files, count } = this.shown.result;
    const paths = files.map(({ path }) => path);
    const to = this.replacement.value;
    const unsaved = paths.filter((path) => this.host.isDirty(path)).length;
    const paragraphs = [
      t(to === '' ? 'author.replaceDialog.bodyEmpty' : 'author.replaceDialog.body', {
        n: count,
        files: paths.length,
        to,
      }),
      ...(unsaved > 0 ? [t('author.replaceDialog.unsaved', { n: unsaved })] : []),
    ];
    if (!(await confirmReplaceAll(paragraphs))) return;
    await this.replace(paths);
    // 残りが無くなると、押したボタンは使えなくなる
    if (this.replaceAllButton.disabled) this.input.focus();
  }

  /** `only` があれば、その 1 か所だけを置き換える */
  private async replace(paths: readonly string[], only?: TextMatch): Promise<void> {
    if (!this.shown || this.replacing) return;
    const { query, options } = this.shown.search;
    const to = this.replacement.value;
    this.replacing = true;
    try {
      await this.host.replace(paths, (text) => replaceInText(text, query, options, to, only));
    } finally {
      this.replacing = false;
    }
    await this.run();
  }
}

function textInput(field: string, label: string): HTMLInputElement {
  const input = el('input', 'text-input');
  input.type = 'text';
  input.dataset.field = field;
  input.placeholder = label;
  input.autocomplete = 'off';
  input.spellcheck = false;
  input.setAttribute('aria-label', label);
  return input;
}

function toggleButton(action: string, label: string, icon: string): HTMLButtonElement {
  const button = iconButton(action, label, icon);
  button.setAttribute('aria-pressed', 'false');
  return button;
}

function isPressed(button: HTMLButtonElement): boolean {
  return button.getAttribute('aria-pressed') === 'true';
}

function describe({ files, count, limited }: SearchResult): string {
  if (count === 0) return t('author.search.none');
  return t(limited ? 'author.search.limited' : 'author.search.summary', { n: count, files: files.length });
}
