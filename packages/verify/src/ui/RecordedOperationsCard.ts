/**
 * RecordedOperationsCard - typing-proof@2 で増えた記録 (編集の原因・検索と置換・撮影の失敗・実行環境の確認) と、答案の文字の
 * 由来 (入れた文字の累計と、残った文字) の表示カード (#1145・#1146)
 *
 * 値は shared の `summarizeRecordedOperations` のものだけで、ここで数え直さない (verify-cli と同じ値になる)。中立な記述で、
 * 総合判定には効かない。「この版では記録しない」「記録が無い」「不明」「検査を通らなかった」を別の言葉で出す
 * (ADR-0068 の決定 3)。
 *
 * 検索語と置換の文字列は利用者が入れた値なので、`escapeHtml` を通して文字として出す。数と識別子以外の proof の値は属性に入れない。
 * 状態契約 (`#card-recorded-operations[data-state]` と中の `data-*`) は `docs/state-contract.md`。
 */

import {
  escapeHtml,
  TYPING_ASSIST_ITEMS,
  type AvailableRecordedOperations,
  type CharacterCount,
  type CharacterOriginCounts,
  type RecordedEditCount,
  type RecordedOperations,
  type RecordedReplacement,
  type RecordedSearch,
  type RecordedText,
} from '@typedcode/shared';
import { t } from '../i18n/index.js';
import { formatDuration } from './formatDuration.js';

type TextSource = RecordedSearch['querySource'];
type BadgeStatus = 'warning' | 'error' | 'pending';

export class RecordedOperationsCard {
  hide(): void {
    const card = document.getElementById('card-recorded-operations');
    if (!card) return;
    card.style.display = 'none';
    delete card.dataset.state;
    card.querySelector('#recorded-operations-content')?.replaceChildren();
  }

  render(operations: RecordedOperations): void {
    const card = document.getElementById('card-recorded-operations');
    const content = card?.querySelector('#recorded-operations-content');
    if (!card || !content) return;
    card.style.display = '';
    card.dataset.state = operations.status;
    this.renderStatus(card, operations);
    content.innerHTML =
      operations.status === 'available'
        ? this.renderAvailable(operations)
        : `<p class="recorded-operations-note">${escapeHtml(
            t(
              operations.status === 'chain-check-failed'
                ? 'operations.chainCheckFailed'
                : 'operations.notRecordedBySpec'
            )
          )}</p>`;
    for (const button of content.querySelectorAll<HTMLButtonElement>('.process-moment-jump')) {
      button.addEventListener('click', () => {
        const eventIndex = Number(button.dataset.eventIndex);
        document.dispatchEvent(new CustomEvent('verify:seek-to-event', { detail: { eventIndex } }));
      });
    }
  }

  private renderStatus(card: HTMLElement, operations: RecordedOperations): void {
    const [status, text] = badgeOf(operations);
    const icon = card.querySelector('#recorded-operations-icon');
    if (icon) icon.className = `result-card-icon ${status}`;
    const badge = card.querySelector('#recorded-operations-badge');
    if (!badge) return;
    badge.className = `result-card-badge ${status}`;
    badge.textContent = text;
  }

  private renderAvailable(operations: AvailableRecordedOperations): string {
    const { editCauses, replacementSources, findReplace, unrecordedReplacements } = operations;
    const causes = editCauses.map((cause) =>
      stat(t(`operations.kinds.${cause.kind}`), cause, `data-edit-kind="${cause.kind}"`)
    );
    const sources = replacementSources.map((entry) =>
      stat(sourceLabel(entry.source), entry, `data-replacement-source="${entry.source}"`)
    );
    const items = [...findReplace.map(findReplaceItem), ...unrecordedReplacements.map(unrecordedItem)];
    return [
      title('operations.characterOrigins'),
      characterOrigins(operations.characterOrigins),
      title('operations.editCauses'),
      causes.length > 0 ? `<div class="process-stats">${causes.join('')}</div>` : noRecord(),
      sources.length > 0
        ? `${title('operations.replacementSources')}<div class="process-stats">${sources.join('')}</div>`
        : '',
      title('operations.findReplace'),
      items.length > 0 ? `<ul class="process-moment-list">${items.join('')}</ul>` : noRecord(),
      title('operations.others'),
      screenshotFailuresRow(operations.screenshotFailures),
      environmentProbeRow(operations.lastEnvironmentProbe),
      typingAssistRow(operations.typingAssist),
    ].join('');
  }
}

