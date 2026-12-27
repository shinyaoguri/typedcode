# packages/verify — 配信中の版の状況ページ (`/status/`)

staging・beta・production の editor・verify・author・workers で、いま配信中の版とコミットを 1 ページで見比べる、開発者向けのページ (#1506)。`status/index.html`・`src/status/`・`version.json`・`/status/*` の配信ヘッダを触るときに読む。

検証画面とは別の入口で、互いに読み込まない。利用者の画面からは開けず、staging にだけ配るので、文言は日本語だけで i18n の辞書に入れない。

## 配る範囲

- **ビルドに含めるのは `TYPEDCODE_STATUS_PAGE=true` のときだけ** (`scripts/status-page.mjs`)。渡すのは `publish-app.yml` の staging の Build step だけで、beta・production・PR プレビューの dist には、ページも `/status/*` の配信ヘッダの規則も無い。`true` / `false` / 未指定のほかの値はビルドを止める
- dev サーバでは、いつでも `/status/` で開ける。「staging」の行は手元の editor・author の dev サーバを指し、dev サーバは `version.json` を返さないので「取得できない」になる
- **広げるのは `/status/*` の CSP の `connect-src` だけ** (`src/config/deliveryHeaders.ts`)。検証画面の CSP は変わらず、検証が通信に依らないこと (不変条件 3) も変わらない。状況ページも Worker の `/api` は呼ばず、読むのは `/health` だけ

## どこから読むか

| 値 | 読む先 |
|---|---|
| editor・verify・author の版・コミット・ビルド日時 | 各 origin の `/version.json`。ビルドが About と同じ `buildInfo` から dist の直下に出す (`scripts/version-file.mjs`) |
| workers の版・コミット・署名の状態 | Worker の `/health`。URL は環境ごとの secret にあるので、その環境の editor の `version.json` の `apiOrigin` から決める。503 でも本文を読めれば版を出す |
| main との差 | GitHub の公開 API の `compare/<コミット>...main` |
| `version.json` を持たない production (v1.x) | GitHub の Deployments の記録 |

- beta と production の origin の正本は `scripts/app-origins.mjs`。staging は、自分の origin と、ビルドに渡した `VITE_EDITOR_URL`・`VITE_AUTHOR_URL`
- **`/version.json` は、別の origin から読めるようにし、キャッシュさせない** (`scripts/pages-headers.mjs` の `versionFileHeaderRule`)

## 守ること

- **読めなかった値を、推測や前の値で埋めない**: 1 つの失敗はその欄だけの「取得できない」になり、ほかの欄は止めない。1 つの取得は 10 秒で打ち切る。読み込み直すと全部の欄を空にしてから読む
- **記録で埋めるのは production の v1.x だけ**: `version.json` を読めず、かつ、最新の状態が success の Deployment のうち最も新しいものの ref が `v1.` のタグのとき。「配信の記録」と明示する。それより後の版が出た後の失敗を、記録で隠さない。v1.x の verify と author は editor の origin の `/verify` と `/author` にあるので、リンクもそこを指す
- **外から来た値を信じない**: 形を検査してから使い、文字列は textContent で入れる。URL に入れるコミットは 16 進だけを通す
- **GitHub の匿名の要求は 1 時間に 60 回まで**: main との差は同じコミットに 1 回だけ、記録は要るときだけ読む
- 短縮形の長さはビルドした場所で変わるので、コミットは前方一致で比べる (`sameCommit`)

## 状態契約 (data-* 属性)

e2e の `verify-web-status.spec.ts` が読む。変えるときは同じ PR で直す。

| 要素 | 属性 | 取りうる値 | 意味 |
|---|---|---|---|
| `#status-page` | `data-state` | `loading` / `ready` | `ready` は、どの欄も値か「取得できない」に決まった状態 |
| `.status-cell` | `data-environment` / `data-app` | `staging` / `beta` / `production` と `editor` / `verify` / `author` / `workers` | どの欄か |
| 〃 | `data-state` | `loading` / `live` / `recorded` / `unavailable` | `live` = 配信中のアプリから読んだ、`recorded` = 配信の記録から補った |
| 〃 | `data-reason` | `network` / `timeout` / `http` / `format` / `no-address` | 取得できなかった理由。`unavailable` のときだけ付く |
| 〃 | `data-version` / `data-commit` | 版とコミット (読んだまま) | 分からなければ**属性が無い** |
| 〃 | `data-commit-group` | `A`・`B`… | 同じコミットの欄に同じ印が付く |
| 〃 | `data-distance` | 0 以上の整数 (10 進文字列) / `loading` / `unavailable` | main より何コミット前か。コミットが分からなければ**属性が無い** |
| 〃 (workers) | `data-signing` | `ok` / `error` | `/health` の `signing.ok` |
| `#status-commits li` | `data-commit-group` / `data-environments` | 欄と同じ印 / 環境の空白区切り | コミットごとのまとめの 1 行 |
