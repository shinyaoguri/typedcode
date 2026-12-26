import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, expect } from '@playwright/test';
import { EditorApp, listZipEntries, readProofEvents, readProofJson } from './helpers/app.js';
import type { ProofCheckpoint } from './helpers/app.js';
import { EXAM_STRICT_FLAGS, loadExamFixture } from './helpers/examFixture.js';
import { runVerifyCli, runVerifyCliWithVerdicts } from './helpers/verifyCli.js';
import { VerifyWebApp, expectWebCliParity, proofNames } from './helpers/verifyWeb.js';

/**
 * 試験 (exam) モードの round-trip (#229): 封印問題パッケージを監督コードで解錠 → 打鍵 → export →
 * `verify-cli --exam-package` が束縛まで検証して pass する。
 *
 * オラクルは verify-cli の結論 (exit code と Exam binding セクションの PASS 行)。fixture は既定の作問画面と同じ exam-package@2 で、
 * 解錠したタブは typing-proof@2 で記録する (#1402)。束縛は root の exam anchor が持ち、legacy の `examOpened` イベントは無い。
 * verify-cli の束縛の行は段ごとではなく `Binding:` の 1 行にまとまる (署名・package hash・識別子・問題 hash・許可言語)。
 * - 誤コードはゲートに留まり (sticky)、正コードで解錠できる (Argon2id の復号は本番パラメータのまま)
 * - 負のオラクル: 別の問題パッケージ (examId だけ違う) を渡すと exit 1。出題者鍵を信頼しない
 *   本物の registry で検証しても exit 1 (E2E 用の鍵が差し込まれていることが pass の前提だと確かめる)
 * - #236: ゲートの表示中に Turnstile (公開テストキー) + session/start を先行取得するので、確認欄
 *   (`#exam-gate-attestation[data-attestation-state]`) が `verified` になってから解錠すると、`#0 humanAttestation`
 *   は `verified: true` で session/start の token 由来の印を持つ。同じ token を署名専用にも使うので、署名 envelope が
 *   1 つ以上載る (ADR-0027)。解錠時に未決着だった場合は fault-exam-signing-token.spec.ts が見る
 * - 同じ ZIP を verify Web に入れ、試験束縛カードの `#exam-load-btn` から同じ package を渡すと、
 *   `#assurance-strip[data-temporal]` が `exam-t0` になり、verify-cli の `--analysis-bundle` の判定と一致する
 *   (不変条件 6)。渡す前は exam-t0 でないことも見て、空振りでないことを確かめる。束縛の内訳は Web に
 *   data-* の契約が無いので見ない。verify の dev サーバも E2E の出題者鍵を信頼する (vite.verify.config.mjs)
 *
 * fixture (出題者鍵・パッケージ) は `npm run setup -w @typedcode/e2e` が packages/e2e/fixtures/exam/ に
 * 生成する。shared の localKeys.ts (開発者の鍵置き場。gitignore 済み) は書き換えず、editor / verify の dev サーバ (vite.editor.config.mjs / vite.verify.config.mjs)
 * と verify-cli (exam-keys/) が E2E の実行時だけ公開鍵を差し替える。verify-cli は既定どおり fast
 * (PoSW 全再計算は happy-path の 1 本だけ。AGENTS.md 不変条件 4)。
 *
 * #718 以降は starter 照合の正の対照も兼ねる: `#2 templateInjection` が封印 starter (fixture の TODO コメントだけの内容) と同じであることと、
 * 受理ポリシー 4 条件 (`EXAM_STRICT_FLAGS`) + `--exam-package` で exit 0・`Starter: PASS` になることを見る。
 * fixture が無いとき CI では落とし (setup の配線の壊れ)、ローカルでは skip する。
 */

const LOCAL_KEYS_TS = resolve(
  fileURLToPath(new URL('.', import.meta.url)),
  '../../shared/src/examAuthorityKeys/localKeys.ts'
);

const fixture = loadExamFixture();

