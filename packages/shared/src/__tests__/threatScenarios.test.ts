/**
 * 脅威モデルの評価シナリオ S1・S2 (ADR-0068 の決定 2。#1149) を、期待する結果と正直な対照の組で固定する。
 *
 * - **S1: 実時間の自動入力**。台本を人の速さに似せて正規の editor に流し、署名も記録しながら取る。
 *   整合性 `proven`・時刻 `anchored` になるのが**正しい結果**で、検証器の見落としではない。この 2 つの層が言うのは
 *   「記録は書き換えられていない」「記録はその時刻に存在した」までで、誰が打鍵を起こしたかは記録に無い。
 *   **検出できない条件**: 入力がブラウザの外 (OS の自動操作・USB 機器) から来て (信頼された打鍵として届く)、打鍵の間隔に
 *   揺らぎがある。下の S1 はこの手口の形で作る。効くのは SEB・監督・入力の由来の記録で、署名は効かない
 * - **S2: 時間を水増しした事後生成**。履歴を短い時間でまとめて作り、長い時間がかかったように時刻を書いて、後から署名を取る。
 *   署名の時刻はサーバが付けるので、申告した時刻とのずれ (post-hoc の疑い) か、疎な署名が出る。
 *   **検出できない条件**: 申告した時刻どおりの実時間をかけて署名を取った (S1 と同じになる)
 *
 * S1 と S2 は別々に評価し、片方の結果をもう片方の根拠にしない。**ここの proof はすべて合成で、結果は AI 利用や自動入力の
 * 検出率ではない** (検出率を言うには、条件と件数を書いた実測が要る。`docs/analysis-eval-protocol.md`)。分析の所見
 * (`src/analysis/`) も見ない: 合成した打鍵の間隔への所見は、間隔の作り方を測るだけで、手口の見分けやすさを示さない。
 *
 * 作り方は全部で同じにする。書き手 (`TypingProof` の typing-proof@2 モード) に仮想の時計で 60 分ぶんの打鍵を記録させ (PoSW は本物)、
 * 書き手が自分の周期で作った cp に署名する。S2 と正直な対照は同じ履歴を使い、違いは署名をいつ取ったかだけになる。
 */

import { beforeAll, describe, expect, it, vi } from 'vitest';
import {
  deriveAssurance,
  projectSpecResult,
  verifyProofBySpec,
  type AssuranceResult,
  type FullVerificationResult,
} from '../index.js';
import type { ExportedProofV2 } from '../types.js';
import { FULL_VERIFY_TIMEOUT_MS } from './fixtures/frozenProofFixtures.js';
import {
  TEST_ISSUED_AT,
  createTestKeys,
  insertAt,
  recordProof,
  sessionAnchor,
  signCheckpoints,
  testContext,
  type RecordingScript,
  type TestKeys,
} from './fixtures/recordedProofFixtures.js';

// `proven` は full でしか出ないので、どのテストも本物の PoSW を計算し直す。並列実行の負荷で既定の 5 秒を超えうる (#977)
vi.setConfig({ testTimeout: FULL_VERIFY_TIMEOUT_MS, hookTimeout: FULL_VERIFY_TIMEOUT_MS });

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const ISSUED_AT_MS = Date.parse(TEST_ISSUED_AT);

// ============================================================================
// 履歴: 短いまとまりを打っては考え込む 60 分 (書き手が最初の cp を作る 100 イベントを少し超える長さ)
// ============================================================================

const BACKSPACE = '\b';

/** S1: 台本をそのまま流した打鍵 (打ち間違いが無い) */
const SCRIPTED_BURSTS = ['int ', 'main(', 'void)', ' {\n', '  puts(', '"hi"', ');\n', '  return ', '0;\n', '}\n'];

/** 正直な対照: 人が打った想定の打鍵 (同じプログラムを、打ち間違いを直しながら書く) */
const HUMAN_BURSTS = ['int ', 'mian\b\b\bain(', 'void)', ' {\n', '  puts(', '"hi"', ');\n', '  return ', '0;\n', '}\n'];

const THINKING_MS = (60 * MINUTE) / (SCRIPTED_BURSTS.length - 1);

/** 打ち終わりの内容 (BACKSPACE は直前の 1 文字を消す) */
function typedContent(bursts: readonly string[]): string {
  let content = '';
  for (const char of bursts.join('')) content = char === BACKSPACE ? content.slice(0, -1) : content + char;
  return content;
}

/** 打鍵 1 回の記録の値。信頼された打鍵なので、editor と同じく `isTrusted` は付かない (OS や USB 機器からの入力でも同じ) */
function keyData(char: string) {
  const key = char === BACKSPACE ? 'Backspace' : char === '\n' ? 'Enter' : char;
  return { key, code: key, modifiers: { shift: false, ctrl: false, alt: false, meta: false } };
}

