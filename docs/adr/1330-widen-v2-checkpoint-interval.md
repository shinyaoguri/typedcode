# ADR-1330: typing-proof@2 の署名チェックポイントの間隔を 200 イベント・20 秒に広げる

- **Status**: Accepted (ADR-0001 の N と T を `typing-proof@2` について改める。ハイブリッドトリガそのものは変えない)
- **Date**: 2026-12-24
- **Deciders**: @shinyaoguri
- **PR / Commit**: (#1330 を閉じる PR)

## Context

[ADR-0001](0001-hybrid-checkpoint-trigger.md) は、署名チェックポイント (cp) を「100 イベントか 10 秒」の早い方で作ると決めた。1 打鍵は約 5 イベントなので、打鍵中は約 20 打鍵ごとに署名を 1 つ取る。cp 1 つにつき、Worker への要求と KV の書き込みが 1 回ずつ要る。

検証側が疎と判定する閾値は 500 イベント・50 秒 ([ADR-0016](0016-anchoring-density-signal.md)) で、間隔はその 1/5 と細かい。間隔を広げても、次の保証は変わらない。

- **署名した後の書き換え**: ハッシュチェーンと署名で検出する。cp の間隔に依存しない (ADR-0001)
- **改造した editor**: 間隔を自由に選べるので、書き手の間隔は歯止めにならない。歯止めは検証側の閾値と、後付けの判定の許容差 (60 秒か 1%) が担う
- **実時間で台本を流す入力**: 間隔を詰めても防げない ([ADR-0068](0068-threat-model-and-drop-posw.md) の S1)

細かさが効くのは、正直な記録の余裕である。署名を取り損ねたときに疎と判定されにくくなり、記録が途切れたときの未署名の末尾が短くなる。

どこまで広げられるかを、合成した 90 分のイベント列で試算した (main `552aff79`。`shouldCreateCheckpoint` と `computeDensity` に通した)。実際の授業の打鍵ではない。

| 設定 | cp の数 (1.5 打鍵/秒・長く考える) | cp の数 (3 打鍵/秒) | cp の数 (5 打鍵/秒でほぼ打ち続ける) | 1 つ欠けると疎になる割合 (3 打鍵/秒) |
|---|---|---|---|---|
| 100 / 10 秒 | 212 | 463 | 1,278 | 0% |
| 100 / 30 秒 | 168 | 421 | 1,274 | 0% |
| 200 / 20 秒 | 126 | 252 | 637 | 8% |
| 250 / 20 秒 | 125 | 217 | 510 | 19% |
| 300 / 30 秒 | 100 | 176 | 425 | 70% |
| 600 / 60 秒 | 68 | 85 | 213 | 欠けなくても疎 |

## Considered Options

### Option A: 100 イベント・10 秒のまま
- Pros: 署名を続けて取り損ねても疎になりにくい
- Cons: 閾値に対して細かく、署名の要求と KV の書き込みが多い。通信の復旧後に溜まる cp も多い

### Option B: 時間だけを 30 秒に延ばす
- Pros: イベント数の余裕は変わらない
- Cons: 打鍵中はイベント数の条件が先に効くので、cp はほとんど減らない (5 打鍵/秒で 1,278 → 1,274)

### Option C: `typing-proof@2` だけ 200 イベント・20 秒にする
- Pros: cp の数が、長く考える人で約 6 割、打ち続ける人で約半分になる。1 つ欠けても 400 イベントで、イベント数の閾値に収まる
- Cons: 無操作を挟むと、1 つ欠けただけで時間の閾値を超えることがある

### Option D: 300 イベント・30 秒以上にする
- Pros: 署名がさらに減る
- Cons: 1 つ欠けると 600 イベントになり、閾値を超える。通信が 1 度乱れただけの正直な記録が疎になる

### Option E: すべての仕様を 200 イベント・20 秒にする
- Pros: 間隔が 1 組で済む
- Cons: legacy と `typing-proof@1` は、PoSW の処理待ちが署名で挟まれていないイベントの幅に加わる。8 倍遅い端末で 300 字をまとめて打った計測では、10 秒の間隔でも 44 秒まで伸びた (#684)。広げると 50 秒の閾値を超えうる

## Decision

**Option C を採る**。決め手は、休まず打っている間に署名を 1 つ取り損ねても疎にならない範囲で、最も署名を減らせること。

1. 間隔は、書き手の仕様の表 (`writerSpecs.ts` の `WriterSpec.checkpointCadence`) に持たせる。`TypingProof` に仕様の名前の分岐を足さない
2. legacy と `typing-proof@1` は 100 イベント・10 秒のまま
3. 検証側の閾値 (500 イベント・50 秒) と後付けの判定は変えない。`typing-proof@2` では、閾値は間隔の 2.5 倍になる
4. 最初のイベントに cp を作ること (#1175) は変えない
5. 受領を末尾に記録してよい時間の条件 (#1147) は、cp の間隔と同じ値を読む。`typing-proof@2` では 20 秒になる

## Consequences

### Positive

- `typing-proof@2` の署名の要求・KV の書き込み・proof に載る envelope が、試算で 4〜5 割減る
- 通信が切れている間に溜まる cp も減り、復旧後の送信が早く終わる

### Negative / Trade-offs

- 署名を 2 つ続けて取り損ねると、休まず打っていても疎になる (これまでは 5 つ続けて)。editor は失敗した署名を再送するので、疎になるのは、再送が尽きたか、届く前に提出したとき
- 最後の署名に失敗したときの未署名の末尾と、受領の記録が示す「この署名より後、次の署名より前」の幅が、最大で約 2 倍になる

### Follow-ups / 残課題

- 試算は合成データによる。実際の授業の記録で、疎になる記録が増えないことを確かめる ([#1332](https://github.com/shinyaoguri/typedcode/issues/1332)。決めた時点では、使える記録が無かった)
- `typing-proof@2` を既定にする (#1138) までは、本番の署名の数は変わらない

## References

- 実装: `packages/shared/src/typingProof/writerSpecs.ts` (`V2_CHECKPOINT_CADENCE`)、`packages/shared/src/typingProof/CheckpointManager.ts` (`setCadence`)
- テスト: `packages/shared/src/__tests__/typingProofV2Writer.test.ts`、`packages/shared/src/__tests__/typingProofV2CheckpointDensity.test.ts`
- [system-spec §4.5・§6.2](../system-spec.md)、[workers の KV の見積もり](../../packages/workers/docs/kv.md)
- [#1330](https://github.com/shinyaoguri/typedcode/issues/1330)、[#684](https://github.com/shinyaoguri/typedcode/issues/684)、[#1147](https://github.com/shinyaoguri/typedcode/issues/1147)、[#1175](https://github.com/shinyaoguri/typedcode/issues/1175)、[#1138](https://github.com/shinyaoguri/typedcode/issues/1138)
