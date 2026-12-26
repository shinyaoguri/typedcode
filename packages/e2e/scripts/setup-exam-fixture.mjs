#!/usr/bin/env node
/**
 * 試験 (exam) モードの round-trip E2E 用 fixture を用意する (#229)。
 *
 * 作るもの (すべて packages/e2e/fixtures/exam/ 配下。gitignore 済みで、リポジトリの追跡ファイルには一切書かない):
 *   - p1.tcexam / other.tcexam … 出題者鍵で署名・封印した問題パッケージ (v2 バンドル 1 問)。other は examId だけが違い、
 *                                 p1 の提出に対しては「別の問題パッケージ」(束縛の負のオラクル)
 *   - p1.v2.json / other.v2.json … 同じバンドル・同じ鍵の `exam-package@2` (作問画面の既定。#1402)。
 *                                 other は examId だけが違う別の問題パッケージ
 *   - revised.v2.json          … p1.v2.json と同じ examId で封印し直した版 (packageHash が違う。#889)
 *   - p1.v1.json / other.v1.json … 同じバンドル・同じ鍵の `exam-package@1` (#936)
 *   - authority-keys.mjs       … 上記の署名に使った出題者「公開」鍵 (`LOCAL_EXAM_AUTHORITY_KEYS`)。秘密鍵はディスクに残さない
 *   - fixture.json             … spec が読む入口 (監督コード・パッケージのパス・keyId)
 *
 * **`packages/shared/src/examAuthorityKeys/localKeys.ts` は書き換えない。** それは verifier の信頼の根で、
 * 開発者が自分の dev 鍵を置く場所 (gitignore 済み。#338) なので、E2E 用の使い捨て鍵を書くと開発者の鍵を壊し、
 * e2e の後も手元の通常の dev サーバ・verifier が偽の出題者鍵を信頼し続ける。代わりに E2E の実行時だけ、
 * editor / verify の dev サーバ (vite.editor.config.mjs / vite.verify.config.mjs) と verify-cli (tests/helpers/examKeysLoader.mjs) が
 * `localKeys` の import を `authority-keys.mjs` に差し替える。
 *
 * 封印は `packages/workers/scripts/make-exam-package.mjs` を実際に spawn して行う。このスクリプトは
 * shared の canonical serialization の手書きコピーなので、ここで使うことで shared とのドリフトも E2E が検出する。
 *
 * `exam-package@1` と `@2` は `scripts/make-spec-exam-package.mts` (shared の `buildExamPackageV1` / `V2` を tsx で呼ぶ) で作る。`npm run setup` では setup-env.mjs の次に走る。
 *
 * 繰り返し実行して安全: fixture が揃っていれば何もしない。dev サーバが前回の鍵を読み込み済みでも、
 * 鍵とパッケージが入れ替わって食い違うことが無いようにするため、再生成は fixtures/ を消したときのほか、
 * fixture.json の `format` が今の `FIXTURE_FORMAT` と違う (印の無い古い legacy だけの fixture)・bundle が今の `BUNDLE` と
 * 違う (古い starter 空の fixture を使い続けない。#718)・パッケージが足りない (#1126) ときだけ。テストは setup-exam-fixture.test.mjs。
 */
import { webcrypto } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve, dirname, join } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '../../..');

/** 監督コード (Crockford Base32 の 8 字)。 */
export const EXAM_FIXTURE_CODE = 'E2ETEST1';

/** 問題パッケージ生成の入口 (packages/workers)。 */
const MAKE_PACKAGE_SCRIPT = 'packages/workers/scripts/make-exam-package.mjs';

/** exam-package@1 / @2 の生成 (shared の `buildExamPackageV1` / `V2` を tsx で呼ぶ。#936 / #1402)。 */
const MAKE_SPEC_PACKAGE_SCRIPT = 'packages/e2e/scripts/make-spec-exam-package.mts';

/**
 * fixture の形式の印 (`fixture.json` の `format`)。形式を増やしたら上げる。
 * 印の無い・違う fixture (exam-package@2 を持たない古いもの) は作り直させる (#936 / #1402)。
 */
export const FIXTURE_FORMAT = 3;

/** 封印した問題パッケージのファイル名。キーは spec が読む `fixture.json` のキー。 */
const PACKAGE_FILES = {
  package: 'p1.tcexam',
  otherPackage: 'other.tcexam',
  packageV2: 'p1.v2.json',
  otherPackageV2: 'other.v2.json',
  revisedPackageV2: 'revised.v2.json',
  packageV1: 'p1.v1.json',
  otherPackageV1: 'other.v1.json',
};

