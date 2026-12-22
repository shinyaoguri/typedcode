/**
 * p5.js のスケッチの実行器 (#1295 / ADR-0706)。
 *
 * JS / TS と同じ sandbox の親側 (`SandboxRunner`。送り元・run の ID・形・出力の量の検査) を使い、違うのは次の 3 つ:
 * - runner のページは `/runner/p5/` (`p5RunnerDocument.ts`)
 * - iframe は隠さず、アプリが渡す描画の場所 (`SketchStage`) に置く
 * - 実行時間の上限を持たない (描画は終わらない)。終わるのは停止・未捕捉の例外・出力の上限・起動の失敗だけ
 */

import { runnerPageUrl } from '../../deliveryPaths.js';
import type { ExecutorConfig } from '../interfaces/ILanguageExecutor.js';
import { JavaScriptExecutor } from '../javascript/JavaScriptExecutor.js';
import {
  browserSandboxHost,
  SANDBOX_FRAME_ATTRIBUTE,
  SANDBOX_IFRAME_TOKENS,
  type SandboxHost,
  SandboxRunner,
} from '../sandbox/SandboxRunner.js';

/** 描画の iframe を置く場所。画面の組み立てはアプリが持つ (editor の `ui/components/DrawingPanel.ts`) */
export interface SketchStage {
  /** run の開始。iframe を画面の中に置いて見せる */
  mount(frame: HTMLIFrameElement): void;
  /** run の終わり (停止・例外・失敗のどれでも)。iframe を文書から取り除く */
  unmount(frame: HTMLIFrameElement): void;
}

function createRunnerFrame(url: string): HTMLIFrameElement {
  const iframe = document.createElement('iframe');
  iframe.setAttribute('sandbox', SANDBOX_IFRAME_TOKENS);
  iframe.setAttribute(SANDBOX_FRAME_ATTRIBUTE, '');
  iframe.src = url;
  return iframe;
}

/**
 * 同期の無限ループで固まった描画のプロセスを手放させる。Chromium は sandbox の iframe を親と別のプロセスで動かすが、固まった
 * プロセスは iframe を取り除いてもしばらく (実測で 5 秒を超え 20 秒まで) 残り、その間に作った同じ配信元の sandbox の iframe
 * (次の p5.js も、JS / TS・Python の runner も) がそこへ割り当てられて起動しない。取り除いた直後に同じ URL の iframe を
 * 作って捨てると、固まったプロセスもすぐ終わる (実測。about:blank では終わらない)
 */
function releaseRendererProcess(url: string): void {
  const iframe = createRunnerFrame(url);
  iframe.hidden = true;
  document.body.appendChild(iframe);
  iframe.remove();
}

/** iframe を `stage` に置く host */
export function sketchStageHost(stage: SketchStage): SandboxHost {
  return {
    ...browserSandboxHost,
    createFrame(url) {
      const iframe = createRunnerFrame(url);
      stage.mount(iframe);
      return {
        get contentWindow() {
          return iframe.contentWindow;
        },
        remove() {
          stage.unmount(iframe);
          releaseRendererProcess(url);
        },
      };
    },
  };
}

export class P5Executor extends JavaScriptExecutor {
  override readonly config: ExecutorConfig = {
    id: 'p5js',
    name: 'p5.js',
    fileExtension: '.js',
    monacoLanguage: 'javascript',
  };

  constructor(stage: SketchStage) {
    super(new SandboxRunner({ host: sketchStageHost(stage), pageUrl: runnerPageUrl('p5'), timeLimit: false }));
  }
}
