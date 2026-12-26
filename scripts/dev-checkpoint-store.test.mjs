/**
 * scripts/dev-checkpoint-store.mjs (doctor が使う、手元の wrangler.toml の保存先の設定の判定 / #1454) の検証。
 *
 * 実行: `node --test scripts/dev-checkpoint-store.test.mjs`
 * (`npm run check:fast` と check job の `node --test 'scripts/*.test.mjs'` に自動で乗る)。
 * 手元の wrangler.toml は開発者ごとに違うので読まない。貼り付ける binding と class は、コミットされている staging の設定と比べる。
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { judgeDevCheckpointStore } from './dev-checkpoint-store.mjs';

const STAGING = readFileSync(new URL('../packages/workers/wrangler.staging.toml', import.meta.url), 'utf-8');

const STORE = 'CHECKPOINT_STORE = "durable-object"\n';
const BINDING = '[[durable_objects.bindings]]\nname = "CHECKPOINT_SESSION_OBJECTS"\nclass_name = "CheckpointSession"\n';
const CLASS = '[exports.CheckpointSession]\ntype = "durable-object"\nstorage = "sqlite"\n';

/** KV ID を入れて隠した手元の版に、与えた設定を足したもの */
const local = ({ vars = '', tables = '' }) =>
  `name = "typedcode-api-dev"\n\n[vars]\nENVIRONMENT = "development"\n${vars}\n[[kv_namespaces]]\nbinding = "CHECKPOINT_SESSIONS"\nid = "0123"\n\n${tables}`;

describe('judgeDevCheckpointStore', () => {
  it('accepts a config that has all three settings, whichever store it selects', () => {
    assert.equal(judgeDevCheckpointStore(local({ vars: STORE, tables: `${BINDING}\n${CLASS}` })).status, 'ok');
    const kv = local({ vars: 'CHECKPOINT_STORE = "kv"\n', tables: `${BINDING}\n${CLASS}` });
    assert.equal(judgeDevCheckpointStore(kv).status, 'ok');
  });

  for (const [name, config, toml] of [
    ['CHECKPOINT_STORE', { tables: `${BINDING}\n${CLASS}` }, STORE],
    ['[[durable_objects.bindings]]', { vars: STORE, tables: CLASS }, BINDING],
    ['[exports.CheckpointSession]', { vars: STORE, tables: BINDING }, CLASS],
  ]) {
    it(`warns about a missing ${name} alone and gives the lines to paste`, () => {
      const { status, label, hint } = judgeDevCheckpointStore(local(config));
      assert.equal(status, 'warn');
      assert.ok(label.endsWith(`(${name})`), label);
      assert.equal(hint.split(/\n\n# .+\n/).length, 2);
      assert.equal(`${hint.split(/\n\n# .+\n/)[1]}\n`, toml);
    });
  }

  it('does not count a setting that is commented out', () => {
    const commented = `${STORE}${BINDING}${CLASS}`.replace(/^/gm, '# ');
    const { status, label } = judgeDevCheckpointStore(local({ tables: commented }));
    assert.equal(status, 'warn');
    assert.match(label, /CHECKPOINT_STORE、\[\[durable_objects\.bindings\]\]、\[exports\.CheckpointSession\]/);
  });

  // CHECKPOINT_STORE の値は環境ごとに切り替えるので、比べない
  it('tells an old config to paste the same binding and class lines that the staging config has', () => {
    const { hint } = judgeDevCheckpointStore(local({}));
    const blocks = hint.split(/\n\n# .+\n/).slice(1);
    assert.equal(blocks.length, 3);
    for (const block of blocks.slice(1)) assert.ok(STAGING.includes(`\n${block}\n`), block);
  });
});
