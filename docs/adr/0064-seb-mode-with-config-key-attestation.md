# ADR-0064: macOS の Safe Exam Browser で受験する SEB モードを設け、SEB の中で受験したことを Config Key と nonce で記録する

- **Status**: Accepted (実装は #1048〜#1055。授業の配布物の指定は [ADR-1051](1051-class-package-asks-for-seb.md))
- **Date**: 2026-12-15
- **Deciders**: @shinyaoguri
- **PR / Commit**: #1045

## Context

Safe Exam Browser (SEB) は、他のアプリの起動・切り替え、許可外の URL、SEB の外からの貼り付けを OS のレベルで封じるキオスク型のブラウザで、Moodle と組み合わせて使われている。[ADR-0008](0008-exam-fullscreen-request-not-enforce.md) は、TypedCode 自身が端末を縛ること (Option A) を却下した。ただし SEB を運用の側で重ねれば、予防は SEB、書いた過程の証拠は TypedCode と役割を分けられる (#1042)。

| 防ぎたいこと | SEB の中 | Chrome (いまの形) |
|---|---|---|
| 他のアプリ・別タブの利用 | SEB が封じる | スクリーンショット・画面共有・フォーカスの記録で証拠を残す |
| 外部からの貼り付け | SEB が封じる (private clipboard)。SEB の中での貼り付けは TypedCode が記録 | TypedCode が記録 |
| フルスクリーン | SEB のキオスク表示 | 要求し、状態を記録 (ADR-0008) |
| 書いた過程の証明 (ハッシュチェーン・PoSW・署名付きチェックポイント) | TypedCode | TypedCode |
| 別の端末・他人の手 | 試験監督 | 試験監督 |

メンテナが #1042 で決めたこと:

1. SEB の中から開いたときは、WebKit でも普通に開ける (#596 で WebKit を止めた判定の例外)
2. SEB の中で受験したことを保証する仕組みは必要。方式は実機で試してから決める
3. SEB を指定された配布物を SEB の外で開いたときは、Chrome で開けるが、SEB の指定を警告し、SEB の外で開いたことを記録する

対象は macOS 版の SEB に限る。

### 実機で確かめたこと (SEB 3.7.2 for macOS、#1043 のプローブ。結果は #1042 のコメント)

- **エンジン**: macOS の SEB は WebKit で動く。設定 `browserWindowWebView` で classic WebView (旧式。macOS では非推奨) と modern WebView (WKWebView) を選ぶ
- **ヘッダ**: 「Use Browser & Config Keys (send in HTTP header)」を有効にすると、`X-SafeExamBrowser-ConfigKeyHash` / `-RequestHash` が別 origin への fetch にも付く。値は SHA-256(要求 URL + 鍵) で、資料どおりだった。ただし SEB 自身の設定画面の説明のとおり、modern WebView はヘッダを送れない。ヘッダ送信を有効にすると、自動の選び方では classic WebView になる。classic WebView では JS API が無く、`crossOriginIsolated` も false だった
- **JS API**: modern WebView (Force Modern) では `window.SafeExamBrowser.security.configKey` / `browserExamKey` が使える。値は SHA-256(表示中のページの URL (fragment を除く) + 16 進の鍵)。`history.pushState` で URL を変えると、値はすぐ新しい URL のものになる。`updateKeys(callback)` の callback は返らなかったが、読み直した値は正しかった
- **Config Key は .seb ファイルから計算できる**: .seb (gzip した XML の plist) から `originatorVersion` を除き、キーを大文字小文字を無視した順に並べた空白無しの JSON にする。その SHA-256 が、3 つの設定ファイルすべてで SEB の設定画面の値と一致した
- **Browser Exam Key は不安定**: SEB の版に依存する。設定画面の値と実際の値が食い違うことがあった
- **設定の持ち越し**: SEB を終えずに別の .seb で起動すると、前の設定の鍵が持ち越されることがあった。完全に終えてから開くと、正しい鍵になった
- **cross-origin isolation**: WebKit は COEP `credentialless` を実装していない。editor の既定 (`CROSS_ORIGIN_ISOLATION_HEADERS`) のままだと `crossOriginIsolated` が false になる。COEP を `require-corp` にすると、SEB の中でも true になった。Playwright の WebKit でも同じ
- **その他**: modern WebView では `getDisplayMedia` と `document.fullscreenEnabled` もある。WebAssembly・Worker・IndexedDB は使える。UA の末尾には `SEB/3.7.2 SEB/3.7 SEB/3.7.1 SEB/3.7.1.1` が付く。SEB には戻るボタンが無く、トップレベルで別のページへ移ると戻れない

## Considered Options

SEB の中で受験したことを確かめる方式 (#1042 の (2)) を比べる。

### Option A: SEB が付ける HTTP ヘッダを Workers が確かめる

- Pros: ページの JavaScript を介さずに、SEB が付けた値をサーバが直接受け取れる
- Cons: classic WebView に縛られる。classic WebView は macOS で非推奨で、SEB 自身が JS API へ移るよう勧めている。この WebView では `crossOriginIsolated` が false で、C/C++ と Python が動かない。同じ URL には毎回同じ値が付くので、使い回しを防ぐには nonce を URL に入れる仕組みが別に要る

### Option B: JS API の Config Key のハッシュを、Workers が発行した nonce 入りの URL で読む

- Pros: modern WebView で使え、SEB の推奨に沿う。nonce を `pushState` で URL に入れるだけで、使い回せない値になる (読み込み直しは要らない)。期待する Config Key は .seb ファイルから計算でき、SEB の版に依存しない
- Cons: ページの JavaScript が値を読んで送るので、Config Key を知る者は値を計算して偽れる。学生は .seb ファイルを受け取るので、Config Key を計算できる (保証は「摩擦と証拠」の水準。Moodle の SEB 連携と同じ)

### Option C: Browser Exam Key を主にする

- Pros: SEB の実行ファイルのハッシュを含むので、Config Key より偽りにくい
- Cons: SEB の版ごとに値が変わり、教員が許可する値を版ごとに集めて登録する必要がある。設定画面の値と実際の値の食い違いが実機で起きた。.seb ファイルからは求められない

### Option D: .seb ファイルを暗号化し、学生が Config Key を計算できないようにする

- Pros: Option B の弱点 (学生が計算できる) を塞げる見込み
- Cons: 受験者の端末で暗号化した .seb を開く運用 (監督がパスワードを打つ、証明書を配る) が要る。未検証

### Option E: UA の `SEB/` と `window.SafeExamBrowser` の有無だけで判断する

- Pros: 実装が最も簡単
- Cons: どちらも偽装できる。スクリーンショットを省く代わりの保証にならない

## Decision

**Option B を採る。** Option D は B を強める追加の手段として残し (Follow-ups)、A・C・E は主の方式にしない。

### 1. SEB の中なら WebKit を許す

- `packages/editor/src/app/browserSupport.ts` の判定に、UA に `SEB/<版>` があれば WebKit でも止めない例外を足す。判定は案内のためのもので、偽装への耐性は持たせない (いまの考え方と同じ)。SEB の中で受験したことの保証は 3 が受け持つ
- WebKit で記録させる経路は、Playwright の WebKit の project (偽の `window.SafeExamBrowser` を入れる) で、記録・export・検証の round-trip を E2E で回す

### 2. 方針として持たせ、作問画面で .seb から Config Key を求める

- `.tcclass` の `ClassPolicy` (#645) と試験の問題パッケージ (`.tcexam`) に、SEB の指定を持たせる。値は「SEB を要る」と「期待する Config Key」
- 作問画面 (/author) は、教員が選んだ .seb ファイルから Config Key を計算して配布物に入れる。同時に .seb の設定を検査し、満たさなければ警告する。検査するのは次の 5 つ:
  - modern WebView を使う (`browserWindowWebView` が Force Modern)
  - ヘッダ送信を使わない (`sendBrowserExamKey` が false)
  - content filter を使わない (`URLFilterEnableContentFilter` が false。有効だと classic WebView になる)
  - Start URL が editor の SEB 用の入口を指す
  - URL フィルタを使うなら、editor・Workers・Turnstile (`challenges.cloudflare.com`)・実行系の配信元 (clang・Pyodide・PyPI)・Font Awesome を許可している (7)。(2026-12-26 追記、#1413) Font Awesome は editor 自身の配信物になったので、許可は要らない
- Browser Exam Key は必須にしない

追記 (#1605): 試験の指定の持たせ方と、検査する項目は [ADR-1605](1605-exam-definition-points-at-the-seb-file.md) で差し替えた。試験定義が `.seb` ファイルを指し、書き出すたびに Config Key を計算する。`sendBrowserExamKey` は検査せず、開始 URL は TypedCode を指すときだけ見る。ダウンロード・アップロード・画面の取得の検査を足した。項目の正本は system-spec §4.10。

### 3. SEB の中で受験したことを、Workers の署名付きの記録に残す

1. editor は Workers に nonce を求める。nonce は Workers が既存の署名鍵で署名した短命の値で、`sessionId` を束縛する。Workers は KV を使わず、状態を持たない
2. editor は `history.pushState` で、URL のクエリに nonce を入れる
3. editor は `SafeExamBrowser.security.configKey` (と、あれば `browserExamKey`) を読み、署名付きの nonce・表示中の URL と一緒に Workers へ送る
4. Workers は次を確かめてから署名した記録を返す。editor はそれを証明データに載せる
   - nonce が自分の署名で、期限内で、`sessionId` が一致する
   - URL が許可された editor の origin で、同じ nonce を含む
5. Workers は期待する Config Key を知らなくてよい。照合は採点側 (verify / verify-cli) が、配布物の期待する Config Key で SHA-256(URL + Config Key) を計算して行う。受理要件は ADR-0061 と同じ形の opt-in にする (例: `--require-seb`。違反の code は、記録が無い・Config Key が合わない・SEB の外で開いた、を分ける)

記録の載せ方 (session start token の追加項目にするか、別の署名付きの記録にするか) は、実装の sub-issue で決める。token の形を変えるなら、ADR-0053 の版の規則に従う。

追記 (#1052): 載せ方は、署名付きの記録 `seb-attestation@1` をチェーンのイベント `sebAttestation` に入れる形にした ([ADR-0069](0069-typing-proof-v2-contents-and-rollout.md) 決定 5)。実装で決めたことは次のとおり (手順は system-spec §4.12)。

- **nonce の発行にも、記録の署名にも session token を求める**: 本物の SEB の中で、本物のサイトキーの Turnstile が通ると分かったため (#1055)。token の無い相手に署名を出さない (ADR-0027 と同じ)。token が得られなければ記録しないだけで、受験は止めない
- **`chainHash` は nonce に署名して入れる**: 記録を求めるときに、別の値へ差し替えられない
- **期限は 2 分で、その中の使い回しは防がない**: 防ぐには使った nonce を覚える必要があり、状態を持たない方針 (1) とぶつかる。記録は `sessionId` と `chainHash` に縛られるので、別の答案には使えない

### 4. SEB モードの能力

- SEB の中で、方針が SEB を指定しているときは、スクリーンショット・画面共有・フルスクリーンの要求と記録をしない。フォーカス・可視性の記録は残す (SEB の中で離脱が起きるのは異常なので、残す価値がある)
- SEB には戻るボタンが無いので、SEB モードではトップレベルで別のページへ移る導線 (外部リンク・別ページへの遷移) を出さない

追記 (#1041): 実機 (macOS 27.3.1・SEB 3.7.2) では、SEB の中の画面共有は証拠にならなかった。画面の取得を許す設定 (`allowScreenCapture`・`browserMediaCaptureScreen`) にすると、SEB はアセスメントモード (AAC) を使わなくなる (`lockdownModePolicy` が自動のとき)。撮れた画像に SEB の画面は写らず、後ろのデスクトップだけが写った。求めないという上の決定で失う証拠は無い。

### 5. SEB を指定された配布物を SEB の外で開いたとき

- 締め出さない (ADR-0008 の「止めない」原則)。SEB で受験する指定であることを、常時の警告として出す
- 能力は Chrome の扱い (方針の `screenshots` と `fullscreenTracking`。SEB の指定が無いときと同じ) に戻す。どの経路でも、証拠はいまより弱くならない
- 「SEB を指定されたが SEB の外で開いた」ことをハッシュチェーンに記録する

### 6. cross-origin isolation (案 a)

WebKit は COEP `credentialless` を実装していないので、SEB の中で C/C++ (Wasmer) と Python を動かすには、文書の COEP を `require-corp` にする必要がある。`_headers` はパスで当てるので、SEB 用の入口のパス (例: `/seb/...`) を設け、その下だけ `require-corp` にする。`require-corp` の文書では、別 origin の部品 (Turnstile の iframe、Font Awesome、clang の配信元 `assets.typedcode.dev`、Pyodide の `cdn.jsdelivr.net` と PyPI) が CORP か CORS に対応している必要がある。ADR-0041 / ADR-0056 で `credentialless` を選んだ理由とぶつかる。

- **案 a (採る)**: SEB 用の入口だけ `require-corp` にし、部品を対応させる。Turnstile は迂回せず、`require-corp` の文書でも動かす (7)
- 案 b (採らない): SEB モードでは `credentialless` のままにし、C/C++ と Python の実行を使えないことにする (JavaScript / TypeScript は SharedArrayBuffer を要らない)

#### 手元の WebKit で確かめたこと (Playwright WebKit 27.2 と Chromium 159。結果は #1042 のコメント)

- **別 origin の部品は、すべて `require-corp` の文書で読めた**。Font Awesome の CSS と font、clang の webc、Pyodide の JS と wasm、PyPI の JSON は、どれも CORS (`Access-Control-Allow-Origin: *`) か CORP (`cross-origin`) を返す。Turnstile も、テストキーで iframe が開き、token が出た。Pyodide はその文書で Python を動かせた
- **editor 自身の応答にも CORP が要る**。runner は opaque origin の sandbox iframe なので、親から見ると別 origin になる。`require-corp` の親の中では、runner のページに `Cross-Origin-Resource-Policy` が無いと読み込まれない
- editor の応答をすべて `require-corp` と CORP `cross-origin` にすると、Chromium では C と Python の hello が通った (記録・export・verify-cli まで)。WebKit でも C の hello が通った
- **WebKit の Python は、いまの runner のままでは動かない**。WebKit では、opaque origin の sandbox iframe の文書で `crossOriginIsolated` が false になる (`SharedArrayBuffer` はあり、その中で作った Worker は true)。runner は文書で `crossOriginIsolated` を確かめて、false なら fail closed で止める (`pythonRunnerDocument.ts`)
- **本物の SEB でも同じだった** (SEB 3.7.2 for macOS、Force Modern、`?coep=require-corp`。#1046 の調査ページ): `crossOriginIsolated` は true。Font Awesome の CSS と font、clang の webc (HEAD 200)、pyodide.js、PyPI の JSON はすべて読め、Pyodide で `runPython('6*7')` が 42 を返した。Turnstile は公開テストキーで api.js が読め、ウィジェットが描かれ、約 1.6 秒で token が出た

決定: **案 a**。SEB 用の入口の下だけ COEP を `require-corp` にし、editor 自身の応答に CORP を付ける。WebKit の Python は、runner の判定を直すまで使えない。直すには、文書の `crossOriginIsolated` ではなく、Worker の中の値と SharedArrayBuffer の受け渡しで確かめる形にする。それができるかは、実装の sub-issue で確かめる。

追記 (#1050): 確かめた結果、上の形 (runner と Worker の間で SharedArrayBuffer を受け渡す) は WebKit では成り立たなかった (runner の文書から Worker へ送ると DataCloneError)。Worker 同士なら受け渡せるので、stdin の SharedArrayBuffer を runner の中の Worker 同士の間でだけ共有する形に改め、判定も検査用の Worker 2 本で同じ形を確かめるようにした (ADR-0056 の決定 3 の追記)。iframe の `sandbox` と `allow` の属性と fail closed は変えていない。Playwright の WebKit で、SEB 用の入口の Python の hello と `input()`、`python-isolation.spec.ts` の隔離の検査が通る。

追記 (#1574): 実機の SEB (3.7.2、macOS 27.3.1) では、#1050 の後も Python が動かなかった。macOS 27 の WebKit が、`require-corp` の opaque origin の iframe の中の `blob:` の Worker を止めるためで、同じ形の JavaScript / TypeScript の runner にも当たる。`blob:` の Worker が起きないときだけ data URL の Worker に切り替えるようにした (ADR-0041 と ADR-0056 の追記)。Playwright の WebKit で動くことは、macOS の SEB で動くことの証明にはならない。runner を変えたときは、実機でも確かめる。

#### 追記 (#1049): 入口の形と、部品にも付ける理由

- **入口は `/seb/<既存のパス>`**: `/seb/casual`・`/seb/class`・`/seb/w/exam/…` のように、既存の URL の前に `/seb` を付ける (`/seb` と `/seb/` は `/` と同じ)。接頭辞を外した残りを、いままでと同じ解決に渡すので、SEB のためのモードや画面は増えない。editor の中で別の場所へ移るとき (配布物の作業スペースへの移動・読み込み直し・リセット・「このページはありません」の画面のリンク) は、接頭辞を引き継ぐ。落とすと、移った先の文書が `credentialless` に戻り、SEB の中で C / C++ が動かなくなる
- **保存領域は分けない**: `/seb/casual` と `/casual` は同じ名前空間を使う。SEB は自分の保存領域を持ち、Chrome とは混ざらない。分けると、名前空間の規則 (ADR-0062 / ADR-0063) に例外が増えるだけになる
- **接頭辞は小文字の `/seb` だけを、1 回だけ受ける**: `_headers` のパスは大文字小文字を区別する。`/SEB/casual` を editor だけが受けると、`require-corp` の付かない文書で開き、実行だけが動かない。受けずに「このページはありません」にすれば、URL の誤りに気付ける
- **`/runner/*` と `/assets/*` は、どの入口から読んでも `require-corp` と CORP `cross-origin` を返す**: 部品の URL は通常の入口と同じなので、入口の下だけには絞れない。`require-corp` の文書から起こす Worker は、自分の script の応答にも `require-corp` が要る。runner は opaque origin の sandbox iframe なので、ページと、ページが読む script の両方に CORP が要る
- **通常の入口の扱いは変わらない**: 通常の文書は `credentialless` のままで、CORS も CORP も無い別 origin の部品を、いままでどおり読める。runner の sandbox (`allow-same-origin` を足さない) と CSP も変えない。CORP `cross-origin` で他のサイトから読めるようになるのは、認証なしで公開している静的なファイルだけである
- author の配信は変えない。author を SEB の中で使う予定が無いため

### 7. SEB の中でも Turnstile を通す (迂回経路を作らない)

SEB の中では Turnstile を省く案 (迂回経路) は採らない。

- Turnstile が守っているのは、受験者の確認ではなく、Workers の署名 API をボットに使わせないことである。`/api/session/start` は Turnstile を通った要求にだけトークンを出し、`/api/checkpoint/sign` はそのトークンを前提にする (`packages/workers/AGENTS.md`)
- 迂回経路に入る条件 (「SEB の中から来た」) を、Workers は確かめられない。UA と `window.SafeExamBrowser` は偽装でき、Config Key のハッシュは .seb ファイルから計算できる。3 のとおり、Workers は期待する Config Key も知らない。そのため迂回経路は、SEB を名乗れば誰でも Turnstile を通らずに済む入口になり、SEB 以外の利用者も含めた署名 API の守りが実質なくなる。迂回するときは署名を出さないことにすると、3 の記録 (Workers が署名する nonce) が成り立たない。どちらの形でも、editor・Workers・verify に経路とテストが増える
- 動かすのに追加のコードは要らない。Playwright の WebKit では、`require-corp` の文書でも Turnstile の iframe が開き、token が出た (6)。CSP の `frame-src` にも既に入っている
- SEB の中で Turnstile が失敗しても、いまの失敗時の経路 (記録して続ける。ADR-0008 の「止めない」原則) で止まらない。新しい分岐を作らずに済む
- 本物の SEB の中でも、Turnstile は `require-corp` の文書で読み込まれ、token が出た (6。公開テストキーなので、ボットかどうかの判定そのものは見ていない)。本物のサイトキーで、SEB の中でも判定が通るかは Follow-ups に残す。毎回失敗するようなら、SEB の受験では署名付きの記録が残らないので、この判断を見直す

追記 (#1055): 本物のサイトキーでも通ったので、この判断は見直さない。macOS 27.3.1・SEB 3.7.2 (M1 の MacBook Air) でベータ版の `/seb/casual` を開き、タブの作成時と書き出しの前の 2 回とも token が出て、Workers の検証も通った。チェックを押す操作を求められ、タブの作成では確認が終わるまで約 7 秒かかった。1 台・1 つの回線での結果である。

## Consequences

### Positive

- 教員は、SEB で封じた環境の試験に TypedCode の証拠を重ねられる。スクリーンショットと画面共有を省けるので、受験者の負担 (画面共有の許可)、提出物の大きさ、画像に写る情報が減る
- SEB の推奨 (modern WebView と JS API) に沿うので、classic WebView の廃止に巻き込まれない
- Config Key を .seb ファイルから計算するので、教員が鍵を書き写す手間と写し間違いが無い
- Workers は状態を持たず、試験の中身 (期待する Config Key) も知らない。いまの責務の境界 (`packages/workers/AGENTS.md`) を保てる
- Chrome での受験は何も変わらない

### Negative / Trade-offs

- 保証は暗号的なものではない。学生は .seb ファイルから Config Key を計算できるので、SEB の外で値を偽れる。Option D で強める余地はあるが、それまでは「摩擦と証拠」の水準で、試験監督と組み合わせる前提になる。SEB そのものの改造、別の端末、他人の手も防げない
- WebKit という、これまで止めていたエンジンで記録させる。IME の composition など Chromium と違う経路を、WebKit の E2E で見張り続ける必要がある
- 受験者が SEB を終えずに別の .seb を開くと、前の設定の鍵が持ち越され、Config Key が合わないことがある。案内と、不一致のときの表示が要る
- 案 a でも、WebKit の Python は runner の判定を直すまで使えない。直せなければ、SEB の中では Python が使えない

### Follow-ups / 残課題

- ~~7 の残り: 本物のサイトキーで、SEB の中でも Turnstile の判定が通るか~~ → #1055 で通ることを確かめた (上の決定 7 の追記)
- ~~WebKit の Python の runner (opaque origin の文書で `crossOriginIsolated` が false になる) の扱い~~ → #1050 で runner の判定を直した (上の決定 6 の追記)
- 実装の sub-issue (#1042 の sub-issue): #1048 WebKit の例外と E2E / #1049 SEB 用の入口の COEP と CORP / #1050 WebKit の Python の runner / #1051 配布物の SEB の指定と /author の .seb の読み込み / #1052 Workers の nonce と SEB の記録 / #1053 照合と受理要件 / #1054 SEB モードの能力と SEB の外で開いたときの警告と記録 / #1055 本物のサイトキーでの Turnstile の確認
- Option D (.seb の暗号化) の検証
- 教員向けの SEB の設定手順 (#1041 の docs)。受験者向けに「SEB を一度終えてから配布された .seb を開く」の案内
- `docs/system-spec.md` に、SEB の記録のイベントと受理要件の code を足す (実装と同時)

## References

- #1042 (SEB モードの役割分担と、メンテナの決定)、#1041 (macOS の SEB の実機確認)、#1043 / #1044 (調査用のプローブ)
- [ADR-0008](0008-exam-fullscreen-request-not-enforce.md) (フルスクリーンは要求するが強制しない。Option A の却下)
- [ADR-0041](0041-sandboxed-code-execution.md) / [ADR-0056](0056-python-in-opaque-origin-runner.md) (`credentialless` を選んだ理由)
- [ADR-0053](0053-versioned-verification-contracts.md) (検証の契約の版)
- [ADR-0061](0061-monitoring-evidence-as-opt-in-acceptance-requirements.md) (監視証拠の opt-in の受理要件)
- `packages/editor/src/app/browserSupport.ts` (#596)、`packages/shared/src/exam/classPackage.ts` (#645)、`packages/code-runtime/src/origins.ts` (`CROSS_ORIGIN_ISOLATION_HEADERS`)
- SEB の Config Key と JS API: https://safeexambrowser.org/developer/seb-config-key.html
