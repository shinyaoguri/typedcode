import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { createV1TestKeys, type V1TestKeys } from '../../../shared/src/__tests__/fixtures/typingProofV1Fixtures.js';
import { V2Recorder, examFixtureV2 } from '../../../shared/src/__tests__/fixtures/typingProofV2Fixtures.js';

/**
 * SEB (Safe Exam Browser) の記録を持つ typing-proof@2 の提出物と、SEB を指定した exam-package@2 を作る (#1053)。
 *
 * SEB の中で受けた記録 (`sebAttestation`) を作る側 (Workers と editor。#1052) がまだ無いので、editor からは作れない
 * (SEB の外で開いた記録は editor が作る = #1054。editor の実物の round-trip は seb-mode.spec.ts)。shared のテスト用の記録器
 * (`V2Recorder`) で、使い捨ての鍵で署名して作る。検証 Web と verify-cli には、その公開鍵だけを信頼させる
 * (どちらも配布物には無い、E2E の dev サーバと tsx の差し替えだけの口)。
 */

const SEB_URL = 'https://typedcode.dev/seb/w/exam/v2-exam?sebNonce=e2e';
const EXPECTED_CONFIG_KEY = 'a'.repeat(64);

/** proof に入れる SEB の記録。`none` は記録なし、`absent` は SEB の外で開いた記録 */
export type SebRecord = 'matching' | 'other-config-key' | 'absent' | 'none';

export interface SebSubmissions {
  packagePath: string;
  proofs: Record<SebRecord, string>;
  /** `runVerifyCli*` に渡す、使い捨ての鍵を信頼させる指定 */
  cliTrust: { examAuthorityKeys: true; examAuthorityKeysModule: string; checkpointKeysModule: string };
}

/** 検証 Web の dev サーバが配る鍵の一覧を、このページの間だけ使い捨ての公開鍵に差し替える (検証の worker の読み込みも含む) */
async function trustOnPage(page: Page, modules: Record<string, string>): Promise<void> {
  for (const [path, body] of Object.entries(modules)) {
    await page.route(`**/${path}*`, (route) => route.fulfill({ contentType: 'text/javascript', body }));
  }
}

async function recordProof(
  keys: V1TestKeys,
  exam: Awaited<ReturnType<typeof examFixtureV2>>['exam'],
  record: SebRecord
): Promise<unknown> {
  const recorder = new V2Recorder({ exam });
  recorder.language('c');
  if (record === 'absent') recorder.record({ type: 'sebAbsent', data: {} });
  if (record === 'matching' || record === 'other-config-key') {
    const configKey = record === 'matching' ? EXPECTED_CONFIG_KEY : 'b'.repeat(64);
    await recorder.attestSeb(keys.checkpoint, {
      url: SEB_URL,
      configKeyHash: createHash('sha256')
        .update(SEB_URL + configKey)
        .digest('hex'),
      // dev の鍵の一覧から読んだ鍵は、常に development になる (shared の checkpointKeys/index.ts)
      environment: 'development',
    });
  }
  recorder.type('int a;\n');
  return recorder.exportProof();
}

/** SEB の記録だけが違う 4 つの提出物と、それが束縛される問題パッケージを `outDir` に書き出し、鍵をページに信頼させる */
export async function writeSebSubmissions(page: Page, outDir: string): Promise<SebSubmissions> {
  mkdirSync(outDir, { recursive: true });
  const write = (name: string, body: string): string => {
    const path = join(outDir, name);
    writeFileSync(path, body);
    return path;
  };

  const keys = await createV1TestKeys();
  const checkpointKeys = `export const LOCAL_CHECKPOINT_PUBLIC_KEYS = [${JSON.stringify(keys.checkpointEntry)}];\n`;
  const authorityKeys = `export const LOCAL_EXAM_AUTHORITY_KEYS = [${JSON.stringify(keys.examAuthorityEntry)}];\n`;
  await trustOnPage(page, {
    'checkpoint-keys/local-keys-with-frozen.mjs': checkpointKeys,
    'exam-keys/authority-keys-with-frozen.mjs': authorityKeys,
  });

  const { file, exam } = await examFixtureV2(keys, { seb: { configKeys: [EXPECTED_CONFIG_KEY] } });
  const proofs = {} as Record<SebRecord, string>;
  for (const record of ['matching', 'other-config-key', 'absent', 'none'] as const) {
    proofs[record] = write(`${record}_proof.json`, JSON.stringify(await recordProof(keys, exam, record)));
  }
  return {
    packagePath: write('seb.exam-package.json', JSON.stringify(file)),
    proofs,
    cliTrust: {
      examAuthorityKeys: true,
      examAuthorityKeysModule: write('authority-keys.mjs', authorityKeys),
      checkpointKeysModule: write('checkpoint-keys.mjs', checkpointKeys),
    },
  };
}
