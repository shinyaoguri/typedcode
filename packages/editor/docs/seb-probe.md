# packages/editor — Safe Exam Browser の調査ページ (`/seb-probe.html`)

macOS の Safe Exam Browser (SEB) が、ページに何を見せるか (UA・JS API・要求ヘッダ) と、SEB の中でブラウザ機能がどこまで使えるかを調べるための、dev サーバ専用のページ (#1043)。SEB の中で受験する SEB モードの方式 (#1042。特に SEB の中で受験したことを確かめる方法) と、macOS の SEB の実機確認 (#1041) の材料を集めるために置く。製品の機能ではない。

## dev 専用であることの保証

- ページ本体 `packages/editor/seb-probe.html` は `vite build` の入力に入らない (editor の build の入力は既定の `index.html` だけ) ので、`dist` には出ない。配信されるのは `npm run dev` の dev サーバだけ
- 結果を受ける Workers のエンドポイント `GET|POST /api/dev/seb-probe` (`packages/workers/src/sebProbe.ts`) は、`ENVIRONMENT === 'development'` のときだけ応える。staging・production・未設定では未知の経路と同じ 404 を返す
- 固定文言は日本語だけで、i18n は通さない

## 動かし方

1. `npm run dev` で editor と workers を一緒に起こす (起動バナーに editor と workers の URL が出る。ポートは既定 editor 5173 / workers 8787 で、使用中ならずれる)
2. 普通のブラウザで `http://localhost:<editor のポート>/seb-probe.html` を開き、各節が埋まることを確かめる (echo の節が `VITE_API_URL が空` と出るときは、workers と一緒に起動できていない)
3. SEB の設定ファイル (`.seb`) を作る。SEB の設定ウィンドウで、少なくとも次を設定する
   - **Start URL**: 上の `http://localhost:<editor のポート>/seb-probe.html`
   - **URL フィルタ** を使うなら、editor と workers の両方のポート (`localhost:<editor のポート>` と `localhost:<workers のポート>`) を許可する。片方でも塞ぐと echo と送信が失敗する
   - **Browser Exam Key と Config Key を HTTP ヘッダで送る** (Use Browser Exam Key and Configuration Key / send in HTTP header) を有効にする。これが無いと `X-SafeExamBrowser-*` のヘッダが付かない
4. 設定ウィンドウに表示される **Config Key** と **Browser Exam Key** (どちらも 16 進の文字列) を控える。表示の場所は SEB の版で違うので、SEB の設定ウィンドウの試験 (Exam) の設定まわりで確かめる。Browser Exam Key は設定と SEB の本体 (版) の両方で変わる
5. その設定で SEB を起動し、調査ページで各節を見る。4 の鍵を「ハッシュの照合」の欄に貼って「照合する」を押す
6. 「結果を送信」を押して、結果を手元に持ち出す (下の「結果の持ち出し」)
7. 「ブラウザ機能」の節の「COEP を require-corp にして開き直す」で同じページを `?coep=require-corp` で開き直し、`crossOriginIsolated` が `はい` になるかを見て、もう一度「結果を送信」を押す (下の「COEP の切り替え」。送った JSON の `sections.features.coep` でどちらの結果か分かる)。Start URL を最初から `http://localhost:<editor のポート>/seb-probe.html?coep=require-corp` にしてもよい

## 各節の意味

各節は結果の表と生の JSON (畳んである) を出す。節の状態は `data-probe-status` で読める ([state-contract.md](state-contract.md)「SEB 調査ページ」)。

1. **環境**: `navigator.userAgent` と、その中の `SEB/<版>` のトークン、`window.SafeExamBrowser` の有無と `version`・`security.configKey`・`security.browserExamKey`・`security.appVersion`。`security.updateKeys` が関数なら、読む前に呼んで callback を最大 2 秒待つ (結果は `updated` / `timeout` / `unavailable` / `error`)。`location.href` も出す
2. **ブラウザ機能**: この文書の COEP の切り替え (`credentialless (既定)` / `require-corp`。下の「COEP の切り替え」) ともう一方で開き直すリンク、`crossOriginIsolated`、`SharedArrayBuffer` と `WebAssembly` の有無、blob の Worker を起こせるか、使い捨ての IndexedDB を開けるか (開けたら消す)、`navigator.mediaDevices.getDisplayMedia` の有無、`document.fullscreenEnabled`、`isSecureContext`。editor の記録と実行が SEB の中で動くかの目安
3. **ヘッダの echo (候補 A)**: workers の `/api/dev/seb-probe` に fetch し、workers が受け取った要求 URL と、許可リストのヘッダ (`X-SafeExamBrowser-ConfigKeyHash`・`X-SafeExamBrowser-RequestHash`・`User-Agent`・`Origin`・`Referer`・`Sec-Fetch-*`) を読み返す。Cookie と Authorization は返さない。「遷移として echo を送る」は同じ URL を見えない iframe に読ませ、遷移 (`sec-fetch-mode: navigate`・`sec-fetch-dest: iframe`) でのヘッダの付き方を fetch と比べる。SEB には戻るボタンが無く、トップレベルで echo へ移ると調査ページへ戻れない (実機で詰まり、SEB を閉じるしかなかった) ので、ページは移さない。workers の CSP で iframe の表示は止まるが、要求は届く。workers は GET のたびに、返したのと同じ内容を `[seb-probe] echo {...}` としてログに出すので、遷移で開いた結果も SEB の外に残る (fetch か遷移かは `sec-fetch-mode` の `cors` / `navigate` で分かる)
4. **ハッシュの照合**: SEB の定義どおり、SHA-256(fragment を除いた URL + 鍵) を手元で計算し、SEB が出した値と比べる (`一致` / `不一致` / `値なし`)。比べる組は 4 つ
   - ヘッダ `X-SafeExamBrowser-ConfigKeyHash` と、echo の要求 URL + Config Key
   - ヘッダ `X-SafeExamBrowser-RequestHash` と、echo の要求 URL + Browser Exam Key
   - JS の `security.configKey` と、`location.href` + Config Key
   - JS の `security.browserExamKey` と、`location.href` + Browser Exam Key

   入れた鍵は前後の空白を除いて小文字にしてから使い、sessionStorage に残す (下の nonce の読み込み直しの後も入ったまま)
5. **URL の nonce (候補 B)**: URL ごとに値が変わることを使えるかを見る。「pushState で nonce を付ける」は `history.pushState` で `?nonce=<乱数>` を付け、`updateKeys` を呼び直してから JS の値を読み、4 を新しい URL で照合し直す (SEB が URL の変化に追従して値を計算し直すか)。「nonce を付けて読み込み直す」は新しい nonce の URL を読み込み直す (トップレベルの遷移なら値が新しい URL のものになるか)
6. **結果の送信**: 1〜5 の結果を 1 つの JSON (`kind: 'typedcode-seb-probe'`・時刻・URL・各節) にまとめて workers へ POST する。送る JSON は節の下に出る。「すべて再実行」は 1〜4 をやり直す

## COEP の切り替え (`?coep=require-corp`)

editor の dev サーバは、すべての応答に `CROSS_ORIGIN_ISOLATION_HEADERS` (COOP `same-origin` + COEP `credentialless`。`packages/code-runtime/src/origins.ts`) を付ける。WebKit は COEP の `credentialless` を実装していないので、macOS の SEB (WKWebView) と Playwright の WebKit では、既定のままだと `crossOriginIsolated` が false になる (`SharedArrayBuffer` が使えず、editor の実行系が動かない)。`require-corp` なら Playwright の WebKit では true になることを確かめてあり、実機の SEB でも同じかを見るために切り替えを置く。

- `/seb-probe.html?coep=require-corp` で開いたときだけ、その文書の応答の COEP が `require-corp` になる (COOP は `same-origin` のまま)。クエリ無しの `/seb-probe.html`・`index.html`・ページが読む資産 (`/src/dev/sebProbe.ts` など) のヘッダは変わらない。差し替えは `packages/editor/vite.config.ts` の `seb-probe-coep` (dev サーバだけ。`apply: 'serve'`)。どの要求を差し替えるかは `sebProbeCoepOverride` (`src/dev/sebProbeCore.ts`) が決める
- preview と本番の配信ヘッダ (`src/config/deliveryHeaders.ts` と dist の `_headers`) は変えない。ここで分かるのは「WebKit で分離できるか」までで、本番の COEP を `require-corp` に変えるかは別の判断 (cross-origin の資産が全部 CORP / CORS を持つ必要がある)
- 見るもの: 「ブラウザ機能」の節の `COEP` の行と `crossOriginIsolated`・`typeof SharedArrayBuffer`。`require-corp` でも echo と送信 (workers への CORS の fetch) は動く。切り替えのリンクは nonce と fragment を外して開き直す (「nonce を付けて読み込み直す」は `coep` を保つ)
- E2E (`seb-probe.spec.ts`) は Chromium で、`?coep=require-corp` の応答のヘッダが `require-corp`・クエリ無しが `credentialless` で、どちらでも `crossOriginIsolated` が true であることを見る。WebKit での値は実機で確かめる

## 結果の持ち出し

SEB のクリップボードは SEB の中に閉じていて、外のアプリに貼れない。結果は「結果を送信」で workers へ POST し、`npm run dev` を動かしているターミナル (wrangler のログ) に `[seb-probe] report {...}` の 1 行として出たものを写す (echo の GET は `[seb-probe] echo {...}`)。SEB は設定 (禁止するプロセスの一覧) によって起動時に他のアプリを終了させ、Claude Code などのアプリから起こしたプロセスも一緒に止まりうるので、`npm run dev` は Terminal.app で起こし、`npm run dev 2>&1 | tee <ログのファイル>` のようにファイルにも残しておくと、SEB を終えた後に読める。鍵の照合も、送った結果に生の値と URL が入っているので、SEB を終えた後に 4 の式で計算できる (SEB の中で鍵を貼らなくてよい)。本文の上限は他の POST と同じ (`MAX_JSON_BODY_BYTES`。`packages/workers/src/body.ts`) で、超えると 400 になる。

## 関連

- コード: `packages/editor/seb-probe.html`、`packages/editor/src/dev/sebProbe.ts` (DOM の配線)、`packages/editor/src/dev/sebProbeCore.ts` (純関数。ユニットテストは `src/dev/__tests__/sebProbeCore.test.ts`)、`packages/editor/vite.config.ts` の `seb-probe-coep` (COEP の切り替え)、`packages/workers/src/sebProbe.ts`
- E2E: `packages/e2e/tests/seb-probe.spec.ts` (`window.SafeExamBrowser` の偽物で配線を確かめる。実物の SEB は動かさない)
