/**
 * 下のパネルの「画面の記録」に並べる画像 (`#screen-records`。#1442)。小さい画像と時刻を撮影の順に並べ、選ぶと `onSelect` に渡す
 * (拡大表示と再生の位置は受け手が動かす)。
 *
 * 画像の持ち主は表示中のタブの `screenshots` で、URL は `screenshotImageUrl` が画像ごとに 1 つ作る (解放は VerifyTabManager)。
 * 確かめられなかった画像を、確かめた画像と同じに見せない: 状態を必ず言葉で添える。区分と重さは統合グラフの点と検査の行と同じ。
 * 状態契約 (`.screen-record[data-state]`) は `docs/state-contract.md`。
 */

import { captureTypeLabel } from '../charts/screenshotDatasets.js';
import { t } from '../i18n/index.js';
import { screenshotImageUrl } from '../services/screenshotImageUrl.js';
import type { VerifyScreenshot } from '../types.js';
import { elapsedText } from './elapsedText.js';

export type ScreenRecordState = 'verified' | 'missing' | 'mismatch' | 'unverified';

/** 画像 1 枚の状態。`mismatch` = 書いたときの記録と合わない、`unverified` = 理由が分からないが確かめられていない */
export function screenRecordState({ verified, missing, tampered }: VerifyScreenshot): ScreenRecordState {
  if (missing) return 'missing';
  if (tampered) return 'mismatch';
  return verified ? 'verified' : 'unverified';
}

const STATE_TEXT: Record<ScreenRecordState, string> = {
  verified: 'screens.verified',
  missing: 'screens.missing',
  mismatch: 'screens.mismatch',
  unverified: 'screens.unverified',
};

export class ScreenRecords {
  /** 画像を選んだとき */
  onSelect?: (screenshot: VerifyScreenshot) => void;

  private readonly container = document.getElementById('screen-records')!;
  private readonly count = document.getElementById('screen-records-count')!;

  /**
   * `undefined` (提出物を読んでいない) と空の配列は、どちらも「画像はありません」。検査したかどうかは検査の行が言う。
   * `evaluated` が false (検査していない答案) なら、照合の相手の記録を確かめていないので、画像はどれも「確かめていない」とする
   */
  render(screenshots: readonly VerifyScreenshot[] | undefined, evaluated = true): void {
    const shots = screenshots ?? [];
    this.count.hidden = shots.length === 0;
    this.count.textContent = String(shots.length);
    if (shots.length === 0) {
      const none = document.createElement('p');
      none.className = 'panel-note';
      none.textContent = t('screens.none');
      this.container.replaceChildren(none);
      return;
    }
    const list = document.createElement('ul');
    list.className = 'screen-record-list';
    list.append(...shots.map((shot) => this.item(shot, evaluated)));
    this.container.replaceChildren(list);
  }

  private item(shot: VerifyScreenshot, evaluated: boolean): HTMLElement {
    const state = evaluated || shot.missing ? screenRecordState(shot) : 'unverified';
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'screen-record';
    button.dataset.state = state;
    button.append(
      this.thumbnail(shot),
      text('screen-record-time', elapsedText(shot.timestamp)),
      ' ',
      text('screen-record-type', captureTypeLabel(shot.captureType)),
      ' ',
      text('screen-record-state', t(STATE_TEXT[state]))
    );
    button.addEventListener('click', () => this.onSelect?.(shot));
    const row = document.createElement('li');
    row.append(button);
    return row;
  }

  private thumbnail(shot: VerifyScreenshot): HTMLElement {
    const frame = text('screen-record-thumb', '');
    const url = screenshotImageUrl(shot);
    if (url) {
      const image = document.createElement('img');
      image.alt = '';
      image.loading = 'lazy';
      image.decoding = 'async';
      image.src = url;
      frame.append(image);
    }
    return frame;
  }
}

function text(className: string, content: string): HTMLElement {
  const el = document.createElement('span');
  el.className = className;
  el.textContent = content;
  return el;
}
