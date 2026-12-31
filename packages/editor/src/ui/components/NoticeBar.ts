/**
 * NoticeBar - 続いている間ずっと出しておく知らせの、画面の上端の 1 行の帯 (#1559)。
 *
 * 帯に短い文で出すのは、いちばん大事な 1 件だけ。残りは件数にまとめ、押すと全文と操作の一覧がエディタの上に開く
 * (エディタの位置は動かさない)。帯の文と操作は、この一覧の先頭の知らせから作る。
 *
 * - `save-failed`・`external-text-refused`・`external-text-inserted` (#1326 / ADR-1027): 試験の途中で起きたこと。直ると消える
 * - `seb-outside` (#1054 / ADR-0064 の Decision 5): Safe Exam Browser (SEB) で開く指定の試験・授業・課題を、SEB の外で開いた (#1051)
 * - `input-conditions-unknown` (#1322 / ADR-1017 の決定 4): 再開した試験の問題パッケージを読めず、入力条件を確かめられない
 * - `fullscreen-warning` (ADR-0008): 試験をフルスクリーンの外で受けている
 * - `screen-share-opt-out`: 画面共有なしで使っている
 *
 * どれも締め出さない (ADR-0008 の「止めない」原則)。文はリンクを持たない (別のページへ移る導線は出さない)。
 *
 * 状態契約: 帯 `#notice-bar` に `data-top="<名前>"` (帯に出ている知らせ)、一覧の中の知らせに `data-banner="<名前>"`。
 * 出ている = DOM にある。`data-dialog` にしないのは、出ていても `openDialogs()` が空の前提を崩さないため (練習の規約通知と同じ)。
 */

import { t } from '../../i18n/index.js';

type TranslationKey = Parameters<typeof t>[0];

/** 大事な順。`brief` = 帯に出す短い文、`text` = 一覧に出す全文 (短い文だけで足りるものには無い) */
const NOTICES = {
  'save-failed': { brief: 'notices.brief.saveFailed', text: 'exam.consultation.saveFailed' },
  'seb-outside': { brief: 'notices.brief.sebOutside', text: 'exam.sebOutsideWarning' },
  'external-text-inserted': {
    brief: 'notices.brief.externalTextInserted',
    text: 'exam.consultation.externalTextInserted',
  },
  'external-text-refused': {
    brief: 'notices.brief.externalTextRefused',
    text: 'exam.consultation.externalTextRefused',
  },
  'input-conditions-unknown': { brief: 'notices.brief.inputConditionsUnknown', text: 'exam.inputConditions.unknown' },
  'fullscreen-warning': { brief: 'exam.fullscreenWarning' },
  'screen-share-opt-out': { brief: 'screenCapture.optedOutBanner' },
} as const satisfies Record<string, { brief: TranslationKey; text?: TranslationKey }>;

export type NoticeName = keyof typeof NOTICES;
const NAMES = Object.keys(NOTICES) as NoticeName[];

const idOf = (name: NoticeName): string => `${name}-banner`;
const shown = (): NoticeName[] => NAMES.filter((name) => document.getElementById(idOf(name)) !== null);
const byId = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;

/**
 * 知らせを出し、一覧の中のその要素を返す。既に出ていればそれを返す。
 * `fill` には、文の後ろに足す操作などを渡す。`markPrimary` を付けたボタンは、一覧を開かなくても帯から押せる
 */
export function showNotice(name: NoticeName, fill?: (notice: HTMLElement) => void): HTMLElement {
  ensureBar();
  let notice = document.getElementById(idOf(name));
  if (!notice) {
    notice = createNotice(name);
    const next = shown().find((other) => NAMES.indexOf(other) > NAMES.indexOf(name));
    byId('notice-list').insertBefore(notice, next ? byId(idOf(next)) : null);
  }
  fill?.(notice);
  update();
  return notice;
}

export function hideNotice(name: NoticeName): void {
  const notice = document.getElementById(idOf(name));
  if (!notice) return;
  const hadFocus = byId('notice-bar').contains(document.activeElement);
  notice.remove();
  update();
  // 押したボタンが消えても、キーボードの位置を帯の中に残す
  const toggle = byId('notice-list-toggle');
  if (hadFocus && !byId('notice-bar').contains(document.activeElement) && !toggle.hidden) toggle.focus();
}

/** 知らせの全文 */
export function noticeText(notice: HTMLElement): string {
  return document.getElementById(`${notice.id}-text`)?.textContent ?? '';
}

export function noticeButton(action: string, labelKey: TranslationKey, onClick: () => void): HTMLButtonElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'btn btn-secondary';
  button.dataset.action = action;
  button.textContent = t(labelKey);
  button.addEventListener('click', onClick);
  return button;
}

