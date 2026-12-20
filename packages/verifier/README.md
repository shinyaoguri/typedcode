# @typedcode/verifier

TypedCode の proof を 1 件検証する入口 (private。npm へはまだ公開しない。配布は #813 で保留)。

公式の検証器 (verify の Web と verify-cli) は、proof の検証をこのパッケージ経由で行います。中身は shared の仕様別の入口 (`verifyProofBySpec`) で、ここは次のことを足します。

- 信頼 (公式の鍵の一覧と、時刻の証拠に数える環境) と評価時刻を、**必須の明示的な入力**として受け取る。通信も時計の読み取りもしない
- 結果を、仕様ごとの内訳を持たない公開の型に写し、総合判定 (`decision`) と機械用の理由 (`reasons`) を足す
- 問題パッケージの束縛は、渡されたパッケージを自分で検証した結果だけで決める (「束縛は検証済み」と申告する口を持たない。ADR-0054 §1)

## 使い方

```ts
import { officialTrustSnapshot, verifyProof } from '@typedcode/verifier';

const result = await verifyProof(JSON.parse(proofJson), {
  trust: officialTrustSnapshot(),
  evaluationTime: new Date().toISOString(),
  mode: 'full',
  // 任意: policy (受理方針)・examPackage (JSON.parse した問題パッケージ)・limits・signal・onProgress
});

if (result.decision !== 'accepted') console.log(result.reasons);
```

`officialTrustSnapshot()` は、既定では本番の Worker の鍵 (と手元の開発用の鍵) だけを時刻の証拠に数えます。他の環境の鍵は、次の項目で 1 つずつ足します。どちらも既定は `false` で、互いに独立です (片方を足しても、もう片方の環境の鍵は数えません)。足さない環境の鍵で署名された証拠は「無い」扱いになり、失敗にはなりません。

| 項目 | 足す鍵 |
|---|---|
| `allowStagingKeys` | staging の Worker の鍵 (#321) |
| `allowBetaKeys` | beta 環境 (https://beta.typedcode.dev) の Worker の鍵 (#845) |

`decision` は次の 4 つです。

| 値 | 意味 |
|---|---|
| `accepted` | 検査に通り、受理方針も満たす |
| `rejected` | 検査に落ちたか、受理方針に違反した (`reasons` に検査名とコード) |
| `unsupported` | 対応していない版・構造 (検査していない。改ざんとは言わない) |
| `not-evaluated` | `limits` を超えたので検査していない |

## 入口

| 入口 | 中身 |
|---|---|
| `@typedcode/verifier` | 公開の入口。`verifyProof`・`officialTrustSnapshot`・`VERIFIER_RESULT_SCHEMA`・`REGISTERED_SPECS` と公開の型 |
| `@typedcode/verifier/legacy-view` | 公式アプリの既存の表示が shared の結果 (`detail` 付き) と events を読むための、移行期間用の入口。**公開の契約ではない** (#813 の配布物に入れない) |

## 開発

```bash
npm run typecheck -w @typedcode/verifier
npm run test:run -w @typedcode/verifier
npm run test:coverage -w @typedcode/verifier
```

## 依存関係

版は各パッケージの `package.json` を参照してください (README には書き写しません)。

| パッケージ | 用途 |
|---------|---------|
| @typedcode/shared | 仕様別の検証の入口・公式の鍵の registry・型 |
