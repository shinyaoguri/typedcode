/**
 * 教材フォルダ全体の検索のビュー (Ctrl/Cmd+Shift+F。#1512)。左のサイドバーに出る。
 *
 * - 打つと探し始める。結果はファイル → 一致した行の木で、行を選ぶとその場所が開く。開いている文書は、未保存の内容で探す
 * - 文書やフォルダが変わったら、出ている間は探し直す
 * - 状態契約: `#author-search` に `data-search-state` (`idle` = 何も打っていない / `running` / `done`)・`data-match-count`・
 *   `data-file-count`。入力欄は `[data-field="query"]`、大文字と小文字の区別は `data-action="match-case"` の `aria-pressed`。
 *   木の行は `data-search-path`、一致した行は `data-line` も持つ
 */

import { FileTree, type FileTreeNode } from '@typedcode/app-ui/file-tree';
import { t } from '../i18n/index.js';
import { parentPath, workspaceBasename } from '../workspace/paths.js';
import { type SearchResult, searchFiles, type TextMatch } from '../workspace/textSearch.js';
import { el, iconButton } from './dom.js';

const TYPING_DELAY_MS = 200;
const REFRESH_DELAY_MS = 600;

export interface SearchViewHost {
  files(): readonly string[];
  /** ファイルの今のテキスト。テキストでなければ null */
  read(path: string): Promise<string | null>;
  open(path: string, match: TextMatch): void;
}

export class SearchView {
  readonly element: HTMLElement;
  private readonly input = el('input', 'author-input');
  private readonly matchCase: HTMLButtonElement;
  private readonly summary = el('p', 'author-search-summary');
  private readonly tree: FileTree;
  private targets = new Map<string, { path: string; match: TextMatch }>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  /** 検索の通し番号 (後から始めた検索が勝つ) */
  private seq = 0;

  constructor(private readonly host: SearchViewHost) {
    const root = el('aside', 'author-explorer author-search');
    root.id = 'author-search';
    root.setAttribute('aria-label', t('author.search.heading'));
    root.hidden = true;
    const head = el('div', 'author-explorer-head');
    head.append(el('h2', 'author-explorer-title', t('author.search.heading')));

    const { input, summary } = this;
    input.type = 'text';
    input.dataset.field = 'query';
    input.placeholder = t('author.search.placeholder');
    input.autocomplete = 'off';
    input.spellcheck = false;
    input.setAttribute('aria-label', t('author.search.placeholder'));
    this.matchCase = iconButton('match-case', t('author.search.matchCase'), 'codicon codicon-case-sensitive');
    this.matchCase.setAttribute('aria-pressed', 'false');
    const field = el('div', 'author-search-field');
    field.append(input, this.matchCase);
    summary.setAttribute('role', 'status');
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
    });
    input.addEventListener('input', () => this.schedule(TYPING_DELAY_MS));
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.isComposing) this.schedule(0);
    });
    this.matchCase.addEventListener('click', () => {
      this.matchCase.setAttribute('aria-pressed', String(this.matchCase.getAttribute('aria-pressed') !== 'true'));
      this.schedule(0);
    });
    this.render(null);
  }

  /** 入力欄へ移る。`query` があれば、それを探す */
  focus(query = ''): void {
    if (query !== '') this.input.value = query;
    this.input.focus();
    this.input.select();
    this.schedule(0);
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

  private schedule(delay: number): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.run();
    }, delay);
  }

  private async run(): Promise<void> {
    const seq = ++this.seq;
    const query = this.input.value;
    if (query === '') {
      this.render(null);
      return;
    }
    this.element.dataset.searchState = 'running';
    const options = { matchCase: this.matchCase.getAttribute('aria-pressed') === 'true' };
    const read = (path: string): Promise<string | null> => this.host.read(path);
    const result = await searchFiles(this.host.files(), read, query, options, () => seq === this.seq);
    if (result) this.render(result);
  }

  private render(result: SearchResult | null): void {
    const { dataset } = this.element;
    dataset.searchState = result ? 'done' : 'idle';
    dataset.matchCount = String(result?.count ?? 0);
    dataset.fileCount = String(result?.files.length ?? 0);
    this.summary.textContent = result ? describe(result) : '';
    this.targets = new Map();
    this.tree.render((result?.files ?? []).map(({ path, matches }) => this.fileNode(path, matches)));
  }

  private fileNode(path: string, matches: readonly TextMatch[]): FileTreeNode {
    return {
      id: path,
      label: workspaceBasename(path),
      icon: { className: 'codicon codicon-file' },
      description: [parentPath(path), String(matches.length)].filter(Boolean).join(' · '),
      title: path,
      dataset: { searchPath: path },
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
        };
      }),
    };
  }
}

function describe({ files, count, limited }: SearchResult): string {
  if (count === 0) return t('author.search.none');
  return t(limited ? 'author.search.limited' : 'author.search.summary', { n: count, files: files.length });
}