/** 帯にも出すボタンにする。1 つの知らせに 1 つだけ */
export function markPrimary(button: HTMLButtonElement): HTMLButtonElement {
  button.dataset.primary = '';
  return button;
}

/** 操作のボタンの並び */
export function noticeActions(...buttons: HTMLButtonElement[]): HTMLElement {
  const actions = document.createElement('div');
  actions.className = 'notice-actions';
  actions.append(...buttons);
  return actions;
}

function createNotice(name: NoticeName): HTMLElement {
  const { brief, text }: { brief: TranslationKey; text?: TranslationKey } = NOTICES[name];
  const notice = document.createElement('div');
  notice.id = idOf(name);
  notice.className = 'notice';
  notice.dataset.banner = name;
  notice.setAttribute('role', 'group');
  notice.setAttribute('aria-labelledby', `${notice.id}-text`);
  const message = document.createElement('span');
  message.id = `${notice.id}-text`;
  message.textContent = t(text ?? brief);
  notice.append(icon(name), message);
  return notice;
}

function icon(name: NoticeName): HTMLElement {
  const element = document.createElement('i');
  element.className = name === 'save-failed' ? 'codicon codicon-error' : 'codicon codicon-warning';
  element.setAttribute('aria-hidden', 'true');
  return element;
}

/** 帯を、一覧の今の中身に合わせる */
function update(): void {
  const bar = byId('notice-bar');
  const names = shown();
  const [top] = names;
  bar.hidden = top === undefined;
  if (top === undefined) {
    delete bar.dataset.top;
    setOpen(false);
    return;
  }
  bar.dataset.top = top;
  bar.classList.toggle('strip-danger', top === 'save-failed');
  bar.classList.toggle('strip-warning', top !== 'save-failed');
  bar.querySelector(':scope > i')?.replaceWith(icon(top));
  byId('notice-bar-text').textContent = t(NOTICES[top].brief);

  const primary = byId(idOf(top)).querySelector<HTMLButtonElement>('[data-primary]');
  const action = byId('notice-bar-action');
  action.hidden = primary === null;
  action.textContent = primary?.textContent ?? '';

  const toggle = byId('notice-list-toggle');
  const rest = names.length - 1;
  toggle.hidden = rest === 0 && !('text' in NOTICES[top]);
  byId('notice-list-toggle-label').textContent = rest > 0 ? t('notices.more', { count: rest }) : t('notices.details');
  if (toggle.hidden) setOpen(false);
}

function setOpen(open: boolean): void {
  byId('notice-list').hidden = !open;
  byId('notice-list-toggle').setAttribute('aria-expanded', String(open));
}

function ensureBar(): void {
  if (document.getElementById('notice-bar')) return;
  const bar = document.createElement('section');
  bar.id = 'notice-bar';
  bar.className = 'strip';
  // 文言を名前にした region にしてランドマークの中に置く (#738)
  bar.setAttribute('aria-labelledby', 'notice-bar-text');
  bar.innerHTML = `
    <i></i>
    <span id="notice-bar-text"></span>
    <button type="button" class="btn btn-on-strip" id="notice-bar-action"></button>
    <button type="button" class="btn btn-on-strip" id="notice-list-toggle" aria-controls="notice-list">
      <span id="notice-list-toggle-label"></span><i class="codicon codicon-chevron-down" aria-hidden="true"></i>
    </button>
    <div id="notice-list"></div>
  `;
  const titlebar = document.querySelector('#app > .titlebar');
  if (titlebar) titlebar.before(bar);
  else (document.getElementById('app') ?? document.body).append(bar);

  // 一覧にある同じボタンを押す。処理中で押せない間は、何も起きない
  byId('notice-bar-action').addEventListener('click', () => {
    const top = bar.dataset.top as NoticeName;
    byId(idOf(top)).querySelector<HTMLButtonElement>('[data-primary]')?.click();
  });
  byId('notice-list-toggle').addEventListener('click', () => setOpen(byId('notice-list').hidden === true));
  setOpen(false);
}

// 一覧の外を押すか Escape で閉じる。押したボタンが自分の知らせを消すことがあるので、消える前 (capture) に見る
document.addEventListener(
  'click',
  (event) => {
    const bar = document.getElementById('notice-bar');
    if (bar && !bar.contains(event.target as Node)) setOpen(false);
  },
  true
);
document.addEventListener('keydown', (event) => {
  const list = document.getElementById('notice-list');
  if (event.key !== 'Escape' || !list || list.hidden) return;
  const hadFocus = byId('notice-bar').contains(document.activeElement);
  setOpen(false);
  if (hadFocus) byId('notice-list-toggle').focus();
});
