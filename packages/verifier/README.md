# @typedcode/verifier

TypedCode の proof 1 件と、提出物 (エディタが書き出した ZIP など) を検証し、記録を再生する入口 (private。npm へはまだ公開しない。配布は #813 で保留)。

公式の検証器 (verify の Web と verify-cli) は、proof の検証をこのパッケージ経由で行います。中身は shared の仕様別の入口 (`verifyProofBySpec`) で、ここは次のことを足します。

- 信頼 (公式の鍵の一覧と、時刻の証拠に数える環境) と評価時刻を、**必須の明示的な入力**として受け取る。通信も時計の読み取りもしない
- 結果を、仕様ごとの内訳を持たない公開の型に写し、総合判定 (`decision`) と機械用の理由 (`reasons`) を足す
- 提出物を 1 回だけ読み、proof のファイルごとに結論を出す。同梱ソースの照合と、スクリーンショットの集計も返す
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

### 提出物を検証する

```ts
import { readFile } from 'node:fs/promises';
import { officialTrustSnapshot, verifySubmission } from '@typedcode/verifier';

const result = await verifySubmission(await readFile('export.zip'), {
  trust: officialTrustSnapshot(),
  evaluationTime: new Date().toISOString(),
  mode: 'full',
  // 任意: verifyProof と同じもの・onFileProgress・onFileResult・limits (maxEntries / maxTotalBytes / maxEvents)
});

if (result.status === 'unreadable') console.log(result.code);
else for (const file of result.files) console.log(file.path, file.decision);
```

`onFileResult` を渡すと、ファイル 1 件の結果が決まるたびに受け取れます。証明として読めたファイルは検証が終わるたびに検証の順 (パスの昇順) で、読めなかったファイルはその後に届きます。Promise を返すと、解決するまで次のファイルの検証へ進みません。

入力は次のどれかです。ZIP か JSON かは、拡張子ではなく中身で見分けます。

| 入力 | 読むもの |
|---|---|
| ZIP のバイト列 (`Uint8Array`) | `*_proof.json`・同梱ソース・`screenshots/` |
| proof の JSON 単体のバイト列 (`Uint8Array`) | その proof だけ |
| パスとバイト列の組の列 (`{ path, bytes }[]`。フォルダ用) | ZIP と同じ |
| `readSubmission` の返した `SubmissionContainer` | 読み終わったもの (もう一度は読まない) |

読めない提出物は `status: 'unreadable'` になり、reject しません (`readSubmission` は同じコードの `SubmissionReadError` で reject します)。`signal` で中断したときだけ、どちらも `signal.reason` で reject します。

| `code` | 意味 |
|---|---|
| `invalid-zip` | ZIP として壊れている |
| `max-entries-exceeded` | ファイルの数が上限を超える (既定 5000) |
| `max-total-bytes-exceeded` | 展開後のバイト数の合計が上限を超える (既定 256 MiB。JSON 単体にも掛かる) |
| `invalid-json` | ZIP ではなく、JSON としても読めない |
| `not-a-proof` | JSON だが、証明の形でない |
| `no-proof` | ZIP・フォルダに `*_proof.json` が 1 件も無い |

読めた提出物の `files` には、`*_proof.json` のファイルごとに結果が 1 つずつ入ります (パスの昇順)。

- **`decision`**: そのファイルの結論。`verifyProof` の 4 つの値に、証明として読めない `unreadable` を足したもの。proof が `accepted` でも、同梱ソースの照合が失敗か、提出物に改ざんされた画像があれば `rejected` になる
- **`proof`**: `verifyProof` の結果。同梱ソースの不一致も画像の改ざんも proof の改ざんではないので、ここは変わらない
- **`source`**: 同梱ソースの照合。`match` / `mismatch` / `missing-source` / `ambiguous` / `uncheckable` と、重さ (`severity`)。JSON 単体は `not-checked`

全体の `decision` が `accepted` になるのは、全ファイルが `accepted` のときだけです。`orphanSources` は、どの proof とも対にならなかったファイルです。

**改ざんされたスクリーンショットが 1 枚でもあれば (`screenshots.tampered` が 1 以上)、受理できる proof も含めて、提出物の全ファイルが `rejected` になります** (verify-cli・検証 Web と同じ)。理由は `screenshots` の件数で読めます。欠けた画像 (`missing`) と、チェーンの記録だけが残る画像 (`chainOnly`。一覧から消された疑い) は警告で、結論に入りません。画像があることを受理の要件にする口 (verify-cli の `--require-screenshots` に当たる) も持たないので、要件にする呼び出し側は件数を見て決めてください。画像が無い提出物は `not-checked` です。

結果に入る未信頼の文字列は、提出物の中のパスだけです。表示するときは無害化してください。

## 記録を再生する

`@typedcode/verifier/replay` は、proof のイベント列から、書いている途中の任意の時点の文書を組み立てます。検証とは独立に使え、**再生できることは検証の合格を意味しません**。

```ts
import { openReplay } from '@typedcode/verifier/replay';

const opened = openReplay(JSON.parse(proofJson), { documentId: 'main_proof.json' });
if (opened.status === 'unavailable') {
  console.log(opened.code, opened.eventIndex); // 対応していない版か、構造が不正
} else {
  const { replay } = opened;
  const state = replay.at(100); // 先頭から 100 件を適用した状態 (0 は空の文書)
  if (state.status === 'exact') console.log(state.content);

  for (const { event, edit } of replay.frames()) console.log(event.index, event.type, edit);
  console.log(replay.conclusion().status);
}
```

| 関数 | すること |
|---|---|
| `openReplay(proof, options?)` | proof 1 件を開く。検証はしない (`verification.status` は `not-verified`) |
| `verifyAndOpenReplay(proof, verifyOptions, options?)` | 検証し、検証したのと同じ複製を開く。`verification.result` に `verifyProof` と同じ結果が入る。検証に落ちた proof も開くので、合格かは `result.decision` を見る |
| `openSubmissionReplays(container, options?)` | `readSubmission` で読んだ提出物の proof ごとに、独立した再生を返す |

最後まで再生した結論 (`conclusion()`) は次の 4 つです。

| 値 | 意味 |
|---|---|
| `complete` | すべて再現でき、最後の文書が `proof.content` と一致する |
| `content-mismatch` | すべて再現できたが、`proof.content` と違う (`mismatchOffset` が最初に違う位置) |
| `stopped` | 適用できないイベントで止まった (`gap` に index と理由)。そこから先の位置は文書を返さない |
| `partial` | `allowPartial: true` で続けた。`gap.fromEventIndex` のイベントから先は再現できていない |

- **順序は記録の index だけで決めます**。同じ時刻や逆行する時刻でも並べ替えません。複数の proof の間の前後は決めません (時刻だけでは確定できないため)
- **位置と長さは UTF-16 のコード単位**です。改行は記録のまま扱い、変換しません
- **適用できないイベントを黙って飛ばしません**。`allowPartial: true` を渡すと飛ばして続け、対応していない版の proof も開きますが、状態は `partial` になります。後の snapshot が文書を置き換えても `partial` のままです
- **記録に無い変更を補いません**。snapshot が直前までの再生と違う本文だったときは、その 1 件 (`frames()` の値) の `unrecordedChange` が `true` になります
- **その仕様に無い情報は `unavailable`** と理由で返します (たとえば編集の原因 `editReason` は typing-proof@2 だけが記録する)
- 開いた時点の複製を読むので、後から元の object を書き換えても結果は変わりません
- イベントビューと再生の結果の形の版は `REPLAY_VIEW_SCHEMA` で、検証の結果の版 (`VERIFIER_RESULT_SCHEMA`) とも仕様の版とも別です
- `data`・本文・ファイル名は未信頼です。表示するときは無害化してください

### 再現しないもの

再生するのは、記録された文書の状態とイベントの列だけです。

- **標準出力とターミナルの表示**: どの仕様も記録していません。実行は、開始と結果 (成功・失敗・終了コード・経過時間) の記録を `event.execution` で返すだけで、プログラムを再実行しません
- **実行の結果**: 実行環境・乱数・現在時刻・外部のデータに依存する部分は、記録から再現できません
- **記録に無い操作**: ほかのアプリや OS の操作、画面全体、記録の外で書いた過程
- **時刻の正しさ**: `timestamp` は記録の申告です。実時間だったかは、検証の結果 (署名チェックポイントなど) で確かめます

## 入口

| 入口 | 中身 |
|---|---|
| `@typedcode/verifier` | 公開の入口。`verifyProof`・`verifySubmission`・`readSubmission`・`SubmissionReadError`・`officialTrustSnapshot`・`VERIFIER_RESULT_SCHEMA`・`REGISTERED_SPECS` と公開の型 |
| `@typedcode/verifier/replay` | 記録の再生。`openReplay`・`verifyAndOpenReplay`・`openSubmissionReplays`・`REPLAY_VIEW_SCHEMA` と再生の型 |
| `@typedcode/verifier/legacy-view` | 公式アプリの既存の表示が shared の結果 (`detail` 付き) と events を読むための、移行期間用の入口。検証 Web が提出物を proof 1 件ずつ検証する口 (`readSubmissionWithDetail`・`verifySubmissionFileWithDetail` など) もここに置く。**公開の契約ではない** (#813 の配布物に入れない) |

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
| @typedcode/shared | 仕様別の検証の入口・提出物の読み込みと照合・公式の鍵の registry・型 |
