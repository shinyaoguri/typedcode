/**
 * RunArgsButton - ターミナルの見出しの「引数」ボタン (#712)
 *
 * アクティブなタブのプログラムの引数の数を出し、押すとそのタブの引数を編集するダイアログ (`RunArgsDialog`) を開く。
 * 引数を渡せない言語 (C / C++ 以外) のタブでは押せず、title で理由を出す。保存してある引数は言語を変えても消さない
 * (C に戻すとまた使える)。タブの切替・言語の変更のたびに `refresh()` を呼ぶ (main.ts の `handleTabChange` と
 * 言語の選択の `change`)。
 *
 * 状態契約 (packages/editor/docs/state-contract.md): `#run-args-btn` の `data-run-args-count` (アクティブなタブの
 * 保存済みの引数の数。タブが無ければ `0`) と `data-run-args-supported` (`true` / `false`)。
 */

import { supportsProgramArgs } from '@typedcode/code-runtime/execution';
import { t } from '../../i18n/index.js';
import { RunArgsStore } from '../../services/RunArgsStore.js';
import { showRunArgsDialog } from './RunArgsDialog.js';

export interface RunArgsTab {
  id: string;
  language: string;
}

export interface RunArgsButtonDeps {
  /** 今のアクティブなタブ (無ければ null) */
  getActiveTab: () => RunArgsTab | null;
}

export class RunArgsButton {
  constructor(
    private readonly button: HTMLButtonElement,
    private readonly deps: RunArgsButtonDeps
  ) {
    button.addEventListener('click', () => void this.open());
    this.refresh();
  }

  /** アクティブなタブに合わせて、数・押せるか・title を直す */
  refresh(): void {
    const tab = this.deps.getActiveTab();
    const count = tab ? RunArgsStore.get(tab.id).length : 0;
    const supported = tab ? supportsProgramArgs(tab.language) : false;
    this.button.dataset.runArgsCount = String(count);
    this.button.dataset.runArgsSupported = String(supported);
    this.button.disabled = !supported;
    this.button.title = supported ? t('runArgs.buttonTitle') : t('runArgs.unsupportedTitle');
    const countEl = this.button.querySelector<HTMLElement>('[data-role="count"]');
    if (countEl) countEl.textContent = String(count);
  }

  /** アクティブなタブの引数のダイアログを開く。保存したタブは開いた時点のタブ (開いている間に切り替わっても) */
  async open(): Promise<void> {
    const tab = this.deps.getActiveTab();
    if (!tab || !supportsProgramArgs(tab.language)) return;
    await showRunArgsDialog({
      initial: RunArgsStore.get(tab.id),
      save: (args) => {
        const saved = RunArgsStore.set(tab.id, args);
        this.refresh();
        return saved;
      },
    });
  }
}
