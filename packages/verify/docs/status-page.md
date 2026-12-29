# packages/verify — 配信中の版の状況ページ (`/status/`)

dev・beta・production の editor・verify・author・workers で、いま配信中の版とコミットを 1 ページで見比べ、それぞれが main の履歴のどこにいるかを図で見る、開発者向けのページ (#1506)。`status/index.html`・`src/status/`・`version.json`・`/status/*` の配信ヘッダを触るときに読む。

画面での環境の呼び方は「開発版 (`dev`)・ベータ版 (`beta`)・本番 (`production`)」(#1526。`model.ts` の `ENVIRONMENT_NAMES`)。この文書と `data-*` は内部の名前で書く。

検証画面とは別の入口で、互いに読み込まない。利用者の画面からは開けず、開発版にだけ配るので、文言は日本語だけで i18n の辞書に入れない。

## 配る範囲

- **ビルドに含めるのは `TYPEDCODE_STATUS_PAGE=true` のときだけ** (`scripts/status-page.mjs`)。渡すのは `publish-app.yml` の開発版の Build step だけで、beta・production・PR プレビューの dist には、ページも `/status/*` の配信ヘッダの規則も無い。`true` / `false` / 未指定のほかの値はビルドを止める
- dev サーバでは、いつでも `/status/` で開ける。「dev」の行は手元の editor・author の dev サーバを指し、dev サーバは `version.json` を返さないので「取得できない」になる
- **広げるのは `/status/*` の CSP の `connect-src` だけ** (`src/config/deliveryHeaders.ts`)。検証画面の CSP は変わらず、検証が通信に依らないこと (不変条件 3) も変わらない。状況ページも Worker の `/api` は呼ばず、読むのは `/health` だけ

## どこから読むか

| 値 | 読む先 |
|---|---|
| editor・verify・author の版・コミット・ビルド日時 | 各 origin の `/version.json`。ビルドが About と同じ `buildInfo` から dist の直下に出す (`scripts/version-file.mjs`) |
| workers の版・コミット・署名の状態 | Worker の `/health`。URL は環境ごとの secret にあるので、その環境の editor の `version.json` の `apiOrigin` から決める。503 でも本文を読めれば版を出す |
| main の先頭 | GitHub の公開 API の、main のコミットの一覧の 1 ページ目 (`commits?sha=main`) |
| main との差 | 〃 `compare/<コミット>...<main の先頭の SHA>`。main の先頭を読めなかったときだけ、枝の名前の `main` と比べる |
| 点の間に入った変更 | 〃 main の先頭の SHA を起点にした一覧の、奥のページ |
| `version.json` を持たない版 (production の v1.x、beta の `v2027.2.0-beta.24` まで) | GitHub の、その環境の Deployments の記録 |
| 途中のコミットの時点のアプリ | `https://rev-<コミットの先頭 12 桁>.<project>.pages.dev/version.json`。間を開いたときだけ読む (`revisions.ts`) |

- **途中のコミットのアプリは、開発版への配信のたびに付ける名前で開く** (#1585): `publish-app.yml` が、`dev` へ送った dist を branch `rev-<コミット>` でも送る。名前の形は `scripts/app-origins.mjs` の `revisionOrigin` と揃える。`version.json` が同じコミットを返したアプリにだけリンクを出し、10 コミット続けて無ければ、それより古いものは確かめない。API は 1 つしかない開発版の Worker につながり、アプリどうしのリンクも `dev` の最新を指す
- beta と production の origin の正本は `scripts/app-origins.mjs`。dev は、自分の origin と、ビルドに渡した `VITE_EDITOR_URL`・`VITE_AUTHOR_URL`
- **`/version.json` は、別の origin から読めるようにし、キャッシュさせない** (`scripts/pages-headers.mjs` の `versionFileHeaderRule`)

## 図 (「main の履歴での位置」)

`timeline.ts` が組み立て、`timelineView.ts` が描く。

- 点はコミットごとのまとめの組 (`groupByCommit`) と同じで、印 (A・B…) も同じ。main より前にいる数 (`behind`) の大きい順に並べ、最後が main の先頭になる
- main に無いコミットを持つ点 (`v1.5.1` など) は、分岐したコミット (compare の `merge_base_commit`) の位置に、線から外して置く。点の間の数と一覧も、分岐したコミットから数える
- 日付は、直接読んだ欄ではビルドした日、「配信の記録」では Deployment が成功した日。同じ環境のアプリで違えば全部を出す
- **全部の欄が決まるまで描かない**: 途中の点だけで描くと、後から変わる間を見せることになる
- **奥のページは、間を開いたときだけ読む**: 1 ページが 1 MB ほどある。読んだページは、読み込み直すまで使い回す (`history.ts`)
- **一覧の番号が compare の数と合うことを確かめる**: 先頭から `behind` 番目が分岐したコミットでなければ、中身を推測せず「一覧を読めない」と出す
- 1,000 コミットを超える間は、新しい方から 1,000 個までの件数と一覧を出し、そう書く

## 守ること

- **読めなかった値を、推測や前の値で埋めない**: 1 つの失敗はその欄だけの「取得できない」になり、ほかの欄は止めない。1 つの取得は 10 秒で打ち切る。読み込み直すと全部の欄を空にしてから読む
- **記録で埋めるのは、`version.json` を足す前に出した版だけ**: `version.json` を読めず、かつ、最新の状態が success の Deployment のうち最も新しいものの ref が `v1.` のタグか `v2027.2.0-beta.24` までのとき (`model.ts` の `TAG_WITHOUT_VERSION_FILE`)。「配信の記録」と明示する。それより後の版が出た後の失敗を、記録で隠さない。v1.x の verify と author は editor の origin の `/verify` と `/author` にあるので、リンクもそこを指す
- **外から来た値を信じない**: 形を検査してから使い、文字列は textContent で入れる。URL に入れるコミットは 16 進だけを通す
- **GitHub の匿名の要求は 1 時間に 60 回まで**: main との差は同じコミットに 1 回だけ、記録と一覧の奥のページは要るときだけ読む
- 短縮形の長さはビルドした場所で変わるので、コミットは前方一致で比べる (`sameCommit`)

## 状態契約 (data-* 属性)

e2e の `verify-web-status.spec.ts` が読む。変えるときは同じ PR で直す。

| 要素 | 属性 | 取りうる値 | 意味 |
|---|---|---|---|
| `#status-page` | `data-state` | `loading` / `ready` | `ready` は、どの欄も値か「取得できない」に決まった状態 |
| `.status-cell` | `data-environment` / `data-app` | `dev` / `beta` / `production` と `editor` / `verify` / `author` / `workers` | どの欄か |
| 〃 | `data-state` | `loading` / `live` / `recorded` / `unavailable` | `live` = 配信中のアプリから読んだ、`recorded` = 配信の記録から補った |
| 〃 | `data-reason` | `network` / `timeout` / `http` / `format` / `no-address` | 取得できなかった理由。`unavailable` のときだけ付く |
| 〃 | `data-version` / `data-commit` | 版とコミット (読んだまま) | 分からなければ**属性が無い** |
| 〃 | `data-commit-group` | `A`・`B`… | 同じコミットの欄に同じ印が付く |
| 〃 | `data-distance` | 0 以上の整数 (10 進文字列) / `loading` / `unavailable` | main より何コミット前か。コミットが分からなければ**属性が無い** |
| 〃 (workers) | `data-signing` | `ok` / `error` | `/health` の `signing.ok` |
| `#status-timeline` | `data-state` | `loading` / `ready` / `unavailable` | 図の状態。`unavailable` は main の先頭が分からない |
| `#timeline-points > li` | `data-environments` / `data-main` | 環境の空白区切り (古い方から) / `true`・`false` | その点にいる環境と、main の先頭か。古い順に並ぶ |
| 〃 | `data-behind` / `data-ahead` | 0 以上の整数 | main より何コミット前か (分岐した点では、分岐したコミットの位置) / main に無いコミットの数 |
| 〃 | `data-gap` | 0 以上の整数 | 1 つ前 (古い方) の点からのコミット数。いちばん古い点には**属性が無い** |
| 〃 | `data-commit-group` | 欄と同じ印 | どのアプリもいない main の先頭には**属性が無い** |
| `#timeline-unplaced > li` | `data-environment` | 環境 | 位置が分からない環境 (一部のアプリだけのこともある) |
| `.timeline-gap-details` | `data-count` / `data-state` | コミット数 / `closed` (まだ読んでいない)・`loading`・`ready`・`unavailable` | 間に入った変更。0 コミットの間には**要素が無い** |
| 〃 | `data-revisions` | `loading` / `ready` | 途中のコミットのアプリを確かめている / 確かめ終わった。一覧を読むまでは**属性が無い** |
| `.timeline-gap-details li` | `data-commit` | 40 桁のコミット | 間に入ったコミットの 1 行 |
| `.status-app-links a` | `data-app` | `editor` / `verify` / `author` | 動いているアプリを開くリンク |
| `.timeline-changes` | `data-kind` / `data-count` | `feat` / `fix` / `perf` / `other` と件数 | 種類別の一覧。0 件の種類には**要素が無い** |
| `#status-commits li` | `data-commit-group` / `data-environments` | 欄と同じ印 / 環境の空白区切り | コミットごとのまとめの 1 行 |
