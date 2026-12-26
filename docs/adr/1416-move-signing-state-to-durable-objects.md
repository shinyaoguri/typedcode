# ADR-1416: 時刻署名の状態をセッション単位の Durable Objects へ移す

- **Status**: Accepted (実装は段階ごとの Issue で進める。production の切り替えは、その前にメンテナの確認を取る)
- **Date**: 2026-12-26
- **Deciders**: @shinyaoguri
- **PR / Commit**: #1416 を閉じる PR

## Context

`/api/checkpoint/sign` は、署名 1 回につき KV を 1 回読み、1 回書く (`session:{sessionId}:{tabId}`)。ADR-0027 は Durable Objects への移行 (同 ADR の Option C) を条件つきで据え置き、#1014 はその条件が観測されていないとして見送った。

2026-12-26 に、メンテナが「無料で全国の大学に使われる規模を目指し、費用はできるだけ抑える」という目標を置き、移行の設計を先に用意することにした。この ADR はその設計で、観測された障害への対応ではない。

いまの作りの制約は 2 つある。

1. **費用の大半が KV の書き込み**。下の試算で、月 10 万人のとき全体の約 86%
2. **KV は結果整合**。別の拠点への反映に最大 60 秒ほどかかる。そのため `firstSeenAt` の分裂 (#151) を避ける 409、2 回目以降の保存の失敗を 200 で返す扱い、数え漏れのあるタブ台帳を持っている ([kv.md](../../packages/workers/docs/kv.md))

前提として保つもの: 冪等な再送 (ADR-0003)、token を前提とする入口 (ADR-0027)、最後の署名から 30 日の継続 (#1010)、`sessionId` ごとの頻度の上限 (#1328)、1 つ前の editor と組み合わせて動くこと (workers の不変条件 10)。要求と応答の形・エラーコード・署名の間隔は変えない。

## Considered Options

### 費用の比較

月あたり、米ドル。**机上の試算で、負荷試験や請求の実績ではない**。

| 1 か月の利用者 | 署名の数 | A: KV のまま | B: Durable Objects | C: 状態を持たない |
|---|---|---|---|---|
| 1,000 | 218 万 | 11 | 5 | 5 |
| 10,000 | 2,176 万 | 119 | 12 | 9 |
| 100,000 | 2 億 1,760 万 | 1,268 | 298 | 77 |
| 300,000 | 6 億 5,280 万 | 3,823 | 990 | 227 |

- 利用の仮定: 1 人が月 8 コマ、1 コマ 90 分、1 タブ、`typing-proof@2` で 1 コマ 272 署名 (20 秒ごと)。Worker の CPU は 1 要求 2 ms (手元の計測は署名と検証で約 0.31 ms。余裕を見た値)
- B の仮定: 1 署名で行の書き込み 1、Durable Object の稼働 20 ms、1 セッションの保存 16 KB、期限の処理に要求 2・行 4、移行の間だけ使う KV の書き込み 2
- どの案にも Workers Paid の基本料 5 ドルと、Worker の要求・CPU を含む。ログ (#1412)・静的な配信・R2 は含めない
- 料金 (公式の文書。2026-12-26 に確認): [KV](https://developers.cloudflare.com/kv/platform/pricing/) は書き込み 100 万回あたり 5.00 (月 100 万回まで込み)・読み取り 0.50 (1,000 万回まで込み)。[Durable Objects](https://developers.cloudflare.com/durable-objects/platform/pricing/) は要求 100 万回あたり 0.15 (100 万回まで込み)・稼働 100 万 GB-s あたり 12.50 (40 万 GB-s まで込み。128 MB で計算し、100 万単位に切り上げ)・行の書き込み 100 万あたり 1.00 (5,000 万まで込み)・保存 1 GB-月 0.20 (5 GB まで込み)

10 万人のときの振れ幅:

| 仮定を変える | A | B |
|---|---|---|
| 試験の `typing-proof@1` (10 秒ごと。540 署名) | 2,520 | 618 |
| 1 人 3 タブ | 3,821 | 982 |
| 1 人 16 コマ | 2,546 | 637 |
| 稼働が 1 署名 100 ms / 500 ms | — | 323 / 460 |

どの仮定でも B は A の約 4 分の 1 になる。**いまの 1 大学 (1,000 人の行) では差が月数ドル**なので、費用だけを理由に急ぐ必要は無い。

### Option A: KV のまま

- Pros: 変更が無い。1 つのセッションが特定の拠点に依存しない
- Cons: 上の 2 つの制約が残る。書き込みを間引けば安くなるが、間引いた分の再送を見分けられず、冪等 (ADR-0003) が崩れる

### Option B: セッション単位の Durable Objects (SQLite)

`sessionId` ごとに 1 つの Durable Object を置き、判定・署名・保存を 1 か所で順に行う。

- Pros: 費用が下がる。`firstSeenAt` の分裂とタブの数え漏れが無くなり、応答した署名は必ず保存済みになる
- Cons: 1 つのセッションが 1 か所の Durable Object に依存する。設定と切り戻しの手順が増える。class を足した配信より前へは `wrangler rollback` で戻せない

### Option C: 状態を持たない署名

クライアントが直前の署名済み cp を送り、Worker はその署名を確かめて次を発行する。

- Pros: 最も安く、保存先の障害が無い
- Cons: **同じ cp から 2 つの続きを作れる**。過去の cp へ戻って別の記録に枝分かれさせても、サーバは断れない。いまは index の単調性で断っている。要求の形も変わる

記録の保証を弱めてまで選ぶ額の差ではないので、採らない。

## Decision

**Option B を採る。** 決め手は、記録の保証を弱めずに費用を約 4 分の 1 にでき、いま例外として扱っている KV の結果整合の問題も同時に無くなること。

**実装は、規模が大きくなるのを待たずに始める** (2026-12-26、メンテナの決定)。いまの規模での節約は月数ドルなので、待つ案 (2 校目の利用が決まる・KV の書き込みの請求が月 20 ドルを超える・ADR-0027 の再評価の条件を観測する、のどれかまで) も示したうえで選ばれた。利用者が少ないうちに切り替えれば、進行中のセッションへの影響が小さい。

### 構成

```
Worker (いまのまま)                         Durable Object (sessionId ごと)
 1 本文の形                                  5 記録の読み取り (無ければ移行の間は KV から)
 2 token の検証                              6 続きの署名の検査・タブ数の上限
 3 署名鍵の解決                              7 再送・衝突・単調性・件数
 4 頻度の上限 (#1328) ── RPC 1 回 ──────▶    8 時刻の決定と署名
 応答 ◀──────────────────────────────────    9 保存 (確定するまで応答は出ない)
```

- **単位は `sessionId`**。タブごとに分けると、タブ数の上限に別の台帳が要る。1 セッションの要求は、タブが 64 でも 1 秒に数件で、1 つの Durable Object の目安 (1 秒 1,000 件) に対して十分小さい
- **1〜4 は Worker に残す**。token の無い要求と上限を超えた要求で、Durable Object を起こさない (起こすと 1 回ごとに課金される)
- **判定は `signingDecisions.ts` をそのまま使う**。純粋関数なので、保存先が変わっても規則は 1 つのまま
- **署名は Durable Object の中で行う**。外で署名すると「予約」と「確定」の 2 往復になる
- **5〜9 を 1 件ずつ直列にする**。Durable Object が自動で割り込みを防ぐのは保存先の操作の間だけで、[署名のような他の非同期処理の間は別の要求が割り込む](https://developers.cloudflare.com/durable-objects/best-practices/rules-of-durable-objects/)。何もしないと、同時に届いた同じ cp に 2 つの署名が出る (ADR-0003 の事故と同じ形)。Durable Object の中に Promise の待ち行列を 1 本置く
- **保存は `tab:{tabId}` の 1 行**に、いまの record と同じ形で置く。索引を付けない (索引の更新も 1 行と数えられる)
- **書き込みの確定を待たずに応答する設定 (`allowUnconfirmed`) は使わない**。既定では、保存に失敗すると[オブジェクトが作り直され、応答の代わりにエラーになる](https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/)。Worker はそれを 503 `SESSION_STATE_UNAVAILABLE` にし、editor は今の再送で取り直す

### 場面ごとの振る舞い

| 場面 | いま (KV) | 移した後 |
|---|---|---|
| 応答を失った後の、同じ index の再送 | 前回の envelope を返す。直前の保存に失敗していると別の署名になる | 前回の envelope を返す。応答した署名は保存済み |
| 同じ cp が同時に 2 つ届く | 両方に別の署名が出うる | 2 つ目は 1 つ目の envelope を返す |
| 同じ index で内容が違う | 409 `CHECKPOINT_CONFLICT` | 同じ |
| 複数タブの同時開始 | 台帳の更新が競合し、64 を超えうる | 正確に 64 で止まる。`firstSeenAt` はタブごとのまま |
| 保存の失敗 | 初回は 503、2 回目以降は 200 で返して記録が古いまま残る | どの回も 503。記録は前の状態のまま |
| Durable Object の再起動・配信の更新 | — | 保存先に触れる途中の要求はエラーになり、再送で続く。メモリだけに状態を持たない |
| 拠点の切り替え | 最大 60 秒ほど 409 `SESSION_RECORD_MISSING` | 同じ Durable Object に届くので起きない。往復が延びることはある |
| 時計が戻る | 前回の `serverTimestamp` +1 ms にする | 同じ処理を残す (別の機械で再起動しうるため) |
| 30 日を過ぎて再開 | 409 `SESSION_RECORD_MISSING` | 同じ。意味が「期限切れ」だけになる |
| Durable Object に届かない | — | 503。editor が再送し、直るまで未署名のまま残る。編集と書き出しは止まらない |

### 期限と削除

- 署名のたびに期限を書き直すと、行の書き込みが 2 倍になる。最初の署名でアラームを 1 回だけ 30 日後に置き、鳴ったときに全タブの最後の署名を見る。30 日たっていなければ、その日まで置き直す
- 30 日たっていれば `deleteAlarm()` と `deleteAll()` で消す。`compatibility_date` が 2026-02-24 より前だと、[`deleteAll()` はアラームを消さない](https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/) (いまは 2025-12-26)
- アラームは同じ回が 2 度動きうるので、2 度動いても結果が変わらないようにする
- 期限の判定は署名の要求のときにも行う。アラームが遅れても、30 日を過ぎた記録で署名を続けない

### 設定

| 環境 | 変更 |
|---|---|
| dev | `wrangler.toml` と、メンテナの手元の版 (skip-worktree) に binding と class。`npm run doctor` が不足を案内する |
| staging・beta・production | `durable_objects.bindings` と class の宣言 (SQLite)。切り替えの `CHECKPOINT_STORE` (`kv` / `durable-object`) を `[vars]` に置く。環境ごとに別の Worker なので、保存先も分かれる |

`locationHint` は使わない。既定では最初の要求に近い拠点に置かれ、後から移らない。教室の授業はその前提に合う。

## 移行

| 段階 | すること | ここから戻せる先 |
|---|---|---|
| 0 | class と binding だけを配信する。署名は KV のまま | **これより前の版へ `wrangler rollback` できない** ([公式の制限](https://developers.cloudflare.com/workers/versions-and-deployments/rollbacks/))。だから振る舞いを変えない配信に分ける |
| 1 | staging、beta、production の順に `CHECKPOINT_STORE = durable-object` にする。Durable Object に記録の無いタブは、KV の記録を 1 回読んで引き継ぐ。**タブの最初の署名だけは KV にも書く** | `CHECKPOINT_STORE = kv` に戻す |
| 2 | production の切り替えから 30 日以上たち、KV に生きた記録が無くなったら、KV の読み書きを外す | 段階 1 の版 |
| 3 | KV の namespace を消す (メンテナの操作) | 戻せない |

- **進行中のセッション**: KV から `firstSeenAt` を引き継ぐので、署名は切れない。editor の変更は要らない
- **切り替えの直後に KV が古い値を返す場合**: 記録が古くても、連番は進むので署名は続く。記録がまだ見えなければ 409 `SESSION_RECORD_MISSING` を返し、**見えなかったことは保存しない**。editor は伝播の遅れとして再送する
- **段階 1 から戻したとき**: KV の記録は、最初の署名か切り替えの時点のもの。`firstSeenAt` が同じなので署名は続く。最初の署名を KV にも書かないと、切り替え後に始めたタブは戻した時点で 409 になり、署名が止まる。戻した後は、その間の件数の上限が甘くなり、過去の index への枝分かれを一時的に断れない。その後で再び切り替えると、Durable Object には戻す前の古い記録がある。`firstSeenAt` は同じで、editor の index はその記録より先へ進んでいるので、署名は続く。戻していた間の分だけ件数が少なく数えられ、切り替えの瞬間に応答を失った再送だけは、前回と違う envelope になりうる
- 段階 1 の費用は、KV の読み書きがタブごとに 1 回ずつ増えるだけで、上の試算に含めてある

## Consequences

### Positive

- 月 10 万人で約 1,270 ドルから約 300 ドルになる (試算)
- #151 の分裂、台帳の数え漏れ、保存の失敗を 200 で返す扱いが無くなる
- `sessionId` ごとの厳密な頻度の上限を、必要になれば同じ場所に置ける

### Negative / Trade-offs

- 1 つのセッションが 1 か所に依存する。その拠点の障害の間は、そのセッションだけ署名が遅れる
- 保存の失敗がどの回も 503 になるので、障害の間の再送が増える
- 段階 0 より前へは、コードだけの切り戻しができない
- 単体テストは模擬の保存先で書けるが、割り込み・再起動・アラームは本物の実行環境でしか確かめられない。テストの土台が 1 つ増える

### 実装のときに測って確かめること

試算と設計の前提なので、段階 1 を staging から先へ進める条件にする。staging で測った結果 (2026-12-26。値と条件は [#1454](https://github.com/shinyaoguri/typedcode/issues/1454)): 行の書き込みは 1 署名で 1。稼働は 1 要求の平均で約 70 ms だが、セッションの最初の要求が 4 分の 1 を占める短い計測で、そのまま当てはめても 10 万人で月 約 311 ドル (上の表の 298 ドルに対して) と、結論は変わらない。アラームでの削除は手元の workerd で確かめただけで、staging では最初の期限 (切り替えの 30 日後) が来ていない。

- 1 署名あたりの稼働時間 (仮定 20 ms) と、行の書き込みの数 (仮定 1)
- 日本の教室からの往復の時間。初回と 2 回目以降
- 同じ cp を同時に送ったとき、envelope が 1 種類だけになること
- 配信の更新とオブジェクトの再起動をはさんでも、連番・`firstSeenAt`・`serverTimestamp` が崩れないこと
- KV からの引き継ぎと、KV への切り戻しの後に、verify-cli が proof を通すこと
- アラームで記録が消え、保存量が増え続けないこと。`deleteAll()` が行の書き込みに数えられる量

公開環境への負荷試験は、[load.md](../../packages/workers/docs/load.md) の条件をメンテナが決めて承認するまで行わない。

### Follow-ups / 残課題

- 段階 0〜3 を、それぞれ Issue にして進める

## References

- [`checkpoint.ts`](../../packages/workers/src/checkpoint.ts)・[`signingDecisions.ts`](../../packages/workers/src/signingDecisions.ts)
- [ADR-0003](0003-idempotent-signing-retry.md)・[ADR-0027](0027-checkpoint-sign-requires-session-token.md)・[ADR-1330](1330-widen-v2-checkpoint-interval.md)
- #1014・#151・#1010・#1328・#1329・#1412
- Cloudflare の公式の文書 (2026-12-26 に確認): [料金](https://developers.cloudflare.com/durable-objects/platform/pricing/)・[上限](https://developers.cloudflare.com/durable-objects/platform/limits/)・[寿命](https://developers.cloudflare.com/durable-objects/concepts/durable-object-lifecycle/)・[アラーム](https://developers.cloudflare.com/durable-objects/api/alarms/)・[置き場所](https://developers.cloudflare.com/durable-objects/reference/data-location/)・[class の宣言](https://developers.cloudflare.com/durable-objects/reference/durable-objects-migrations/)