/**
 * バッジの色と文言。件数は記録の量で、検査に通ったことではないので中立色にする (#1442)。記録の欠けは、ほかのカードの欠け
 * (撮影・共有の中断) と同じ色にする
 */
function badgeOf(operations: RecordedOperations): [BadgeStatus, string] {
  if (operations.status === 'not-recorded-by-spec') return ['pending', t('operations.badgeNotRecorded')];
  if (operations.status === 'chain-check-failed') return ['error', t('operations.badgeNotShown')];
  const gaps = operations.unrecordedReplacements.length;
  if (gaps > 0) return ['warning', t('operations.badgeGaps', { count: gaps })];
  const edits = operations.editCauses.reduce((sum, cause) => sum + cause.edits, 0);
  return ['pending', edits > 0 ? editsText(edits) : t('operations.noRecord')];
}

const title = (key: string): string => `<div class="process-moments-title">${escapeHtml(t(key))}</div>`;

const note = (key: string): string => `<p class="recorded-operations-note">${escapeHtml(t(key))}</p>`;

const noRecord = (): string => note('operations.noRecord');

const editsText = (edits: number): string => t('operations.edits', { count: edits.toLocaleString() });

const sourceLabel = (source: TextSource): string => t(`operations.sources.${source}`);

function stat(label: string, { edits, insertedChars }: RecordedEditCount, attributes: string): string {
  return `
    <div class="process-stat" ${attributes} data-edits="${edits}" data-chars="${insertedChars}">
      <span class="process-stat-label">${escapeHtml(label)}</span>
      <span class="process-stat-value">${escapeHtml(
        `${editsText(edits)} / ${t('operations.insertedChars', { count: insertedChars.toLocaleString() })}`
      )}</span>
    </div>`;
}

const originCount = ({ inserted, remaining }: CharacterCount): string =>
  t('operations.originCount', { inserted: inserted.toLocaleString(), remaining: remaining.toLocaleString() });

const originData = ({ inserted, remaining }: CharacterCount): string =>
  `data-inserted="${inserted}" data-remaining="${remaining}"`;

/** 答案の文字の由来。数えられなかったとき (null) は、0 文字と読めないように理由を出す */
function characterOrigins(counts: CharacterOriginCounts | null): string {
  if (!counts)
    return `<div id="recorded-character-origins" data-state="not-counted">${note('operations.originsNotCounted')}</div>`;
  const { total, origins, internalCopySources } = counts;
  const copySources = (['external', 'unknown'] as const)
    .filter((source) => source === 'external' || internalCopySources.unknown.inserted > 0)
    .map((source) => {
      const label = t(`operations.copySources.${source}`);
      return `<span class="character-origin-source" data-copy-source="${source}" ${originData(internalCopySources[source])}>${escapeHtml(
        `${label} ${originCount(internalCopySources[source])}`
      )}</span>`;
    })
    .join('');
  const stats = [{ origin: 'total' as const, ...total }, ...origins].map(
    (entry) => `
    <div class="process-stat" data-origin="${entry.origin}" ${originData(entry)}>
      <span class="process-stat-label">${escapeHtml(t(`operations.origins.${entry.origin}`))}</span>
      <span class="process-stat-value">${escapeHtml(originCount(entry))}</span>
      ${entry.origin === 'internalCopy' ? copySources : ''}
    </div>`
  );
  return `<div id="recorded-character-origins" data-state="counted">${
    origins.length > 0
      ? `<div class="process-stats character-origins">${stats.join('')}</div>${note('operations.originsNote')}`
      : noRecord()
  }</div>`;
}

/** 検索語・置換の文字列と出どころ。空文字列と、先頭しか記録していない文字列は、そうと分かるように出す */
function recordedText({ text, length, truncated }: RecordedText, source: TextSource): string {
  const notes = [
    sourceLabel(source),
    truncated && t('operations.truncated', { recorded: text.length.toLocaleString(), length: length.toLocaleString() }),
  ].filter((note) => note !== false);
  const value =
    length > 0 ? `<code class="recorded-text">${escapeHtml(text)}</code>` : escapeHtml(t('operations.empty'));
  return `${value} <span class="process-moment-value">(${escapeHtml(notes.join(' / '))})</span>`;
}

function jumpButton(eventIndex: number): string {
  return `<button type="button" class="process-moment-jump" data-event-index="${eventIndex}">#${eventIndex}</button>`;
}

