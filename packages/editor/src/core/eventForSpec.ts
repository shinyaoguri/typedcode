/**
 * 全タブに同じ形で配るイベントを、そのタブの記録の仕様の形にする (#1175)。
 *
 * 違うのは `environmentProbe` だけ。typing-proof@2 は、いつ確かめたか (`trigger`) と確かめられたか (`status`) を
 * 必ず持つ (system-spec §4.12。無いと記録の入口が拒む)。typing-proof@1 と legacy には、その 2 項目を落として今までの
 * 3 項目の形で渡す (#1143)。
 */

import type { EnvironmentProbeData, RecordEventInput, typingProofV2 } from '@typedcode/shared';
import type { TabProofSpec } from '../config/proofSpec.js';

type ProbeData = EnvironmentProbeData & Partial<Pick<typingProofV2.EnvironmentProbeDataV2, 'trigger' | 'status'>>;

export function eventForSpec(event: RecordEventInput, spec: TabProofSpec): RecordEventInput {
  if (event.type !== 'environmentProbe' || !event.data) return event;
  const { trigger = 'start', status = 'ok', ...probe } = event.data as ProbeData;
  switch (spec) {
    case 'legacy':
    case 'typing-proof@1':
      return { ...event, data: probe };
    case 'typing-proof@2': {
      const data: typingProofV2.EnvironmentProbeDataV2 = {
        webdriver: probe.webdriver,
        automationGlobals: probe.automationGlobals,
        editorAssist: probe.editorAssist ?? null,
        trigger,
        status,
      };
      return { ...event, data };
    }
  }
}
