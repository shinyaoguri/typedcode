import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import JSZip from 'jszip';
import {
  EXAM_BUNDLE_SCHEMA,
  MAX_CLASS_OUTPUTS_TOTAL_BYTES,
  encodeClassPackage,
  planClassAttachments,
  sourceSha256,
} from '@typedcode/shared';

/** verify-cli の有効な fixture の proof (`content: ok`・`language: javascript`)。`filename` はチェーンの外の自己申告 */
const VALID_PROOF = fileURLToPath(
  new URL('../../../verify-cli/src/__tests__/fixtures/proofs/valid.json', import.meta.url)
);

const INPUT = '10\n20\n30\n';
const bytes = (text: string) => new TextEncoder().encode(text);

/**
 * 教材のある授業の提出 ZIP と、配布物の原本 (`.tcclass`) を `dir` に書く (ADR-0715 / #1258)。editor も C の実行も使わない。
 *
 * - `sum_proof.json`: 教材は原本と一致する。生成物は、提出したソースとは別の版の実行のもの
 * - `sort_proof.json`: 教材の SHA-256 が原本と違う。生成物は、上限を超えたので ZIP に入っていない
 */
export async function writeClassSubmission(dir: string): Promise<{ zipPath: string; packagePath: string }> {
  mkdirSync(dir, { recursive: true });
  const ids = { classId: 'week-5', size: INPUT.length };
  const plan = planClassAttachments([
    {
      proof: 'sum_proof.json',
      source: 'sum.js',
      classId: ids.classId,
      problemId: 'sum',
      materials: [{ path: 'input.txt', size: ids.size, sha256: sourceSha256(INPUT) }],
      run: { files: [{ path: 'output/result.txt', bytes: bytes('sum=60\n') }], source: 'before the last edit' },
    },
    {
      proof: 'sort_proof.json',
      source: 'sort.js',
      classId: ids.classId,
      problemId: 'sort',
      materials: [{ path: 'input.txt', size: ids.size, sha256: '0'.repeat(64) }],
      run: {
        files: [{ path: 'output/large.bin', bytes: new Uint8Array(MAX_CLASS_OUTPUTS_TOTAL_BYTES + 1) }],
        source: 'ok',
      },
    },
  ])!;
  const zip = new JSZip();
  const valid = JSON.parse(readFileSync(VALID_PROOF, 'utf-8')) as Record<string, unknown>;
  for (const name of ['sum', 'sort']) {
    zip.file(`${name}_proof.json`, JSON.stringify({ ...valid, filename: name }));
    zip.file(`${name}.js`, 'ok');
  }
  zip.file('attachments.json', plan.json);
  for (const { path, bytes: content } of plan.files) zip.file(path, content);

  const zipPath = join(dir, 'week-5.zip');
  writeFileSync(zipPath, await zip.generateAsync({ type: 'uint8array' }));
  const packagePath = join(dir, 'week-5.tcclass');
  writeFileSync(
    packagePath,
    encodeClassPackage({
      classId: ids.classId,
      allowed: { languages: ['javascript'] },
      bundle: {
        schema: EXAM_BUNDLE_SCHEMA,
        problems: ['sum', 'sort'].map((problemId) => ({ problemId, statement: `# ${problemId}` })),
      },
      materials: ['sum', 'sort'].map((problemId) => ({ problemId, path: 'input.txt', bytes: bytes(INPUT) })),
    })
  );
  return { zipPath, packagePath };
}
