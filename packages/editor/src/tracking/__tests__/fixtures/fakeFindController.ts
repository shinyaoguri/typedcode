/**
 * Monaco の検索の窓 (`editor.contrib.findController`) の偽物 (#1143)。
 *
 * 形は monaco-editor 0.57 の findController.js / findState.js に合わせる: 状態は `getState()` の object が持ち、変わった
 * ときに `onFindReplaceStateChange` を同期で呼ぶ。検索語を使うメソッドは prototype にあり、窓が開いていれば true を返す。
 * 今の Monaco がこの形であることは `packages/e2e/tests/find-replace-recording.spec.ts` が見る。
 */

export interface FakeFindState {
  searchString: string;
  replaceString: string;
  isRegex: boolean;
  matchCase: boolean;
  wholeWord: boolean;
  preserveCase: boolean;
  isRevealed: boolean;
  matchesCount: number;
}

type StateListener = () => void;

class FakeState implements FakeFindState {
  searchString = '';
  replaceString = '';
  isRegex = false;
  matchCase = false;
  wholeWord = false;
  preserveCase = false;
  isRevealed = false;
  matchesCount = 0;
  private readonly listeners = new Set<StateListener>();

  onFindReplaceStateChange(listener: StateListener): { dispose: () => void } {
    this.listeners.add(listener);
    return { dispose: () => this.listeners.delete(listener) };
  }

  change(values: Partial<FakeFindState>): void {
    Object.assign(this, values);
    for (const listener of [...this.listeners]) listener();
  }

  get listenerCount(): number {
    return this.listeners.size;
  }
}

export class FakeFindController {
  readonly state = new FakeState();
  /** 「置換」「すべて置換」が起こす編集 (コードの変更イベントの代わり) */
  onReplace: (kind: 'replace' | 'replaceAll') => void = () => {};

  getState(): FakeState {
    return this.state;
  }
  moveToNextMatch(): boolean {
    return this.state.isRevealed;
  }
  moveToPrevMatch(): boolean {
    return this.state.isRevealed;
  }
  goToMatch(_index: number): boolean {
    return this.state.isRevealed;
  }
  selectAllMatches(): boolean {
    return this.state.isRevealed;
  }
  replace(): boolean {
    if (this.state.isRevealed && this.state.matchesCount > 0) this.onReplace('replace');
    return this.state.isRevealed;
  }
  replaceAll(): boolean {
    if (this.state.isRevealed && this.state.matchesCount > 0) this.onReplace('replaceAll');
    return this.state.isRevealed;
  }
}
