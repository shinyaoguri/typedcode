# packages/editor — Safe Exam Browser の調査ページ (`/seb-probe.html`)

macOS の Safe Exam Browser (SEB) が、ページに何を見せるか (UA・JS API・要求ヘッダ) と、SEB の中でブラウザ機能がどこまで使えるかを調べるための、dev サーバ専用のページ (#1043)。SEB の中で受験する SEB モードの方式 (#1042。特に SEB の中で受験したことを確かめる方法) と、macOS の SEB の実機確認 (#1041) の材料を集めるために置く。製品の機能ではない。

## dev 専用であることの保証

- ページ本体 `packages/editor/seb-probe.html` は `vite build` の入力に入らない (editor の build の入力は `index.html` と `help/index.html` だけ) ので、`dist` には出ない。配信されるのは `npm run dev` の dev サーバだけ
- 結果を受ける Workers のエンドポイント `GET|POST /api/dev/seb-probe` (`packages/workers/src/sebProbe.ts`) は、`ENVIRONMENT === 'development'` のときだけ応える。staging・production・未設定では未知の経路と同じ 404 を返す
- 固定文言は日本語だけで、i18n は通さない

## 動かし方

1. `npm run dev` で editor と workers を一緒に起こす (起動バナーに editor と workers の URL が出る。ポートは既定 editor 5173 / workers 8787 で、使用中ならずれる)
2. 普通のブラウザで `http://localhost:<editor のポート>/seb-probe.html` を開き、各節が埋まることを確かめる (echo の節が `VITE_API_URL が空` と出るときは、workers と一緒に起動できていない)
3. SEB の設定ファイル (`.seb`) を作る。SEB の設定ウィンドウで、少なくとも次を設定する
   - **Start URL**: 上の `http://localhost:<editor のポート>/seb-probe.html`
   - **URL フィルタ** を使うなら、editor と workers の両方のポート (`localhost:<editor のポート>` と `localhost:<workers のポート>`) を許可する。片方でも塞ぐと echo と送信が失敗する。「部品」と「Turnstile」の節を見るなら、その配信元も許可する (下の「別 origin の部品と Turnstile」)
   - **Browser Exam Key と Config Key を HTTP ヘッダで送る** (Use Browser Exam Key and Configuration Key / send in HTTP header) を有効にする。これが無いと `X-SafeExamBrowser-*` のヘッダが付かない
4. 設定ウィンドウに表示される **Config Key** と **Browser Exam Key** (どちらも 16 進の文字列) を控える。表示の場所は SEB の版で違うので、SEB の設定ウィンドウの試験 (Exam) の設定まわりで確かめる。Browser Exam Key は設定と SEB の本体 (版) の両方で変わる
5. その設定で SEB を起動し、調査ページで各節を見る。4 の鍵を「ハッシュの照合」の欄に貼って「照合する」を押す
6. 「結果を送信」を押して、結果を手元に持ち出す (下の「結果の持ち出し」)
7. 「部品」の節で「部品を読む」(と、必要なら「Python を 1 行動かす」)、「Turnstile」の節で「Turnstile を描く」を押してから、「結果を送信」を押す (下の「別 origin の部品と Turnstile」)
8. 「ブラウザ機能」の節の「COEP を require-corp にして開き直す」で同じページを `?coep=require-corp` で開き直し、`crossOriginIsolated` が `はい` になるかを見て、7 の節をもう一度押してから「結果を送信」を押す (下の「COEP の切り替え」。送った JSON の `sections.features.coep` でどちらの結果か分かる)。Start URL を最初から `http://localhost:<editor のポート>/seb-probe.html?coep=require-corp` にしてもよい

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
6. **部品** (#1046): editor が別 origin から読む部品と、自分の配信物から読む Codicons (#1413)・Pyodide (#1414) が、この文書の COEP で読めるかを見る。ボタンを押すまで何も読まない (外部が落ちていても 1〜5 は変わらない)。「部品を読む」は次を 1 つずつ確かめ、部品ごとに結果 (`ok` / 失敗・HTTP の状態・補足・エラー・掛かった ms) を出す
   - **Codicons**: editor の `main.css` が読むのと同じアイコンの CSS (`@typedcode/app-ui` の `styles/icons/_codicons.css`。dev サーバ自身が配る) を `<link>` で入れ、`document.fonts.load(CODICONS_FONT)` が返した font face の数と `document.fonts.check` を見る (`check` は合う face が無いときも true なので、数も見る)
   - **clang の bundle**: `CLANG_BUNDLE_URL` (`packages/code-runtime/src/origins.ts`) へ `HEAD` の fetch。HTTP の状態と、読めれば `content-length`
   - **Pyodide の JS**: 自分の配信物 (`/runner/python/pyodide-<版>/`。#1414) の `pyodide.js` を `crossorigin="anonymous"` の `<script>` で入れ、`typeof loadPyodide` を見る
   - **PyPI**: `PYPI_ORIGINS` の先頭の JSON API (`/pypi/<PYPI_PROBE_PACKAGE>/json`) へ fetch して HTTP の状態を見る

   「Python を 1 行動かす」は `loadPyodide({ indexURL })` (同じ自分の配信物) で Pyodide の本体 (約 10 MB) を読み、`runPython('6*7')` の値を出す (重いので別のボタン)。editor 本体は Pyodide を opaque origin の runner の中でしか動かさないが (code-runtime の罠)、ここで動かすのは固定の式だけなので、このページのメインスレッドで読む。部品の節の JSON には、そのときの `coep` と `crossOriginIsolated` も入る
7. **Turnstile** (#1046): 入力欄のサイトキーで Turnstile のウィジェットを描く。入力欄の既定は `VITE_TURNSTILE_SITE_KEY` (空なら空のままで、描かずに `skipped`)。「Turnstile を描く」は editor の `TurnstileService` と同じ api.js (`TURNSTILE_ORIGIN` の `/turnstile/v0/api.js`。ここでは `?render=explicit`) を 1 度だけ読み (editor と同じく `crossorigin` を付けない)、`turnstile.render` に `callback` / `error-callback` / `expired-callback` / `timeout-callback` を渡す。出すのは、サイトキーとその分類、api.js の読み込み、描けたか、token が出たか、render から token までの ms、`error-callback` のコード (Cloudflare のエラーコード)、期限切れ・時間切れ。**token の文字列は画面にも送信する JSON にも出さない** (callback は token を受け取っても捨て、`response-field: false` で隠し input も作らせない)。サイトキーの分類 (`classifyTurnstileSiteKey`。`empty` / `test-always-pass` / `test-always-block` / `test-force-interactive` / `real`) は入力欄の下と送信する JSON (`sections.turnstile.kind`・`isTestKey`) に出る
8. **結果の送信**: 1〜7 の結果を 1 つの JSON (`kind: 'typedcode-seb-probe'`・時刻・URL・各節) にまとめて workers へ POST する。押していない節 (6・7) は JSON に入らない。送る JSON は節の下に出る。「すべて再実行」は 1〜4 をやり直す (6・7 はやり直さない)

## COEP の切り替え (`?coep=require-corp`)

editor の dev サーバは、SEB 用の入口 (`/seb/…`) 以外の文書に `CROSS_ORIGIN_ISOLATION_HEADERS` (COOP `same-origin` + COEP `credentialless`。`packages/code-runtime/src/origins.ts`) を付ける。WebKit は COEP の `credentialless` を実装していないので、macOS の SEB (WKWebView) と Playwright の WebKit では、既定のままだと `crossOriginIsolated` が false になる (`SharedArrayBuffer` が使えず、editor の実行系が動かない)。`require-corp` なら Playwright の WebKit では true になることを確かめてあり、実機の SEB でも同じかを見るために切り替えを置く。

- `/seb-probe.html?coep=require-corp` で開いたときだけ、その文書の応答の COEP が `require-corp` になる (COOP は `same-origin` のまま)。クエリ無しの `/seb-probe.html` と `index.html` のヘッダは変わらない。ページが読む資産 (`/src/dev/sebProbe.ts` など) は、クエリに関わらず `require-corp` と CORP `cross-origin` を返す (#1049。本番の `/assets/*` と同じ扱い)。差し替えは `packages/editor/vite.config.ts` の `dev-cross-origin-headers` (dev サーバだけ。`apply: 'serve'`)。どの要求を差し替えるかは `sebProbeCoepOverride` (`src/dev/sebProbeCore.ts`) が決める
- preview と本番の配信ヘッダ (`src/config/deliveryHeaders.ts` と dist の `_headers`) は、このクエリでは変わらない。本番で `require-corp` になる文書は SEB 用の入口 (`/seb/…`) だけ (ADR-0064 の Decision 6 / #1049)
- 見るもの: 「ブラウザ機能」の節の `COEP` の行と `crossOriginIsolated`・`typeof SharedArrayBuffer`。`require-corp` でも echo と送信 (workers への CORS の fetch) は動く。切り替えのリンクは nonce と fragment を外して開き直す (「nonce を付けて読み込み直す」は `coep` を保つ)
- E2E (`seb-probe.spec.ts`) は Chromium で、`?coep=require-corp` の応答のヘッダが `require-corp`・クエリ無しが `credentialless` で、どちらでも `crossOriginIsolated` が true であることを見る。WebKit での値は実機で確かめる

## 別 origin の部品と Turnstile (#1046)

SEB モードの文書を COEP `require-corp` にし、Turnstile を迂回せずに動かす方針 (ADR-0064) を、本物の SEB (WKWebView) で裏付けるための節。Playwright の WebKit では、部品も Turnstile も `require-corp` の文書で動いた (#1042)。

- **両方の COEP で見る**: 既定 (`credentialless`) と `?coep=require-corp` のそれぞれで「部品を読む」「Turnstile を描く」を押し、そのつど「結果を送信」する。WebKit は `credentialless` を実装していないので、WebKit で効くのは `require-corp` の側。`require-corp` の文書は、CORS か CORP の無い cross-origin の応答を読まないので、部品が失敗したらその配信元のヘッダを疑う
- **SEB の URL フィルタ**: 使うなら、部品と Turnstile の配信元 (`CLANG_ASSETS_ORIGIN`・`PYODIDE_CDN_URL` の origin (numpy などの追加ライブラリ。Pyodide の本体は自分の配信物なので要らない)・`PYPI_ORIGINS`・`TURNSTILE_ORIGIN`。値は `packages/code-runtime/src/origins.ts` と `src/config/deliveryHeaders.ts`) を許可する。塞ぐと、その部品は SEB の判定ではなくフィルタで失敗する
- **テストキーでは判定まで分からない**: dev の `VITE_TURNSTILE_SITE_KEY` は Cloudflare の公開テストキー (`classifyTurnstileSiteKey` が見る一覧。`src/dev/sebProbeCore.ts`) で、テストキーは判定をせずに決まった結果を返す (`test-always-pass` なら常に通る)。テストキーで token が出て分かるのは「api.js とウィジェットの iframe が SEB の中で読めて動く」まで。Turnstile が SEB をボットと判定しないかまで見るには、Cloudflare のダッシュボードで **ホスト名に `localhost` を許可した本物のサイトキー** を用意し (用意は #1046 のスコープ外)、入力欄に貼ってから「Turnstile を描く」を押す。送信する JSON の `sections.turnstile.isTestKey` が `false` (`kind: 'real'`) なら本物のサイトキーで試した結果
- **読み方**: `tokenIssued: true` で `errorCode: null` なら通った。`errorCode` は Cloudflare のエラーコード (クライアント側のエラーコードの一覧で意味を引く)。`timedOut` は対話のチャレンジに答えないまま時間切れになったこと、`expired` は出た token の期限切れ (token が出た後なら節は `ok` のまま)

## 結果の持ち出し

SEB のクリップボードは SEB の中に閉じていて、外のアプリに貼れない。結果は「結果を送信」で workers へ POST し、`npm run dev` を動かしているターミナル (wrangler のログ。下のとおりファイルに残す) に `[seb-probe] report {...}` の 1 行として出たものを写す (echo の GET は `[seb-probe] echo {...}`)。SEB 3.7.2 は起動時に Terminal.app を終了させ、そこで動かしていた `npm run dev` も一緒に止まる。`npm run dev` は端末から切り離したプロセス (新しいセッションの子。Python なら `subprocess.Popen(..., start_new_session=True)`) で起こし、出力をファイルに残す。切り離したプロセスは SEB の起動の後も動き続け、アセスメントモードの SEB からも `localhost` に届いた (#1041)。ログは SEB を終えた後に読む。鍵の照合も、送った結果に生の値と URL が入っているので、SEB を終えた後に 4 の式で計算できる (SEB の中で鍵を貼らなくてよい)。本文の上限は他の POST と同じ (`MAX_JSON_BODY_BYTES`。`packages/workers/src/body.ts`) で、超えると 400 になる。

## 関連

- コード: `packages/editor/seb-probe.html`、`packages/editor/src/dev/sebProbe.ts` (DOM の配線)、`packages/editor/src/dev/sebProbeCore.ts` (純関数。ユニットテストは `src/dev/__tests__/sebProbeCore.test.ts`)、`packages/editor/src/services/sebJsApi.ts` (JS API の読み取り。SEB の記録 #1052 と共有)、`packages/editor/vite.config.ts` の `dev-cross-origin-headers` (COEP の切り替え)、`packages/workers/src/sebProbe.ts`
- E2E: `packages/e2e/tests/seb-probe.spec.ts` (`window.SafeExamBrowser` の偽物で配線を確かめる。実物の SEB は動かさない。別 origin の部品と Turnstile は `page.route` で差し替え (Codicons は dev サーバの実物を読む)、外部の配信元に繋がない。`route.fulfill` の応答は CORS / CORP の検査に掛からないので、本物の配信元が `require-corp` の文書に読めるかはこの spec では分からない。editor の入口で読めることは nightly の `seb-entry-runtime.spec.ts` が WebKit で見て、SEB そのものは実機で見る)
