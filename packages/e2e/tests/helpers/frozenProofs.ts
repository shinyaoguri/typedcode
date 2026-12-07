import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * shared の凍結 proof (`typing-proof-1/`。新仕様 `typing-proof@1`。#934) を、検証 Web と verify-cli に渡すファイルとして書き出す。
 *
 * fixture は作り直さない (その README.md)。読むだけで、改ざんは書き出すコピーに対してだけ行う。凍結 proof の署名 cp と
 * token の鍵は registry に無いので、検証 Web の dev サーバは `vite.verify.config.mjs` の差し替え、verify-cli は
 * `runVerifyCli*` の `frozenCheckpointKey: true` で、この鍵だけを信頼する (`checkpoint-keys/`。本番ビルドは信頼しない)。
 */

const HERE = fileURLToPath(new URL('.', import.meta.url));
const FROZEN_DIR = resolve(HERE, '../../../shared/src/__tests__/fixtures/frozen-proofs/typing-proof-1');

/** 凍結 proof のうち、署名 cp と token を持つもの (session) と持たないもの (casual) */
export type FrozenProofName = 'casual' | 'session';

/** `proof` は凍結 proof の JSON そのもの (緩い型。改ざんする側が必要な形に読む) */
export type FrozenProofJson = Record<string, unknown> & {
  language: string;
  content: string;
  proof: { events: Array<Record<string, unknown> & { posw?: { iterations: number } }> };
};

/**
 * 凍結 proof を `<outDir>/<outName>` に書き出して、そのパスを返す。`mutate` があれば書く前に proof を書き換える (改ざん)。
 * ファイル名は検証 Web の `data-filename` になる (`*_proof.json` は proof の名前)。
 */
export function writeFrozenProof(
  name: FrozenProofName,
  outDir: string,
  outName: string,
  mutate?: (proof: FrozenProofJson) => void
): string {
  const proof = JSON.parse(readFileSync(join(FROZEN_DIR, `${name}.proof.json`), 'utf-8')) as FrozenProofJson;
  mutate?.(proof);
  mkdirSync(outDir, { recursive: true });
  const path = join(outDir, outName);
  writeFileSync(path, JSON.stringify(proof, null, 2));
  return path;
}