/** 封印する平文: /author が出す v2 バンドル (tcexam-exam/1) の 1 問。 */
export const BUNDLE = {
  schema: 'tcexam-exam/1',
  problems: [
    {
      problemId: 'p1',
      statement: '# E2E 用の問題\n\n`main` を書いて 0 を返してください。\n',
      // starter は非空にする (#718): 正規 editor が #2 templateInjection に封印 starter を記録し、
      // verify-cli --exam-package がそれを照合して通る (正の対照) / 別内容の注入を弾く (負の対照)。
      starter: { filename: 'main.c', language: 'c', content: '/* TODO */\n' },
    },
  ],
};

/**
 * fixture が揃っていて、封印した平文が今の BUNDLE と同じか (中身が壊れていないかまでは見ない。
 * 壊れたら fixtures/ を消して setup し直す)。BUNDLE を変えたら古い fixture を作り直させるため、
 * fixture.json に封印した平文を残して突き合わせる (#718: starter を変えた後に古い package で走らない)。
 *
 * fixture.json がパッケージを全部指しているかも見る (#1126)。setup は fixture.json を最後に書くので、古い fixture の
 * 作り直しが途中で止まると古い fixture.json が残るが、ここで揃っていないと判定され、次の setup が作り直す。
 */
export function isFixtureComplete(dir) {
  const files = ['fixture.json', 'authority-keys.mjs', ...Object.values(PACKAGE_FILES)];
  if (!files.every((f) => existsSync(join(dir, f)))) return false;
  try {
    const fixture = JSON.parse(readFileSync(join(dir, 'fixture.json'), 'utf8'));
    return (
      fixture.format === FIXTURE_FORMAT &&
      JSON.stringify(fixture.bundle) === JSON.stringify(BUNDLE) &&
      Object.entries(PACKAGE_FILES).every(([key, file]) => fixture[key] === file)
    );
  } catch {
    return false;
  }
}

/**
 * make-exam-package.mjs で `.tcexam` を 1 つ作る。秘密鍵は env で渡すだけで、ディスクにもログにも出さない。
 * @returns {string | null} 失敗時はエラーメッセージ
 */
function makePackage({ root, problemFile, out, examId, keyId, privateJwk }) {
  const res = spawnSync(
    process.execPath,
    [
      resolve(root, MAKE_PACKAGE_SCRIPT),
      ...['--problem', problemFile],
      ...['--exam-id', examId],
      ...['--problem-id', 'p1'],
      ...['--languages', 'c'],
      ...['--token', EXAM_FIXTURE_CODE],
      ...['--out', out],
    ],
    {
      cwd: root,
      encoding: 'utf8',
      env: { ...process.env, EXAM_SIGNING_KEY_JWK: JSON.stringify(privateJwk), EXAM_SIGNING_KEY_ID: keyId },
      timeout: 120_000,
    }
  );
  if (res.error) return res.error.message;
  if (res.status !== 0) return `exit ${res.status}\n${res.stderr}`;
  return null;
}

/**
 * make-spec-exam-package.mts (tsx) で `exam-package@1` か `@2` を 1 つ作る。秘密鍵は env で渡すだけ。
 * @returns {string | null} 失敗時はエラーメッセージ
 */
function makeSpecPackage({ root, version, bundleFile, out, examId, keyId, privateJwk }) {
  const tsxCli = createRequire(resolve(root, 'package.json')).resolve('tsx/cli');
  const res = spawnSync(
    process.execPath,
    [
      tsxCli,
      resolve(root, MAKE_SPEC_PACKAGE_SCRIPT),
      ...['--version', String(version)],
      ...['--bundle', bundleFile],
      ...['--exam-id', examId],
      ...['--languages', 'c'],
      ...['--token', EXAM_FIXTURE_CODE],
      ...['--out', out],
    ],
    {
      cwd: root,
      encoding: 'utf8',
      env: { ...process.env, EXAM_SIGNING_KEY_JWK: JSON.stringify(privateJwk), EXAM_SIGNING_KEY_ID: keyId },
      timeout: 120_000,
    }
  );
  if (res.error) return res.error.message;
  if (res.status !== 0) return `exit ${res.status}\n${res.stderr}`;
  return null;
}

/**
 * exam fixture を root 配下の packages/e2e/fixtures/exam/ に用意する。戻り値は終了コード。
 * @param {{ root?: string, log?: (msg: string) => void, error?: (msg: string) => void }} [options]
 */
