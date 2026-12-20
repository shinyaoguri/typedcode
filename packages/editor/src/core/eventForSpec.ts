/**
 * 全タブに同じ形で配るイベントを、そのタブの記録の仕様の形にする (#1175)。
 *
 * 違うのは `environmentProbe` だけ。typing-proof@2 は、いつ確かめたか (`trigger`) と確かめられたか (`status`) を
 * 必ず持つ (system-spec §4.12。無いと記録の入口が拒む)。いまの記録は起動時の 1 回だけで、確かめられた値しか
 * 流れないので、どちらも決まった値になる。後から作ったタブへ流し直すもの (#405) も、起動時に確かめた値のまま。
 * typing-proof@1 と legacy の形は変えない (起動の後の再確認は #1143)。
 */

import type { EnvironmentProbeData, RecordEventInput, typingProofV2 } from '@typedcode/shared';
import type { TabProofSpec } from '../config/proofSpec.js';

export function eventForSpec(event: RecordEventInput, spec: TabProofSpec): RecordEventInput {
  if (event.type !== 'environmentProbe') return event;
  switch (spec) {
    case 'legacy':
    case 'typing-proof@1':
      return event;
    case 'typing-proof@2': {
      const probe = event.data as EnvironmentProbeData;
      const data: typingProofV2.EnvironmentProbeDataV2 = {
        webdriver: probe.webdriver,
        automationGlobals: probe.automationGlobals,
        editorAssist: probe.editorAssist ?? null,
        trigger: 'start',
        status: 'ok',
      };
      return { ...event, data };
    }
  }
}