function findReplaceItem(entry: RecordedSearch | RecordedReplacement): string {
  const isReplace = entry.action === 'replace';
  const matches = isReplace
    ? entry.matchCount === null
      ? t('operations.matchCountUnknown')
      : t('operations.matchCount', { count: entry.matchCount.toLocaleString() })
    : false;
  const details = [
    matches,
    entry.regex && t('operations.optionRegex'),
    entry.matchCase && t('operations.optionMatchCase'),
    entry.wholeWord && t('operations.optionWholeWord'),
    isReplace && entry.preserveCase && t('operations.optionPreserveCase'),
  ].filter((detail) => detail !== false);
  const replacementAttributes = isReplace
    ? ` data-replacement-source="${entry.replacementSource}" data-match-count="${entry.matchCount ?? 'unknown'}"`
    : '';
  return `
    <li class="process-moment recorded-operation" data-action="${entry.action}" data-event-index="${entry.eventIndex}"
      data-query-source="${entry.querySource}" data-truncated="${entry.query.truncated || (isReplace && entry.replacement.truncated)}"${replacementAttributes}>
      <span class="process-moment-kind">${escapeHtml(t(`operations.action.${entry.action}`))}</span>
      <span class="recorded-operation-body">
        ${recordedText(entry.query, entry.querySource)}
        ${isReplace ? `<span aria-hidden="true">→</span> ${recordedText(entry.replacement, entry.replacementSource)}` : ''}
        <span class="process-moment-value">${escapeHtml(details.join(' / '))}</span>
      </span>
      ${jumpButton(entry.eventIndex)}
    </li>`;
}

/** 何を何に置き換えたかの記録が無い置換 (記録の欠け。検証器の突き合わせが見つけたもの) */
function unrecordedItem({ eventIndexes }: { eventIndexes: number[] }): string {
  const eventIndex = eventIndexes[0]!;
  return `
    <li class="process-moment recorded-operation" data-action="unrecorded" data-event-index="${eventIndex}" data-edits="${eventIndexes.length}">
      <span class="process-moment-kind">${escapeHtml(t('operations.action.replace'))}</span>
      <span class="recorded-operation-body">${escapeHtml(t('operations.unrecorded', { count: eventIndexes.length }))}</span>
      ${jumpButton(eventIndex)}
    </li>`;
}

function row(labelKey: string, value: string, attributes: string): string {
  return `
    <div class="result-row" ${attributes}>
      <span class="result-row-label">${escapeHtml(t(labelKey))}</span>
      <span class="result-row-value">${escapeHtml(value)}</span>
    </div>`;
}

function screenshotFailuresRow({ count, reasons }: AvailableRecordedOperations['screenshotFailures']): string {
  const byReason = reasons.map((r) => `${t(`operations.failureReasons.${r.reason}`)} ${r.count}`).join(' / ');
  const value = count > 0 ? `${t('operations.times', { count })} (${byReason})` : t('operations.noRecord');
  return row('operations.screenshotFailures', value, `id="recorded-screenshot-failures" data-count="${count}"`);
}

function environmentProbeRow(probe: AvailableRecordedOperations['lastEnvironmentProbe']): string {
  if (!probe) {
    return row('operations.lastProbe', t('operations.noRecord'), 'id="recorded-last-probe" data-status="none"');
  }
  const value = [
    t('operations.sinceStart', { time: formatDuration(probe.elapsedMs) }),
    t(`operations.probeTriggers.${probe.trigger}`),
    t(`operations.probeStatuses.${probe.status}`),
  ].join(' / ');
  return row(
    'operations.lastProbe',
    value,
    `id="recorded-last-probe" data-status="${probe.status}" data-trigger="${probe.trigger}" data-event-index="${probe.eventIndex}"`
  );
}

/** 入力の補助の宣言 (#1315)。属性には項目ごとの状態を出す */
function typingAssistRow(assist: AvailableRecordedOperations['typingAssist']): string {
  if (!assist) {
    return row('operations.typingAssist', t('operations.noRecord'), 'id="recorded-typing-assist" data-state="none"');
  }
  const value = TYPING_ASSIST_ITEMS.map(
    (item) => `${t(`operations.assistItems.${item}`)}: ${t(`operations.assistStates.${assist[item]}`)}`
  ).join(' / ');
  const states = TYPING_ASSIST_ITEMS.map((item) => `data-${item}="${assist[item]}"`).join(' ');
  return row('operations.typingAssist', value, `id="recorded-typing-assist" data-state="recorded" ${states}`);
}
