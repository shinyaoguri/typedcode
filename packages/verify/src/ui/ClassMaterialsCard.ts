/**
 * ClassMaterialsCard - 授業の配布物との照合のカード (`#card-class-materials`。教材 = ADR-0715 / #1258、入力の補助 = #1315)
 *
 * 採点者が配布物の原本 (`.tcclass`) を渡すと、提出物の教材の一覧と原本の照合の結果 (shared の `checkClassAttachments` の値) を
 * 出す。verify-cli の `--- Class materials (advisory) ---` の節と同じ値になる。参考の表示で、総合判定には効かない。
 *
 * 問題の ID と教材・生成物の名前は提出物の自己申告 (未信頼) なので、`escapeHtml` を通して文字として出す。属性には入れない。
 * 状態契約 (`data-*`) は `docs/state-contract.md`。
 */

import {
  escapeHtml,
  type ClassAttachmentCheck,
  type ClassAttachmentOutputsCheck,
  type TypingAssistCheck,
  type TypingAssistItem,
} from '@typedcode/shared';
import { t } from '../i18n/index.js';
import type { ClassMaterialsView } from '../services/classMaterials.js';

type BadgeStatus = 'success' | 'warning' | 'pending';

/** バッジの色。参考の照合なので、食い違っても検証の失敗の色 (error) にはしない */
const CODE_STATUS: Readonly<Record<ClassAttachmentCheck['code'], BadgeStatus>> = {
  match: 'success',
  mismatch: 'warning',
  unlisted: 'warning',
  'problem-mismatch': 'warning',
  'not-applicable': 'pending',
  unidentified: 'warning',
};

/** 名前の列は先頭だけを並べる (一覧は自己申告で、いくらでも長くできる) */
const MAX_NAMES = 10;

export class ClassMaterialsCard {
  /** 「配布物を読み込む」の要求 (ResultPanel が配線) */
  onLoadRequested?: () => void;

  constructor() {
    document.getElementById('class-materials-load-btn')?.addEventListener('click', () => this.onLoadRequested?.());
  }

  hide(): void {
    const card = document.getElementById('card-class-materials');
    if (!card) return;
    card.style.display = 'none';
    this.clearState();
  }

  /** 照合の状態契約と中身を外す (判定を表示していない間に、前の答案の値を残さない) */
  clearState(): void {
    const card = document.getElementById('card-class-materials');
    if (!card) return;
    delete card.dataset.state;
    delete card.dataset.code;
    delete card.dataset.listing;
    card.querySelector('#class-materials-body')?.replaceChildren();
  }

  render(view: ClassMaterialsView): void {
    const card = document.getElementById('card-class-materials');
    const body = card?.querySelector('#class-materials-body');
    if (!card || !body) return;
    this.clearState();
    card.style.display = '';
    card.dataset.state = view.state;
    if (view.state === 'compared') {
      card.dataset.code = view.check.code;
      card.dataset.listing = view.check.listing;
      body.innerHTML = comparison(view.check);
    } else {
      body.innerHTML = note(t(view.state === 'unavailable' ? 'classMaterials.unavailable' : 'classMaterials.howTo'));
    }
    const loadRow = card.querySelector<HTMLElement>('#class-materials-load-row');
    if (loadRow) loadRow.style.display = view.state === 'unavailable' ? 'none' : '';
    this.renderStatus(card, view);
    // 原本を渡す導線と照合の結果を、畳んだ中に隠さない (#281。畳み直した状態は上書きしない = add だけ)
    if (view.state !== 'unavailable') card.classList.add('expanded');
  }

  private renderStatus(card: HTMLElement, view: ClassMaterialsView): void {
    const [status, text] = statusOf(view);
    const icon = card.querySelector('#class-materials-icon');
    if (icon) icon.className = `result-card-icon ${status}`;
    const badge = card.querySelector('#class-materials-badge');
    if (!badge) return;
    badge.className = `result-card-badge ${status}`;
    badge.textContent = text;
  }
}