test('exam: 誤コードはゲートに留まり、正コードで解錠 → 打鍵 → export → verify-cli --exam-package が pass し、verify Web も .tcexam で exam-t0 になる', async ({
  page,
}) => {
  // CI で fixture が無いのは setup の配線の壊れ。skip で緑にせず落とす (「CI で skip されずに走る」が受け入れ条件)。
  if (!fixture) {
    if (process.env.CI)
      throw new Error('exam fixture is missing: `npm run setup -w @typedcode/e2e` did not generate it');
    test.skip(true, 'exam fixture 未生成 (npm run setup -w @typedcode/e2e で作る)');
    return;
  }

  // 開発者の鍵置き場に E2E の鍵を書いていない (書くと e2e の後も手元の verifier が使い捨ての出題者鍵を信頼し続ける。#229 / #338)。
  expect(readFileSync(LOCAL_KEYS_TS, 'utf8'), 'shared の localKeys.ts に E2E の鍵が混ざっている').not.toContain(
    fixture.keyId
  );

  const app = new EditorApp(page);
  await app.openExam(fixture.packagePath);

  await test.step('誤コードはゲートに留まる (sticky)', async () => {
    await expect.poll(() => app.appState()).toBe('gate');
    await app.submitExamGate('ZZZZZZZZ');
    // 復号の失敗 (GCM 認証) でエラーが表示され、開始ボタンが戻る。解錠もしていない。
    await expect(page.locator('#exam-gate-error')).toBeVisible({ timeout: 60_000 });
    await expect(page.locator('#exam-gate-start')).toBeEnabled();
    expect(await app.appState()).toBe('gate');
    await expect(page.locator('#exam-start-gate')).toBeVisible();
  });

  await test.step('ゲートの表示中に人間確認 (Turnstile + session/start) が済む (#236)', async () => {
    await expect(page.locator('#exam-gate-attestation')).toHaveAttribute('data-attestation-state', 'verified', {
      timeout: 30_000,
    });
  });

  await test.step('正コードで解錠できる (署名検証 → 復号 → 束縛したチェーン)', async () => {
    await app.unlockExam(fixture.code);
  });

  // 本物の打鍵で答案を書く。
  await app.typeCode('int main(void) {\n  return 0;\n}\n');
  expect(await app.editorValue()).toContain('int main(void)');
  await app.waitForSynced();

  const zipPath = await app.exportViaLogButton();
  // #778: 問題文を ZIP に入れるのは授業・課題だけ。試験の ZIP には入れない。
  expect((await listZipEntries(zipPath)).filter((name) => name.includes('_problem'))).toEqual([]);

  // proof は typing-proof@2 の試験として記録され (束縛は root の exam anchor)、言語の決定と署名 envelope が載っている。
  const proof = (await readProofJson(zipPath)) as { kind?: string; mode?: string; checkpoints?: ProofCheckpoint[] };
  expect(proof.kind).toBe('typing-proof');
  expect(proof.mode).toBe('exam');
  const events = await readProofEvents(zipPath);
  expect(events.map((e) => e.type).slice(0, 3), '#0 attestation, #1 language, #2 sealed starter').toEqual([
    'humanAttestation',
    'languageSet',
    'templateInjection',
  ]);
  // #236: ゲート中に得た token で #0 が verified になる (合成の 'unsigned' ではない)。
  expect(events[0]?.type).toBe('humanAttestation');
  const attestation = events[0]?.data as { verified?: boolean; signature?: string; action?: string } | undefined;
  expect(attestation?.verified, JSON.stringify(attestation)).toBe(true);
  expect(attestation?.signature).toMatch(/^session-start-token:/);
  expect(attestation?.action).toBe('exam_start');
  // ADR-0027: exam は root に署名 token を焼かず、ゲート中に得た token を署名専用 token として使う。
  // その経路が死ぬと署名 envelope が 0 件になるが、未アンカーの proof も valid なので verify-cli では見えない。
  const signed = (proof.checkpoints ?? []).filter((cp) => cp.signature);
  expect(signed.length, 'at least one checkpoint carries a signed envelope').toBeGreaterThan(0);
  // #718: 封印 starter (非空) は #2 templateInjection に記録され、その content は封印 starter と同じ。
  // verify-cli の starter 照合が「照合する注入がある」正の対照になっていることの前提。
  expect(fixture.starter, 'precondition: the sealed problem has a non-empty starter').not.toBe('');
  expect(events[2]?.type).toBe('templateInjection');
  expect((events[2]?.data as { content?: string } | undefined)?.content).toBe(fixture.starter);

  // #978: 起動時の選択ダイアログで共有を始めた試験の proof にも、共有の開始が載る (callback の前に始まった共有を
  // Phase 5.5 で記録し、解錠で作ったタブへ流し直す)。載らないと --require-screen-share (#722) が正直な答案を落とす
  expect(
    events.filter((e) => e.type === 'screenShareStart').length,
    'the boot-time screen share start reaches the exam proof'
  ).toBe(1);

  await test.step('正しい問題パッケージ: 受理ポリシーの 4 条件と --require-screen-share を立てても exit 0 と束縛 PASS (starter・許可言語の照合を含む)', async () => {
    const ok = runVerifyCli(
      zipPath,
      [...EXAM_STRICT_FLAGS, '--require-screen-share', '--exam-package', fixture.packagePath],
      {
        examAuthorityKeys: true,
      }
    );
    expect(ok.exitCode, ok.stdout + ok.stderr).toBe(0);
    // exit 0 だけでは束縛ブロックの欠落を見逃すので、束縛の各要素の PASS 行を個別に固定する。
    // stdout のまま残す理由: 束縛の内訳 (署名・packageHash・root・内容ハッシュ) は人向け出力にしか無い
    // (--result-json は exam 束縛の失敗を 'other' までしか言わない)。
    expect(ok.stdout).toContain('--- Exam binding (ADR-0006) ---');
    // Binding: 署名・package hash・識別子・問題 hash・許可言語 (チェーンの言語の履歴 c が allowed.languages に入る。#727 / #731 の正の対照)。
    for (const label of ['Root binding:', 'Binding:', 'Starter:']) {
      expect(ok.stdout, `${label} PASS`).toMatch(new RegExp(`${label}\\s+PASS`));
    }
  });

  await test.step('別の問題パッケージは束縛が合わず exit 1 (負のオラクル)', async () => {
    const other = runVerifyCli(zipPath, ['--mode', 'fast', '--exam-package', fixture.otherPackagePath], {
      examAuthorityKeys: true,
    });
    expect(other.exitCode, other.stdout + other.stderr).toBe(1);
    // stdout のまま残す理由: どの束縛要素が落ちたかは人向け出力にしか無い (上と同じ)。
    expect(other.stdout).toMatch(/Binding:\s+FAIL/);
  });

  await test.step('本物の registry は E2E の出題者鍵を信頼せず exit 1 (差し替えが効いていることの裏取り)', async () => {
    const untrusted = runVerifyCli(zipPath, ['--mode', 'fast', '--exam-package', fixture.packagePath]);
    expect(untrusted.exitCode, untrusted.stdout + untrusted.stderr).toBe(1);
    // stdout のまま残す理由: 同上。
    expect(untrusted.stdout).toMatch(/Binding:\s+FAIL/);
  });

  await test.step('verify Web に同じ ZIP と .tcexam を入れると temporal が exam-t0 になり、verify-cli と一致する', async () => {
    const names = await proofNames(zipPath);
    expect(names, 'exam の export は proof 1 本').toHaveLength(1);
    const name = names[0]!;

    const cli = runVerifyCliWithVerdicts(zipPath, ['--mode', 'fast', '--exam-package', fixture.packagePath], {
      examAuthorityKeys: true,
    });
    expect(cli.exitCode, cli.stdout + cli.stderr).toBe(0);
    expect(
      cli.verdicts.map((v) => v.assurance.temporal),
      '束縛を検証済みの CLI は exam-t0'
    ).toEqual(['exam-t0']);

    // 試験中の editor から離れると beforeunload の確認が出うるので、verify Web は同じ context の別 page で開く。
    const web = new VerifyWebApp(await page.context().newPage());
    await web.open('fast');
    await web.load([zipPath]);

    // 空振りでないことの裏取り: 問題パッケージを渡す前は束縛が未検証なので exam-t0 を名乗らない (#131)。
    const before = await web.readVerdict(name);
    expect(before.status, JSON.stringify(before)).not.toBe('error');
    expect(before.temporal, `package 未提供で exam-t0 を名乗った: ${JSON.stringify(before)}`).not.toBe('exam-t0');

    await web.loadExamPackage(fixture.packagePath);
    // 再検証の完了は状態契約で区別できないので、期待する判定が現れるまで待つ (loadExamPackage の doc)。
    await expect(async () => {
      const v = await web.readVerdict(name);
      expect(v.temporal, JSON.stringify(v)).toBe('exam-t0');
    }).toPass({ timeout: 120_000 });
    await web.waitSettled();

    const after = await web.readVerdict(name);
    expect(after.status, JSON.stringify(after)).not.toBe('error');
    expect(after.temporal).toBe('exam-t0');
    // 束縛の内訳 (Signature / Package hash) は Web に data-* の契約が無いので見ない (2026-11-05 の決定)。
    expectWebCliParity([after], cli);
  });
});