/** 打鍵を keyDown → 編集 → keyUp で記録する。間隔と押す長さには揺らぎを付ける (乱数は使わず、何回目の打鍵かで決める) */
function typeBursts(bursts: readonly string[]): RecordingScript {
  return async (tp) => {
    await tp.recordLanguageSet('c');
    let length = 0;
    let strokes = 0;
    for (const [i, burst] of bursts.entries()) {
      if (i > 0) vi.advanceTimersByTime(THINKING_MS);
      for (const char of burst) {
        vi.advanceTimersByTime(60 + ((strokes * 67) % 140));
        await tp.recordEvent({ type: 'keyDown', data: keyData(char) });
        if (char === BACKSPACE) {
          length--;
          await tp.recordEvent({
            type: 'contentChange',
            inputType: 'deleteContentBackward',
            data: '',
            rangeOffset: length,
            rangeLength: 1,
            edit: { kind: 'delete', group: tp.nextEditGroup(), replacementSource: null },
          });
        } else {
          await tp.recordEvent(insertAt(length, char));
          length++;
        }
        vi.advanceTimersByTime(50 + ((strokes * 29) % 70));
        await tp.recordEvent({ type: 'keyUp', data: keyData(char) });
        strokes++;
      }
    }
  };
}

let keys: TestKeys;
let scriptedHour: ExportedProofV2;
let humanHour: ExportedProofV2;

/** token の発行から 60 分ぶんの履歴を記録する。時計は仮想なので数秒で終わる (S2 の攻撃者がすることでもある) */
async function recordHour(bursts: readonly string[]): Promise<ExportedProofV2> {
  const anchor = await sessionAnchor(keys);
  vi.useFakeTimers({ toFake: ['Date', 'performance'], now: ISSUED_AT_MS });
  try {
    return await recordProof('class', anchor, typeBursts(bursts), typedContent(bursts));
  } finally {
    vi.useRealTimers();
  }
}

beforeAll(async () => {
  keys = await createTestKeys();
  // 仮想の時計はグローバルなので、並行には記録しない
  scriptedHour = await recordHour(SCRIPTED_BURSTS);
  humanHour = await recordHour(HUMAN_BURSTS);
});

// ============================================================================
// 署名: シナリオの違いはここだけ
// ============================================================================

const eventMsAt = (proof: ExportedProofV2, eventIndex: number): number => proof.proof.events[eventIndex]!.timestamp;
const checkpointIndexes = (proof: ExportedProofV2): number[] => proof.checkpoints!.map((cp) => cp.eventIndex);

/** `eventIndexes` の cp に、`serverMsAt` が返すサーバ時刻で署名する (firstSeenAt は worker と同じく最初の署名の時刻) */
function signAt(
  proof: ExportedProofV2,
  eventIndexes: number[],
  serverMsAt: (eventIndex: number, i: number) => number
): Promise<ExportedProofV2> {
  return signCheckpoints(proof, keys.checkpoint, {
    eventIndexes,
    firstServerTime: new Date(serverMsAt(eventIndexes[0]!, 0)).toISOString(),
    mutate: (payload, i) => {
      const serverMs = serverMsAt(payload.eventIndex, i);
      payload.clientTimestamp = new Date(serverMs - 50).toISOString();
      payload.serverTimestamp = new Date(serverMs).toISOString();
    },
  });
}

/** 記録しながら: イベントの時刻の 1 秒後に署名が付く */
const signWhileRecording = (proof: ExportedProofV2, eventIndexes = checkpointIndexes(proof)) =>
  signAt(proof, eventIndexes, (eventIndex) => ISSUED_AT_MS + eventMsAt(proof, eventIndex) + SECOND);

/** 後からまとめて: 5 秒で作った履歴に、続く 5 秒ですべての署名を取る */
const signAfterwards = (proof: ExportedProofV2) => {
  const eventIndexes = checkpointIndexes(proof);
  const stepMs = (5 * SECOND) / (eventIndexes.length - 1);
  return signAt(proof, eventIndexes, (_, i) => ISSUED_AT_MS + 5 * SECOND + i * stepMs);
};

// ============================================================================
// 検証: 公式の Web・CLI と同じ経路 (公開の入口 → 写し → 三層保証)
// ============================================================================

interface Verdict {
  result: FullVerificationResult;
  assurance: AssuranceResult;
}

