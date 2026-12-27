/**
 * 証明ファイル (エディタが書き出した ZIP か proof の JSON) の、構造の変化と実行の時系列を表示する (#1022)。
 *
 *   npm run show -w @typedcode/structure-history -- <ファイルの絶対パス> [--language c]
 *
 * ファイルは手元で読むだけで、どこへも送らない。`--language` は、言語の記録が無い legacy の proof に使う。
 */

import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { officialTrustSnapshot, readSubmission } from '@typedcode/verifier';
import { verifyAndOpenReplay } from '@typedcode/verifier/replay';
import { analyzeStructureHistory, formatStructureHistory, loadCParser } from '../src/index.js';

const { positionals, values } = parseArgs({ allowPositionals: true, options: { language: { type: 'string' } } });
const file = positionals[0];
if (file === undefined) throw new Error('usage: show <proof.zip | proof.json> [--language c]');

const parser = await loadCParser();
const submission = await readSubmission(new Uint8Array(readFileSync(file)));
for (const { path, proof } of submission.proofs) {
  // 信頼する鍵は公式の一覧。結論の確認は公式の検証ページか verify-cli で行う
  const opened = await verifyAndOpenReplay(proof, {
    trust: officialTrustSnapshot(),
    evaluationTime: new Date().toISOString(),
  });
  console.log(`== ${JSON.stringify(path ?? file)}`);
  if (opened.status === 'unavailable') console.log(`開けない記録: ${opened.code}`);
  else console.log(formatStructureHistory(analyzeStructureHistory(opened.replay, parser, values)));
}