/** バッジの色と文言。教材に知らせることが無くても、補助の記録が指定と違う・確かめられないなら、そちらを出す (#1315) */
function statusOf(view: ClassMaterialsView): [BadgeStatus, string] {
  if (view.state !== 'compared') {
    const key = view.state === 'unavailable' ? 'badgeUnavailable' : 'badgeNotCompared';
    return ['pending', t(`classMaterials.${key}`)];
  }
  const { code, assist } = view.check;
  const status = CODE_STATUS[code];
  if (status !== 'warning' && (assist?.code === 'assist-differs' || assist?.code === 'assist-declaration-missing')) {
    return ['warning', t(`classMaterials.assistCodes.${assist.code}`)];
  }
  return [status, t(`classMaterials.codes.${code}`)];
}

function comparison(check: ClassAttachmentCheck): string {
  const { classId, problemId, code, listing, differences, outputs, assist } = check;
  return [
    problemId === undefined ? '' : row(t('classMaterials.problem'), `${classId ?? ''} / ${problemId}`),
    note(t(`classMaterials.descriptions.${code}`)),
    code === 'unlisted' ? note(t(`classMaterials.listings.${listing}`)) : '',
    differences
      ? (['missing', 'extra', 'changed'] as const)
          .filter((kind) => differences[kind].length > 0)
          .map(
            (kind) => `
    <div class="class-materials-names" data-difference="${kind}" data-count="${differences[kind].length}">
      <span class="result-row-label">${escapeHtml(t(`classMaterials.differences.${kind}`))}</span>
      ${names(differences[kind])}
    </div>`
          )
          .join('')
      : '',
    outputs ? outputsSection(outputs) : '',
    assist ? assistSection(assist) : '',
    note(t('classMaterials.advisory')),
  ].join('');
}

function outputsSection({ status, files, source }: ClassAttachmentOutputsCheck): string {
  const bytes = files.reduce((sum, file) => sum + file.size, 0);
  const amount = t('classMaterials.amount', { count: files.length.toLocaleString(), bytes: bytes.toLocaleString() });
  const value = t(`classMaterials.outputStatuses.${status}`);
  return `
    <div id="class-materials-outputs" data-outputs="${status}" data-source="${source}">
      ${row(t('classMaterials.outputs'), status === 'none' ? value : `${value} (${amount})`)}
      ${files.length > 0 ? `<div class="class-materials-names">${names(files.map((file) => file.path))}</div>` : ''}
      ${status === 'omitted' ? warning(t('classMaterials.omitted')) : ''}
      ${source === 'other' ? warning(t('classMaterials.otherSource')) : ''}
    </div>`;
}

/** 補助の指定と記録の照合 (#1315)。食い違いは事実だけを書く */
function assistSection({ code, turnedOff, differences }: TypingAssistCheck): string {
  const itemNames = (items: readonly TypingAssistItem[]): string =>
    items.map((item) => t(`operations.assistItems.${item}`)).join(' / ');
  const shown = differences.slice(0, MAX_NAMES).map(({ eventIndex, items }) => `#${eventIndex} (${itemNames(items)})`);
  const rest = differences.length - shown.length;
  if (rest > 0) shown.push(t('classMaterials.more', { count: rest.toLocaleString() }));
  return `
    <div id="class-materials-assist" data-code="${code}" data-turned-off="${turnedOff.join(' ')}" data-differences="${differences.length}">
      ${row(t('operations.typingAssist'), t(`classMaterials.assistCodes.${code}`))}
      ${turnedOff.length > 0 ? row(t('classMaterials.assistTurnedOff'), itemNames(turnedOff)) : ''}
      ${shown.length > 0 ? row(t('classMaterials.assistDifferences'), shown.join(', ')) : ''}
    </div>`;
}

function names(all: readonly string[]): string {
  const items = all.slice(0, MAX_NAMES).map((name) => `<li><code>${escapeHtml(name)}</code></li>`);
  const rest = all.length - items.length;
  if (rest > 0) items.push(`<li>${escapeHtml(t('classMaterials.more', { count: rest.toLocaleString() }))}</li>`);
  return `<ul>${items.join('')}</ul>`;
}

const row = (label: string, value: string): string => `
    <div class="result-row">
      <span class="result-row-label">${escapeHtml(label)}</span>
      <span class="result-row-value">${escapeHtml(value)}</span>
    </div>`;

const note = (text: string): string => `<p class="class-materials-note">${escapeHtml(text)}</p>`;

const warning = (text: string): string => `<p class="class-materials-note text-warning">${escapeHtml(text)}</p>`;
