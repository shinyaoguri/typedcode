/**
 * 作問画面の「ファイルの種類ごとの表示」の登録 (#797)。
 *
 * エディタ群は開いている文書を、その種類が持つ表示のどれかで見せる。種類ごとに「表示の一覧」と「既定の表示」を
 * ここに登録し、`EditorArea` はそれを引いて描くだけにする。
 *
 * - `edit` は Monaco のテキスト編集 (`mount` を持たない表示はすべて Monaco)。それ以外の表示は群の表示領域
 *   (`.author-preview`) に `mount` で描き、文書・索引が変わるたびに `update` を呼ぶ
 * - 状態契約: 群の `data-view` は表示の `name`、群のツールの切り替えボタンは `data-action="view-<name>"`
 *   (表示が 2 つ以上ある種類だけに出す)
 * - 今の種類: 試験定義 (`*.exam.yaml`) = `form` (既定)・`edit` (YAML のテキスト)・`preview` (学生プレビュー)、
 *   ケースファイル (`*.cases.yaml`) = `form` (既定。#798)・`edit` (YAML のテキスト)、
 *   Markdown = `edit` (既定)・`preview`、それ以外 = `edit` だけ
 *
 * **種類を足すとき** (例: ケースファイルの表を #798 で足す): 表示の部品 (`ViewDefinition` の `mount`) を作り、
 * `DOCUMENT_KINDS` に 1 行足す。先に並んだ種類が勝つので、狭い一致 (接尾辞) を広い一致 (拡張子) より前に置く。
 */

import { t } from '../i18n/index.js';
import { renderMarkdown } from '@typedcode/app-ui/markdown';
import type { AuthorWorkspace } from '../workspace/authorWorkspace.js';
import { mountCasesForm } from './CasesFormView.js';
import { mountExamForm } from './ExamFormView.js';
import { mountExamPreview } from './ExamPreviewView.js';
import { isCasesDefinitionPath, isExamDefinitionPath, isMarkdownPath } from './fileKinds.js';

/** 表示を描く場所と、描くのに使えるもの */
export interface ViewContext {
  /** 表示する文書のパス (一覧の綴り) */
  readonly path: string;
  /** 描く場所 (群の表示領域。表示が変わると中身ごと作り直す) */
  readonly host: HTMLElement;
  readonly workspace: AuthorWorkspace;
  /** この群の表示を切り替える (例: 読めない試験定義をテキストで開く) */
  setView(view: string): void;
  /** 配布のビューを開き、この文書 (試験定義) を選ぶ */
  openExport(): void;
  /**
   * 教材フォルダの外のファイルを `folder` (根は空文字) に取り込み、そのパスを返す。同じ名前のファイルがあれば聞く。
   * 取り込まなかった・失敗した (知らせは出す) なら null
   */
  importFile(file: File, folder: string): Promise<string | null>;
}

/** 描いた表示。`update` は文書・索引が変わるたびに呼ぶ (重い表示は自分で間引く) */
export interface ViewInstance {
  update(): void;
  dispose(): void;
}

export interface ViewDefinition {
  /** `data-view` の値と、切り替えボタンの `data-action="view-<name>"` */
  readonly name: string;
  label(): string;
  /** 表示領域に足す class (Markdown の描画の見た目など) */
  readonly className?: string;
  /** Monaco 以外の表示を描く。無ければ Monaco (テキスト編集) */
  mount?(context: ViewContext): ViewInstance;
}

export interface DocumentKind {
  readonly id: string;
  matches(path: string): boolean;
  /** 切り替えボタンの並び順 */
  readonly views: readonly ViewDefinition[];
  /** 群で表示を選んでいないときの表示 (`views` のどれかの `name`) */
  readonly defaultView: string;
}

const EDIT: ViewDefinition = { name: 'edit', label: () => t('author.views.edit') };

/**
 * Markdown のプレビュー。描くのは共通のレンダラ (`renderMarkdown`。受験時の問題パネルと同じ。ADR-0012) を通した HTML。
 *
 * `update` はどの文書・索引の変更でも呼ばれる (分割の隣で別の文書を打つたびにも来る) ので、**この表示が最後に描いた
 * 本文と今の本文が同じなら、変換も DOM の置き換えもしない** (#1082)。覚えるのはインスタンスの中だけなので、表示を
 * 作り直す (表示の切り替え・別の文書・フォルダの変更) と、本文が前と同じでも必ず最初に描く。HTML は本文だけで
 * 決まる (レンダラの設定は読み込み時に固定) ので、本文が同じなら描き直しても同じ HTML になる。本文は開いている
 * 文書の今のテキストだけを読み、フォルダを読み直さない。
 *
 * `render` は数えるテストのための差し込み口で、画面からは既定の共通レンダラだけを使う。
 */
export function mountMarkdownPreview(
  context: ViewContext,
  render: (markdown: string) => string = renderMarkdown
): ViewInstance {
  const { host, path, workspace } = context;
  /** この表示が最後に描いた本文 (まだ描いていなければ null) */
  let rendered: string | null = null;
  const update = (): void => {
    const text = workspace.document(path)?.text ?? '';
    if (text === rendered) return;
    host.innerHTML = render(text);
    rendered = text;
  };
  update();
  return {
    update,
    dispose: () => {
      rendered = null;
      host.replaceChildren();
    },
  };
}

const MARKDOWN_PREVIEW: ViewDefinition = {
  name: 'preview',
  label: () => t('author.views.preview'),
  className: 'markdown-rendered',
  mount: (context) => mountMarkdownPreview(context),
};

export const DOCUMENT_KINDS: readonly DocumentKind[] = [
  {
    id: 'exam',
    matches: isExamDefinitionPath,
    views: [
      { name: 'form', label: () => t('author.views.form'), mount: mountExamForm },
      { name: 'edit', label: () => t('author.views.text') },
      { name: 'preview', label: () => t('author.views.studentPreview'), mount: mountExamPreview },
    ],
    defaultView: 'form',
  },
  {
    id: 'cases',
    matches: isCasesDefinitionPath,
    views: [
      { name: 'form', label: () => t('author.views.form'), mount: mountCasesForm },
      { name: 'edit', label: () => t('author.views.text') },
    ],
    defaultView: 'form',
  },
  { id: 'markdown', matches: isMarkdownPath, views: [EDIT, MARKDOWN_PREVIEW], defaultView: 'edit' },
];

const PLAIN: DocumentKind = { id: 'plain', matches: () => true, views: [EDIT], defaultView: 'edit' };

/** パスの種類 (どれにも当たらなければテキスト編集だけ) */
export function documentKindFor(path: string): DocumentKind {
  return DOCUMENT_KINDS.find((kind) => kind.matches(path)) ?? PLAIN;
}

/** 群で選んだ表示 (無い名前なら既定) の定義 */
export function resolveView(kind: DocumentKind, chosen: string | undefined): ViewDefinition {
  return kind.views.find((view) => view.name === chosen) ?? kind.views.find((v) => v.name === kind.defaultView)!;
}
