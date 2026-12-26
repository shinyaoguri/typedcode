/** シークバーのテストが渡す再生 (TabController.renderCharts と同じく `allowPartial` で開く。#812) */

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { StoredEvent } from '@typedcode/shared';
import { openReplay, type ProofReplay } from '@typedcode/verifier/replay';

const FROZEN_DIR = join(
  dirname(fileURLToPath(import.meta.url)),
  '../../../../../shared/src/__tests__/fixtures/frozen-proofs'
);

export interface FrozenProof extends Record<string, unknown> {
  content: string;
  proof: { events: StoredEvent[] };
}

/** shared の凍結 proof を読む (呼ぶたびに新しい object) */
export function frozenProof(name: string): FrozenProof {
  return JSON.parse(readFileSync(join(FROZEN_DIR, `${name}.proof.json`), 'utf-8')) as FrozenProof;
}

function open(proof: unknown): ProofReplay {
  const opened = openReplay(proof, { allowPartial: true });
  if (opened.status !== 'opened') throw new Error(`the events of the test are not readable: ${opened.code}`);
  return opened.replay;
}

/** `events` と `content` を持つ、対応している仕様の proof の再生 (hash は合わないが、再生は見ない) */
export function replayOf(events: StoredEvent[], content: string): ProofReplay {
  const envelope = frozenProof('typing-proof-2/casual');
  return open({ ...envelope, content, proof: { ...envelope.proof, events } });
}

/** 対応していない版の proof の再生 */
export function unsupportedReplayOf(events: StoredEvent[], content: string): ProofReplay {
  return open({ version: '1.1.0', content, proof: { events: events.map((event) => ({ ...event, posw: {} })) } });
}
