import { test, expect } from '@playwright/test';
import { writeFrozenProof } from './helpers/frozenProofs.js';
import { runVerifyCliWithVerdicts } from './helpers/verifyCli.js';
import { VerifyWebApp, expectWebCliParity } from './helpers/verifyWeb.js';

/**
 * 検証 Web の画面で選び直した検証モード (設定メニューの `#verify-mode-btn`。状態契約は `data-verify-mode`) が、
 * 次に検証する proof に使われることを見る (#1074)。他の verify-web 系の spec はモードを `?mode=` の初期値で
 * 決めるだけなので、ボタン → 検証キュー (`AppController` の `onVerifyModeChange`) の経路を通らない。この経路が
 * 切れると、表示は full なのに検証は fast のまま (整合性 partial) になり、採点者は選んだモードで検証したと
 * 誤解する (ADR-0031)。
 *
 * **full で流す** (packages/e2e/AGENTS.md の不変条件 4 の例外)。full を選んで整合性が `proven` になることだけが、
 * PoSW まで再計算したことを示す (fast だけを見ても、表示だけ変わって検証が変わらない退行と区別できない)。
 * 重くしないよう、検証するのは shared の凍結 proof の casual (16 イベントの typing-proof@1。反復は
 * `POSW_ITERATIONS_V1`) だけにし、editor での記録も挟まない。判定は同じモードの verify-cli と突き合わせる
 * (不変条件 6)。凍結 proof の鍵は registry に無いので、検証 Web の dev サーバと verify-cli はテスト鍵だけを
 * 足して信頼する (`frozenCheckpointKey: true`。helpers/frozenProofs.ts)。
 *
 * 流れ: `?mode=fast` で開き、`#verify-mode-btn` で fast → audit → full と切り替えてから入れた凍結 proof (casual) の
 * 整合性が `proven`。続けて fast にして入れた同じ proof (別名) の整合性は `partial` で、先に出した判定は変わらない。
 */

const FROZEN = { frozenCheckpointKey: true } as const;

test('画面で選び直した検証モードが次に開いた proof の検証に使われ、既に出した判定は変わらない (#1074)', async ({
  page,
}) => {
  const outDir = test.info().outputPath('frozen-v1-mode');
  // 同じ凍結 proof を別の名前で 2 つ書く (表示名 `data-filename` で行を区別する)。
  const inFull = writeFrozenProof('casual', outDir, 'full_proof.json');
  const inFast = writeFrozenProof('casual', outDir, 'fast_proof.json');

  const web = new VerifyWebApp(page);
  await web.open('fast');
  expect(await web.verifyMode(), '`?mode=fast` で開いた').toBe('fast');

  // 同じページのまま fast → audit → full
  await web.clickVerifyMode();
  expect(await web.verifyMode()).toBe('audit');
  await web.clickVerifyMode();
  expect(await web.verifyMode()).toBe('full');

  await web.load([inFull]);
  const [full] = await web.readVerdicts(['full_proof.json']);
  expectWebCliParity([full!], runVerifyCliWithVerdicts(inFull, ['--mode', 'full'], FROZEN));
  expect(full!.status, JSON.stringify(full)).not.toBe('error');
  expect(full!.integrity, 'full は PoSW を再計算するので proven').toBe('proven');
  expect(await web.poswCheck(), '全イベントの PoSW を再計算して一致した').toBe('pass');

  // full → fast (巡回の次)。既に出した full_proof.json の判定は検証し直さない
  await web.clickVerifyMode();
  expect(await web.verifyMode()).toBe('fast');

  await web.addFiles([inFast]);
  await web.waitSettled(2);
  const [fast] = await web.readVerdicts(['fast_proof.json']);
  expectWebCliParity([fast!], runVerifyCliWithVerdicts(inFast, ['--mode', 'fast'], FROZEN));
  expect(fast!.status, JSON.stringify(fast)).not.toBe('error');
  expect(fast!.integrity, 'fast は PoSW を再計算しないので partial (#214)').toBe('partial');
  expect(await web.poswCheck(), 'fast は PoSW の再計算を省く').toBe('skipped');

  const [fullAgain] = await web.readVerdicts(['full_proof.json']);
  expect(fullAgain, 'モードを変えた後も、先に full で出した判定のまま').toEqual(full);
});

/*
 * full を選んでも、PoSW の再計算まで進まないことがある。反復回数の申告が仕様と違う proof は最初のイベントで止まるので、
 * full で流しても重くない (不変条件 4)。
 */
test('full でも前段の検査で止まった proof の PoSW を、検証 Web も verify-cli も検証済みと出さない (#1185)', async ({
  page,
}) => {
  const path = writeFrozenProof(
    'casual',
    test.info().outputPath('frozen-v1-posw'),
    'iterations_proof.json',
    (proof) => {
      proof.proof.events[0]!.posw!.iterations = 999;
    }
  );

  const web = new VerifyWebApp(page);
  await web.open('full');
  await web.load([path]);
  const [verdict] = await web.readVerdicts(['iterations_proof.json']);
  const cli = runVerifyCliWithVerdicts(path, ['--mode', 'full'], FROZEN);

  expectWebCliParity([verdict!], cli);
  expect(verdict!.status, JSON.stringify(verdict)).toBe('error');
  expect(await web.poswCheck()).toBe('not-reached');
  expect(cli.exitCode, cli.stdout).toBe(1);
  expect(cli.stdout).toMatch(/^PoSW:\s+1,000 iterations\/event — NOT CHECKED/m);
});
