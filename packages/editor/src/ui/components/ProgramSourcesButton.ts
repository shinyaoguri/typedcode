/**
 * ProgramSourcesButton - ターミナルの見出しの「ソース」ボタン (#713 / ADR-0066)
 *
 * アクティブなタブ (入口) と一緒にコンパイルするほかの C のタブの数を出し、押すとそれを選ぶダイアログ
 * (`ProgramSourcesDialog`) を開く。`index.html` では `hidden` で、自由利用 (`ModeCapabilities.programSources`) のときだけ
 * `app/codeExecution.ts` がこれを作って出す。入口になれるのは C のタブで名前が `.h` でないものだけで、それ以外 (C 以外の言語・C の
 * ヘッダ・タブなし) では押せず、title で理由を出す (C 以外と `.h` で文言を分ける)。
 *
 * 数は保存した ID のうち、今あって言語が C のタブの数 (入口を含まない。実行で渡すファイルと同じ
 * `selectedProgramSourceTabs` で数える)。入口になれないタブ (C 以外・`.h`) では、保存した選択が残っていても実行は
 * 単一ファイルなので (`resolveProgramSources`) 0 にする。ほかのタブの改名・言語の変更・閉じる・作るでも変わりうるので、
 * タブの切替 (`handleTabChange`)・タブの更新の通知 (`setOnTabUpdate`)・言語の選択・全タブを閉じたときに `refresh()` を呼ぶ。
 *
 * 状態契約 (packages/editor/docs/state-contract.md): `#program-sources-btn` の `data-program-sources-count` と
 * `data-program-sources-supported` (`true` / `false`)。
 */

import { supportsProgramSources } from '@typedcode/code-runtime/execution';
import { isCHeaderFilename } from '@typedcode/shared';
import { isProgramSourceEntry, selectedProgramSourceTabs } from '../../execution/programSources.js';
import { t } from '../../i18n/index.js';
import { ProgramSourcesStore } from '../../services/ProgramSourcesStore.js';
import { tabFullFilename } from '../tabs/TabUIController.js';
import { showProgramSourcesDialog } from './ProgramSourcesDialog.js';

export interface ProgramSourcesTab {
  id: string;
  filename: string;
  language: string;
}

export interface ProgramSourcesButtonDeps {
  /** 今のアクティブなタブ (無ければ null) */
  getActiveTab: () => ProgramSourcesTab | null;
  /** 全部のファイルのタブ (並び順。閉じたファイルも入る = ADR-1311) */
  getAllTabs: () => readonly ProgramSourcesTab[];
}

/** 入口にならないときの理由。`null` は入口になれる */
type UnsupportedReason = 'language' | 'header' | null;

/** 入口になれるかは実行 (`resolveProgramSources`) と同じ `isProgramSourceEntry` で決める */
function unsupportedReason(tab: ProgramSourcesTab | null): UnsupportedReason {
  if (tab && isProgramSourceEntry(tab)) return null;
  return tab && isCHeaderFilename(tab.filename, tab.language) ? 'header' : 'language';
}

export class ProgramSourcesButton {
  constructor(
    private readonly button: HTMLButtonElement,
    private readonly deps: ProgramSourcesButtonDeps
  ) {
    button.addEventListener('click', () => void this.open());
    this.refresh();
    button.hidden = false;
  }

  /** アクティブなタブに合わせて、数・押せるか・title を直す */
  refresh(): void {
    const tab = this.deps.getActiveTab();
    const reason = unsupportedReason(tab);
    // 入口になれないタブは、選択が残っていても実行に使わないので数えない
    const count = tab && reason === null ? this.selectedTabs(tab).length : 0;
    this.button.dataset.programSourcesCount = String(count);
    this.button.dataset.programSourcesSupported = String(reason === null);
    this.button.disabled = reason !== null;
    this.button.title =
      reason === null
        ? t('programSources.buttonTitle')
        : reason === 'header'
          ? t('programSources.headerTitle')
          : t('programSources.unsupportedTitle');
    const countEl = this.button.querySelector<HTMLElement>('[data-role="count"]');
    if (countEl) countEl.textContent = String(count);
  }

  /** アクティブなタブ (入口) のダイアログを開く。保存する入口は開いた時点のタブ (開いている間に切り替わっても) */
  async open(): Promise<void> {
    const tab = this.deps.getActiveTab();
    if (!tab || unsupportedReason(tab) !== null) return;
    const candidates = this.deps
      .getAllTabs()
      .filter((other) => other.id !== tab.id && supportsProgramSources(other.language))
      .map((other) => ({ id: other.id, name: tabFullFilename(other) }));
    await showProgramSourcesDialog({
      entry: { id: tab.id, name: tabFullFilename(tab) },
      candidates,
      selected: ProgramSourcesStore.get(tab.id),
      save: (ids) => {
        const saved = ProgramSourcesStore.set(tab.id, ids);
        this.refresh();
        return saved;
      },
    });
  }

  /** 入口のタブに選んであるタブのうち、今あって C のもの */
  private selectedTabs(tab: ProgramSourcesTab): ProgramSourcesTab[] {
    const byId = new Map(this.deps.getAllTabs().map((other) => [other.id, other]));
    return selectedProgramSourceTabs(tab.id, ProgramSourcesStore.get(tab.id), (id) => byId.get(id));
  }
}
