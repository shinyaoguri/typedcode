import { test, expect } from '@playwright/test';
import { EditorApp, readProofEvents, readProofJson } from './helpers/app.js';
import type { ProofCheckpoint } from './helpers/app.js';
import { runVerifyCliWithVerdicts } from './helpers/verifyCli.js';

/**
 * シナリオ1 (happy path): /casual で実際にコードを打鍵 → export →
 * verify-cli が検証 pass。記録系 (editor) → 検証系 (shared/CLI) の round-trip が
 * 通ることを暗号的成果物で確認する基準テスト。
 *
 * verify-cli は既定の full モード (PoSW 全再計算) のまま実行する。E2E 全体で
 * 唯一の full positive control であり、他の spec が --mode fast に寄せても
 * PoSW を含む完全検証経路はここで担保される (AGENTS.md 不変条件 4)。
 * full で走ったことは `--analysis-bundle` の integrity が proven であることで確かめる
 * (fast は PoSW を再計算しないので partial になる。ADR-0031 / #1076)。
 *
 * 既定の新しいタブは typing-proof@1 (#937)。全イベントの PoSW が新仕様の 1,000 反復で、それを full で
 * 再計算して pass することもここで縛る (#611)。
 */
test('casual: 打鍵→export→CLI 検証が pass する', async ({ page }) => {
  const app = new EditorApp(page);
  await app.openCasualFresh();

  const initialCount = await app.eventCount();
  // 括弧 `()` `{}` を含む普通のコードを打鍵する。Monaco の自動閉じ等が複数文字挿入を
  // 起こすが、shared 側で「1 キー入力→複数文字」の正規入力を benign 扱いするので
  // (structuralEdit.ts)、全打鍵が自分の手なら Pure Typing: YES になるべき。
  // 短めの本体にして CI での full PoSW 再計算コストを抑える (回帰観点は括弧の有無)。
  const code = 'int f() {\n  return 0;\n}\n';
  await app.typeCode(code);

  // 打鍵がエディタとイベントチェーンに反映されている。
  expect(await app.editorValue()).toContain('int f()');
  expect(await app.eventCount()).toBeGreaterThan(initialCount);

  const zipPath = await app.exportAllTabs();
  const result = runVerifyCliWithVerdicts(zipPath);
  const events = await readProofEvents(zipPath);

  // ① チェーン検証が pass (exit 0)。
  expect(result.passed, result.stdout + result.stderr).toBe(true);
  // 純粋打鍵 (ペースト/ドロップなし) として記録されている。
  expect(result.verdicts[0]!.assurance.provenance.pureTyping).toBe(true);

  // ② proof ごとの判定 (`--analysis-json` の valid) も valid を返す。
  expect(result.verdicts.length).toBeGreaterThan(0);
  expect(result.verdicts[0]!.valid).toBe(true);

  // ③ 起動時ワンショット信号 (#132): environmentProbe (ADR-0007 Tier0 + ADR-0019 の
  // editorAssist 宣言) と screenShareOptOut (casual は既定オプトアウト = ADR-0015) が
  // チェーンに載っている。EventRecorder 生成 (Phase 4.9) より前に発火して無音ドロップ
  // していた回帰の検出器。
  const probe = events.find((e) => e.type === 'environmentProbe');
  expect(probe, 'environmentProbe recorded at startup').toBeDefined();
  expect(
    (probe!.data as { editorAssist?: unknown } | undefined)?.editorAssist,
    'editorAssist declaration present in environmentProbe'
  ).toBeTruthy();
  expect(
    events.some((e) => e.type === 'screenShareOptOut'),
    'screenShareOptOut recorded at startup (casual defaults to opt-out)'
  ).toBe(true);

  // ④ 時刻アンカリング (#228): `/api/checkpoint/sign` 経路が生きていて、署名済み
  // checkpoint envelope が実際に proof に載っている。ADR-0004 により未アンカーの proof も
  // valid なので、sign API が恒常 401 になっても export は console.warn だけで成功し
  // verify-cli も exit 0 を返す。ここで envelope そのものを見張らないと、時刻アンカリングの
  // 全損が E2E 緑のまま本番へ抜ける (rootAnchored / sessionStartToken は `/api/session/start`
  // 経路であり、close-tab-recovery.spec が担当する別経路)。
  const proof = (await readProofJson(zipPath)) as { checkpoints?: ProofCheckpoint[] };
  const signed = (proof.checkpoints ?? []).filter((cp) => cp.signature);
  expect(signed.length, 'at least one checkpoint carries a signed envelope').toBeGreaterThan(0);

  // envelope が中身のある応答であること (署名サービスが本当に応答した) の軽い確認。
  // **深追いはしない**: envelope が 1 つでも載っていれば ① の verify-cli が payload の
  // 全フィールド・鍵解決・署名・連鎖・root 一致まで厳密に検証し、壊れていれば exit 1 になる。
  // この spec が独自に守るのは「envelope が 1 つも無い」という verify-cli には見えない穴だけ。
  const envelope = signed[0]!.signature!;
  expect(envelope.keyId, 'signed checkpoint carries a keyId').toBeTruthy();
  expect(envelope.signature, 'signed checkpoint carries a signature').toBeTruthy();
  expect(envelope.payload?.serverTimestamp, 'server-side timestamp is the anchor itself').toBeTruthy();

  // ⑤ 最終イベントまで署名が届く正常系が降格しないことの番人 (#295)。temporal の anchored は
  // 「最後の署名 cp が最終イベントを指す」ことを条件にしたので、export 時の最終署名が proof に
  // 載らない (署名待ちが間に合わない・最終 cp の後にイベントが積まれる) と、正直な proof が
  // partial に落ちる。三層保証は `--analysis-bundle` の assurance (shared の deriveAssurance) で読む。typing-proof@1 の
  // 検証器も署名 cp の post-hoc の照合 (#320) を返すので (#939)、正直な proof は legacy と同じく anchored になる。
  // 条件そのもの (最後の署名 cp が最終イベントを指す) も proof から直接見る。
  expect(signed.at(-1)!.eventIndex, 'the last signed checkpoint points at the final event').toBe(events.length - 1);
  expect(result.verdicts[0]!.assurance.temporal, 'an honest session is anchored up to its final event').toBe(
    'anchored'
  );

  // ⑥ 既定の新しいタブは typing-proof@1 で、全イベントの PoSW が新仕様の 1,000 反復 (#937 / #611)。
  // ① の full がこの反復数で PoSW を再計算して pass している。再計算したことは integrity が proven であることで見る
  // (#1076)。fast も exit 0・valid のままで、反復数はイベントに書かれた値なので、① と下の反復数だけでは
  // 既定のモードが fast に変わっても気づけない (fast は integrity を proven に上げず partial にする。ADR-0031)。
  expect(
    result.verdicts[0]!.assurance.integrity,
    'the default (full) mode recomputes every PoSW, so integrity is proven rather than partial'
  ).toBe('proven');
  expect(result.verdicts[0]!.spec).toBe('typing-proof@1');
  expect(events.length).toBeGreaterThan(0);
  for (const event of events) {
    expect((event.posw as { iterations?: number } | undefined)?.iterations, `event ${String(event.type)}`).toBe(1000);
  }
});
