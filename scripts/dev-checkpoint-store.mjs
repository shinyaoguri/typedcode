/**
 * 手元の `packages/workers/wrangler.toml` に、署名の記録を Durable Object に置く設定 (ADR-1416) があるかの判定 (#1454)。
 *
 * このファイルは各開発者が KV ID を書いて skip-worktree で隠すので、リポジトリの変更が手元の版に届かない。
 * `scripts/doctor.mjs` (Section 4) が使う。
 */

/** 要る設定。`toml` は貼り付ける行、`where` は貼る場所 */
const REQUIRED = [
  {
    name: 'CHECKPOINT_STORE',
    pattern: /^\s*CHECKPOINT_STORE\s*=/m,
    where: '[vars] の中に足す',
    toml: 'CHECKPOINT_STORE = "durable-object"',
  },
  {
    name: '[[durable_objects.bindings]]',
    pattern: /^\s*\[\[\s*durable_objects\.bindings\s*\]\]/m,
    where: 'ファイルの末尾に足す',
    toml: '[[durable_objects.bindings]]\nname = "CHECKPOINT_SESSION_OBJECTS"\nclass_name = "CheckpointSession"',
  },
  {
    name: '[exports.CheckpointSession]',
    pattern: /^\s*\[\s*exports\.CheckpointSession\s*\]/m,
    where: 'ファイルの末尾に足す',
    toml: '[exports.CheckpointSession]\ntype = "durable-object"\nstorage = "sqlite"',
  },
];

/**
 * 足りない設定と、その貼り付け方を返す。戻り値は doctor の report にそのまま渡す。
 * 設定の無い古い版は KV のまま動くので、fail にはしない。
 *
 * @param {string} wranglerToml 手元の wrangler.toml の本文
 * @returns {{ status: 'ok' | 'warn', label: string, hint?: string }}
 */
export function judgeDevCheckpointStore(wranglerToml) {
  const missing = REQUIRED.filter(({ pattern }) => !pattern.test(wranglerToml));
  if (missing.length === 0) {
    return { status: 'ok', label: 'packages/workers/wrangler.toml: 署名の記録の保存先 (Durable Object) 設定済' };
  }
  return {
    status: 'warn',
    label: `packages/workers/wrangler.toml: 署名の記録の保存先の設定が足りない (${missing.map(({ name }) => name).join('、')})`,
    hint: [
      '次を貼り付ける。CHECKPOINT_STORE が無ければ、今までどおり KV に記録する。',
      'CHECKPOINT_STORE = "durable-object" なのに binding が無いと、署名を 503 で断る。',
      ...missing.flatMap(({ where, toml }) => ['', `# ${where}`, toml]),
    ].join('\n'),
  };
}
