/**
 * EnvironmentTracker - 環境/自動化プローブ (ADR-0007 Tier 0 B 群)
 *
 * `navigator.webdriver` と自動化由来のグローバル痕跡を、起動時・タブへの復帰時・タブの作成時に確かめる。
 * リスナーは持たない (attach/detach は no-op。いつ確かめるかは呼び出し側が決める)。両モード共通で記録する
 * (ADR-0007 は捕捉を両モード同一とする)。fingerprint が既に持つ環境値は重複させない。
 *
 * 出すイベントは typing-proof@2 の形 (いつ確かめたか `trigger` と、確かめられたか `status` を持つ。#1143)。
 * ほかの仕様のタブへは、`core/eventForSpec.ts` が今までどおりの 3 項目にして渡す。
 */

import type { EditorAssistDeclaration, typingProofV2 } from '@typedcode/shared';
import { t } from '../i18n/index.js';
import { BaseTracker } from './BaseTracker.js';

/** 環境を確かめるきっかけ。定期の確認 (`periodic`) はまだ無い (#1025) */
export type EnvironmentProbeTrigger = Exclude<typingProofV2.ProbeTriggerV2, 'periodic'>;

export interface EnvironmentTrackerEvent {
  type: 'environmentProbe';
  data: typingProofV2.EnvironmentProbeDataV2;
  description: string;
}

export type EnvironmentTrackerCallback = (event: EnvironmentTrackerEvent, isInitial: boolean) => void;

/** 既知の自動化由来グローバル名 (存在すれば自動化ブラウザの痕跡)。 */
const AUTOMATION_GLOBAL_HINTS = [
  '__playwright',
  '__puppeteer',
  '__pw_manual',
  '__nightmare',
  '_phantom',
  'phantom',
  'callPhantom',
  'domAutomation',
  'domAutomationController',
  '__selenium_unwrapped',
  '__webdriver_evaluate',
  '__driver_evaluate',
  '__webdriver_script_fn',
  '_Selenium_IDE_Recorder',
] as const;

export class EnvironmentTracker extends BaseTracker<EnvironmentTrackerEvent, EnvironmentTrackerCallback> {
  private assistDeclarationProvider: (() => EditorAssistDeclaration) | null = null;

  /**
   * editor-assist 宣言のプロバイダを設定する (ADR-0019)。
   * `recordInitial()` より前に呼ぶこと。未設定は editorAssist: null、取得失敗は加えて `status: 'failed'` で記録する。
   */
  setAssistDeclarationProvider(provider: () => EditorAssistDeclaration): void {
    this.assistDeclarationProvider = provider;
  }

  protected attachListeners(): void {
    // 呼ばれたときに確かめるだけなのでリスナーは無い
  }

  protected detachListeners(): void {
    // 呼ばれたときに確かめるだけなのでリスナーは無い
  }

  /** 起動時に環境/自動化シグナルを記録する。`resume` は、前の記録を再開した起動 */
  recordInitial(trigger: 'start' | 'resume' = 'start'): void {
    this.callback?.(this.probe(trigger), true);
  }

  /** タブへ戻ったときに確かめ直して記録する */
  recordVisible(): void {
    this.callback?.(this.probe('visible'), false);
  }

  /** いまの環境を確かめて、記録するイベントを作る (記録はしない) */
  probe(trigger: EnvironmentProbeTrigger): EnvironmentTrackerEvent {
    const data: typingProofV2.EnvironmentProbeDataV2 = {
      webdriver: null,
      automationGlobals: [],
      editorAssist: null,
      trigger,
      status: 'ok',
    };
    // 取れなかった項目は値を捏造せず空のまま残し、確かめられなかったことを status に書く。取れた項目は捨てない
    const attempt = (read: () => void): void => {
      try {
        read();
      } catch (error) {
        data.status = 'failed';
        console.error('[EnvironmentTracker] Probe failed:', error);
      }
    };
    attempt(() => {
      data.webdriver = typeof navigator.webdriver === 'boolean' ? navigator.webdriver : null;
    });
    attempt(() => {
      data.automationGlobals = findAutomationGlobals();
    });
    attempt(() => {
      data.editorAssist = this.assistDeclarationProvider?.() ?? null;
    });
    return {
      type: 'environmentProbe',
      data,
      description: t('events.environmentProbe', { webdriver: String(data.webdriver) }),
    };
  }
}

function findAutomationGlobals(): string[] {
  const w = window as unknown as Record<string, unknown>;
  const known = AUTOMATION_GLOBAL_HINTS.filter((name) => name in w);
  const chromeDriver = Object.keys(w).filter((key) => key.startsWith('cdc_') || key.startsWith('$cdc_'));
  return [...known, ...chromeDriver];
}