export async function setupExamFixture({ root = ROOT, log = console.log, error = console.error } = {}) {
  const dir = resolve(root, 'packages/e2e/fixtures/exam');
  if (isFixtureComplete(dir)) {
    log('[e2e setup] exam fixture は用意済みなので何もしません (作り直すなら packages/e2e/fixtures を消す)');
    return 0;
  }
  mkdirSync(dir, { recursive: true });

  const { publicKey, privateKey } = await webcrypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
    'sign',
    'verify',
  ]);
  const publicJwk = await webcrypto.subtle.exportKey('jwk', publicKey);
  const privateJwk = await webcrypto.subtle.exportKey('jwk', privateKey);
  // keyId は公開鍵 x 座標から決定的に作る (規約 `exam-<時期>-<英数字>` に合わせる)。
  const keyId = `exam-e2e-${(publicJwk.x ?? '')
    .replace(/[^a-zA-Z0-9]/g, '')
    .slice(0, 8)
    .toLowerCase()}`;

  const work = mkdtempSync(join(tmpdir(), 'tc-e2e-exam-'));
  try {
    const problemFile = join(work, 'bundle.json');
    writeFileSync(problemFile, JSON.stringify(BUNDLE));
    const targets = [
      { out: join(dir, PACKAGE_FILES.package), examId: 'e2e-exam' },
      { out: join(dir, PACKAGE_FILES.otherPackage), examId: 'e2e-exam-other' },
    ];
    for (const target of targets) {
      const failure = makePackage({ root, problemFile, keyId, privateJwk, ...target });
      if (failure) {
        error(`[e2e setup] make-exam-package.mjs が失敗しました (${target.examId}): ${failure}`);
        // 中途半端な fixture を残さない (残すと次回「用意済み」と誤認する)。
        rmSync(dir, { recursive: true, force: true });
        return 1;
      }
    }
    const specTargets = [
      { version: 2, out: join(dir, PACKAGE_FILES.packageV2), examId: 'e2e-exam' },
      { version: 2, out: join(dir, PACKAGE_FILES.otherPackageV2), examId: 'e2e-exam-other' },
      // 封印の塩が毎回違うので、同じ examId でも packageHash は p1.v2.json と違う
      { version: 2, out: join(dir, PACKAGE_FILES.revisedPackageV2), examId: 'e2e-exam' },
      { version: 1, out: join(dir, PACKAGE_FILES.packageV1), examId: 'e2e-exam' },
      { version: 1, out: join(dir, PACKAGE_FILES.otherPackageV1), examId: 'e2e-exam-other' },
    ];
    for (const target of specTargets) {
      const failure = makeSpecPackage({ root, bundleFile: problemFile, keyId, privateJwk, ...target });
      if (failure) {
        error(
          `[e2e setup] make-spec-exam-package.mts が失敗しました (@${target.version} ${target.examId}): ${failure}`
        );
        rmSync(dir, { recursive: true, force: true });
        return 1;
      }
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }

  // 公開鍵のエントリ。validFrom は package の releaseTime (= 生成時刻) より前、書式は厳密な ISO (#276)。
  const publicEntry = {
    keyId,
    algorithm: 'ECDSA-P256',
    publicKeyJwk: { kty: publicJwk.kty, crv: publicJwk.crv, x: publicJwk.x, y: publicJwk.y },
    status: 'active',
    validFrom: '2026-01-01T00:00:00.000Z',
    description: 'E2E test exam authority key (auto-generated, never used in production)',
  };
  writeFileSync(
    join(dir, 'authority-keys.mjs'),
    [
      '// E2E 用に自動生成 (setup-exam-fixture.mjs)。追跡ファイルではない。',
      '// examAuthorityKeys/localKeys.ts の代わりに E2E の実行時だけ差し込まれる。',
      `export const LOCAL_EXAM_AUTHORITY_KEYS = [${JSON.stringify(publicEntry)}];`,
      '',
    ].join('\n')
  );
  writeFileSync(
    join(dir, 'fixture.json'),
    JSON.stringify(
      {
        format: FIXTURE_FORMAT,
        code: EXAM_FIXTURE_CODE,
        ...PACKAGE_FILES,
        keyId,
        problemId: 'p1',
        starter: BUNDLE.problems[0].starter.content,
        bundle: BUNDLE,
      },
      null,
      2
    ) + '\n'
  );
  log(`[e2e setup] exam fixture を生成 (keyId=${keyId}, ${dir})`);
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await setupExamFixture();
}