/** verify-cli `verify.ts` と同じ写像 (試験・スクリーンショット・分析は無い) */
async function verify(proof: ExportedProofV2): Promise<Verdict> {
  const spec = await verifyProofBySpec(proof, testContext(keys, { mode: 'full' }));
  const { result, postHocUnchecked } = projectSpecResult({ proof, events: proof.proof.events, spec });
  const signed = result.signedCheckpoints;
  const assurance = deriveAssurance({
    evaluated: spec.support.status === 'supported',
    metadataValid: result.metadataValid,
    chainValid: result.chainValid,
    rootAnchored: result.rootAnchored ?? false,
    signedCheckpoints: signed && {
      anchored: signed.anchored,
      valid: signed.valid,
      sparse: signed.density?.sparse,
      postHocSuspected: signed.temporal?.postHocSuspected,
      terminal: signed.coverage.terminalAnchored,
    },
    sessionTokenMismatch: result.sessionTokenMismatch ?? false,
    isPureTyping: result.isPureTyping,
    poswSkipped: result.poswSkipped ?? false,
  });
  // 照合していないものを「事後の一括署名ではない」と読まない (アプリと同じ安全網)
  const temporal = postHocUnchecked && assurance.temporal === 'anchored' ? 'partial' : assurance.temporal;
  return { result, assurance: { ...assurance, temporal } };
}

const levelsOf = ({ assurance }: Verdict) => ({ integrity: assurance.integrity, temporal: assurance.temporal });

/** S2 の所見: 署名の時刻とのずれ (post-hoc の疑い) と、疎な署名 */
const signingFindingsOf = ({ result }: Verdict) => ({
  postHocSuspected: result.signedCheckpoints?.temporal?.postHocSuspected,
  sparse: result.signedCheckpoints?.density?.sparse,
});

describe('S2: an hour of history made at once and signed afterwards (ADR-0068)', () => {
  let forged: Verdict;

  beforeAll(async () => {
    forged = await verify(await signAfterwards(humanHour));
  });

  it('suspects post-hoc signing when every checkpoint of the claimed hour is signed within five seconds', () => {
    // 出るのは時刻のずれだけ。cp は書き手の周期どおりに揃っているので、疎にはならない
    expect(signingFindingsOf(forged)).toEqual({ postHocSuspected: true, sparse: false });
  });

  it('measures a lead of the claimed hour less at most the ten seconds the server saw', () => {
    const claimedMs = humanHour.proof.events.at(-1)!.timestamp - humanHour.proof.events[0]!.timestamp;
    const temporal = forged.result.signedCheckpoints?.temporal;
    expect(claimedMs).toBeGreaterThanOrEqual(60 * MINUTE);
    expect(temporal?.serverSpanMs).toBe(5 * SECOND);
    // token の発行から最後の署名までの 10 秒を引いた値が下限 (リードは署名した点のうちの最大なので、これより少し大きい)
    expect(temporal?.maxEventLeadMs).toBeGreaterThanOrEqual(claimedMs - 10 * SECOND);
  });

  it('lowers only the temporal level to partial, because the chain and the signatures themselves are genuine', () => {
    expect(levelsOf(forged)).toEqual({ integrity: 'proven', temporal: 'partial' });
  });

  it('reports sparse signing when the forger waits out the claimed time but signs only the first and last checkpoint', async () => {
    const indexes = checkpointIndexes(humanHour);
    const verdict = await verify(await signWhileRecording(humanHour, [indexes[0]!, indexes.at(-1)!]));
    // 署名の時刻は申告と合うので、ずれは出ない。間のイベントが署名に挟まれていないことだけが出る
    expect(signingFindingsOf(verdict)).toEqual({ postHocSuspected: false, sparse: true });
  });

  it('finds neither post-hoc nor sparse signing when the same hour was signed while it was recorded (honest control)', async () => {
    const verdict = await verify(await signWhileRecording(humanHour));
    expect(signingFindingsOf(verdict)).toEqual({ postHocSuspected: false, sparse: false });
  });
});

describe('S1: a script typed in real time from outside the browser (ADR-0068)', () => {
  it('derives proven integrity and an anchored time, which is the correct result because neither layer says who typed', async () => {
    // 正しい結果として固定する。検出できない条件 (ブラウザの外からの入力で、間隔に揺らぎがある) はファイルの先頭に書いた
    const verdict = await verify(await signWhileRecording(scriptedHour));
    expect(levelsOf(verdict)).toEqual({ integrity: 'proven', temporal: 'anchored' });
  });

  it('derives the same levels for a person typing the same program, so these layers cannot tell the two apart (honest control)', async () => {
    const verdict = await verify(await signWhileRecording(humanHour));
    expect(levelsOf(verdict)).toEqual({ integrity: 'proven', temporal: 'anchored' });
  });
});
