import { readFileSync } from 'node:fs';
import { test, expect } from '@playwright/test';
import JSZip from 'jszip';
import { isProofExportFilename } from '@typedcode/shared';
import { EditorApp, claimsRootAnchor, readZipEntryText } from './helpers/app.js';
import type { ProofCheckpoint } from './helpers/app.js';
import { runVerifyCliWithVerdicts } from './helpers/verifyCli.js';

/**
 * #935 / #937 / #1386: 既定が新しい仕様になる前に作られた legacy のタブは、同じ仕様で記録を続ける (#916 の決定 3)。
 *
 * dev の上書き (`?tcProofSpec=legacy`) で作ったタブを、上書きの無い editor で復元すると legacy のまま記録を続け、新しく作る
 * タブは typing-proof@2 になる。1 つの ZIP に両方の proof が混ざり、どちらも verify-cli で通り、README は両方の仕様を
 * 書き分ける。
 *
 * - verify-cli は full で流し、PoSW を再計算したことを integrity が proven であることで確かめる (fast は partial。
 *   ADR-0031 / #1076)。editor が記録した PoSW の完全検証の positive control はこの 1 本 (不変条件 4)
 * - editor は legacy の token を取らない (#963): 上書きで作った legacy のタブも session/start を呼ばず、root 未アンカー・
 *   署名 cp 無しで記録する。editor が送る session/start の body は常に `proofSpec: "typing-proof@2"` を持つ
 */

test('切り替えより前の legacy のタブは、上書きの無い editor で復元しても legacy のまま続き、新しいタブは typing-proof@2 になり、混ざった ZIP がどちらも verify-cli で通る', async ({
  page,
}) => {
  // editor が送る session/start の body を全部記録する (#963: `proofSpec` を省略した要求を 1 件も出さない)
  const sessionStartBodies: Array<Record<string, unknown>> = [];
  page.on('request', (request) => {
    if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/session/start') {
      sessionStartBodies.push((request.postDataJSON() ?? {}) as Record<string, unknown>);
    }
  });
  const app = new EditorApp(page);
  // 切り替えより前の editor の代わりに、dev の上書きで legacy のタブを作る (URL のクエリだけ。localStorage には残さない)
  await page.goto('/casual?tcProofSpec=legacy');
  await app.waitReady();
  expect((await app.snapshot()).tabs.map((t) => t.proofSpec)).toEqual(['legacy']);
  await app.typeCode('int a = 1;\n');

  // 上書きの無い editor で開き直して復元する
  await app.reloadAndResume({ url: '/casual' });
  expect(
    (await app.snapshot()).tabs.map((t) => t.proofSpec),
    'the restored tab keeps its spec'
  ).toEqual(['legacy']);
  await app.typeCode('int b = 2;\n');

  await app.addTab();
  await app.typeCode('int c = 3;\n');
  await app.waitForSynced();
  expect(
    (await app.snapshot()).tabs.map((t) => t.proofSpec),
    'a new tab uses the default spec'
  ).toEqual(['legacy', 'typing-proof@2']);

  const zipPath = await app.exportAllTabs();
  const result = runVerifyCliWithVerdicts(zipPath);
  expect(result.passed, result.stdout + result.stderr).toBe(true);
  // full が legacy の 10,000 反復の PoSW を再計算して一致した (fast なら partial で止まる)
  expect(result.verdicts.map((v) => [v.spec, v.valid, v.assurance.integrity]).sort()).toEqual([
    ['legacy-typing-proof@1.2.0', true, 'proven'],
    ['typing-proof@2', true, 'proven'],
  ]);

  // legacy のタブは legacy の token を取らない (#963): root 未アンカー・署名 cp 無し。typing-proof@2 のタブは
  // token で root をアンカーし、署名 cp を持つ (正の対照)
  const { legacy, v2 } = await anchorsBySpec(zipPath);
  expect(legacy, 'the legacy proof has neither a root anchor nor a signed checkpoint').toEqual({
    root: false,
    signedCheckpoints: 0,
  });
  expect(v2.root, 'the typing-proof@2 proof anchors its root').toBe(true);
  expect(v2.signedCheckpoints, 'the typing-proof@2 proof has signed checkpoints').toBeGreaterThan(0);

  // session/start は typing-proof@2 のタブの分だけで、どれも `proofSpec` を持つ
  expect(sessionStartBodies.length, 'the typing-proof@2 tab called session/start').toBeGreaterThan(0);
  expect(
    sessionStartBodies.filter((body) => body.proofSpec !== 'typing-proof@2'),
    'no session/start without proofSpec: typing-proof@2'
  ).toEqual([]);

  // README は入っている両方の仕様を、proof ごとの仕様と反復回数で書き分ける (#611)
  for (const readme of ['README.md', 'README.ja.md']) {
    const text = await readZipEntryText(zipPath, readme);
    expect(text, readme).toMatch(/_proof\.json` \(legacy 1\.2\.0\)/);
    expect(text, readme).toMatch(/_proof\.json` \(typing-proof@2\)/);
    expect(text, readme).toMatch(/\| (PoSW Iterations|PoSW反復回数) \| 10,000 \(legacy 1\.2\.0\) \|/);
  }
});

interface Anchors {
  root: boolean;
  signedCheckpoints: number;
}

/** ZIP の proof ごとの root のアンカーと署名付き checkpoint の数を、仕様ごとに集める */
async function anchorsBySpec(zipPath: string): Promise<{ legacy: Anchors; v2: Anchors }> {
  const zip = await JSZip.loadAsync(readFileSync(zipPath));
  const names = Object.keys(zip.files).filter(isProofExportFilename);
  expect(names.length, 'two proofs in the ZIP').toBe(2);
  const found: Partial<Record<'legacy' | 'v2', Anchors>> = {};
  for (const name of names) {
    const proof = JSON.parse(await zip.files[name]!.async('string')) as {
      kind?: unknown;
      checkpoints?: ProofCheckpoint[];
    };
    found[proof.kind === 'typing-proof' ? 'v2' : 'legacy'] = {
      root: claimsRootAnchor(proof),
      signedCheckpoints: (proof.checkpoints ?? []).filter((cp) => cp.signature).length,
    };
  }
  return { legacy: found.legacy!, v2: found.v2! };
}
