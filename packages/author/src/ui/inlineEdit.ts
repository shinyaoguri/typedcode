/**
 * 一覧の行の中での名前の変更 (#1508)。VS Code のエクスプローラーの改名と同じく、行の文字が入力欄に替わる。
 *
 * - Enter とフォーカスが外れたときに決め、Escape でやめる。変えていなければ何もしない。変換の確定の Enter では決めない
 * - 決められない名前は、欄の下に理由を出して入力を残す。フォーカスが外れたときに決められなければ、やめたことにする
 * - 別のウィンドウへ移っただけでは決めない
 * - 状態契約: 入力欄は `[data-inline-edit]` (`title` / `file`)、理由は `[data-inline-error]`
 */

export interface InlineEditOptions {
  readonly kind: 'title' | 'file';
  readonly label: string;
  readonly initial: string;
  /** 始めに選んでおく終わりの位置 (省略は全部) */
  readonly selectionEnd?: number;
  /** 打っている間の検査。だめなら理由を返す */
  readonly validate?: (value: string) => string | null;
  /** 決める。だめなら理由を返す */
  readonly commit: (value: string) => Promise<string | null>;
  /** 終わった (決めた・やめた)。入力欄は、呼ぶ前に外してある */
  readonly onEnd: (committed: boolean) => void;
}

/** `item` (行のボタン) を入力欄に置き換えて始める */
export function startInlineEdit(item: HTMLElement, options: InlineEditOptions): void {
  const wrap = document.createElement('div');
  wrap.className = `${item.className} author-inline-edit`;
  const icon = item.querySelector('i')?.cloneNode();
  const input = document.createElement('input');
  input.type = 'text';
  input.className = 'author-inline-input';
  input.value = options.initial;
  input.autocomplete = 'off';
  input.spellcheck = false;
  input.dataset.inlineEdit = options.kind;
  input.setAttribute('aria-label', options.label);
  const error = document.createElement('p');
  error.className = 'author-inline-error';
  error.dataset.inlineError = '';
  error.setAttribute('role', 'alert');
  error.hidden = true;
  if (icon) wrap.appendChild(icon);
  wrap.append(input, error);

  let state: 'editing' | 'committing' | 'ended' = 'editing';
  const end = (committed: boolean): void => {
    if (state === 'ended') return;
    state = 'ended';
    item.hidden = false;
    wrap.remove();
    options.onEnd(committed);
  };
  const showError = (message: string | null): void => {
    error.textContent = message ?? '';
    error.hidden = message === null;
    input.setAttribute('aria-invalid', String(message !== null));
  };
  const commit = async (leaving: boolean): Promise<void> => {
    if (state !== 'editing') return;
    if (input.value === options.initial) {
      end(false);
      return;
    }
    state = 'committing';
    input.readOnly = true;
    const message = await options.commit(input.value);
    if (message === null || leaving) {
      end(message === null);
      return;
    }
    state = 'editing';
    input.readOnly = false;
    showError(message);
    input.focus();
  };

  input.addEventListener('keydown', (e) => {
    // 一覧のキー (F2・Delete など) に届かせない
    e.stopPropagation();
    if (e.isComposing) return;
    if (e.key === 'Enter') {
      e.preventDefault();
      void commit(false);
    } else if (e.key === 'Escape' && state === 'editing') {
      e.preventDefault();
      end(false);
    }
  });
  input.addEventListener('input', () => {
    showError(input.value.trim() === '' ? null : (options.validate?.(input.value) ?? null));
  });
  input.addEventListener('blur', () => {
    if (document.hasFocus()) void commit(true);
  });

  item.hidden = true;
  item.after(wrap);
  input.focus();
  input.setSelectionRange(0, options.selectionEnd ?? options.initial.length);
}
