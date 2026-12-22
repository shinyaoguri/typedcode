# @typedcode/editor

エディタ本体アプリケーション。Monaco Editor をベースにした、連続タイピングを証明するエディタです。ブラウザ内でコード実行まで完結します。

## 機能

- **マルチタブ編集**: タブごとに独立した証明チェーン、タブ切替も追跡
- **対応言語**: C, C++, Python, JavaScript, TypeScript, p5.js (自由利用だけ)
- **テーマ**: ライト/ダークモード (システム設定の自動検出)
- **イベント追跡**: キーストローク・カーソル・ペースト/ドロップ・ウィンドウ・フォーカス・可視性などを記録 (一覧は [`@typedcode/shared` の `events.ts`](../shared/src/types/events.ts))
- **PoSW**: 反復シーケンシャルハッシュを Web Worker で計算 (反復数は `POSW_ITERATIONS` 固定)
- **スクリーンショット**: 定期撮影と、離脱したとき・編集画面に戻ったときの撮影、ハッシュ検証付き
- **時刻アンカリング**: チェックポイントを Workers で ECDSA-P256 署名し、サーバ時刻と結びつける
- **人間認証**: ファイル作成時とエクスポート前に Cloudflare Turnstile を実行
- **エクスポート**: 証明 JSON・ソースコード・スクリーンショット・README を含む ZIP アーカイブ
- **i18n**: 日本語と英語の UI

## 対応ブラウザ

Chromium 系のブラウザ (Chrome・Edge・Opera・Brave など) だけで記録できます。E2E を Chromium でしか回していないため ([ADR-0033](../../docs/adr/0033-e2e-round-trip-harness-as-deploy-gate.md))、Safari と Firefox (と iOS のブラウザ。iOS では Chrome も WebKit で動く) は起動時に「サポートされていないブラウザです」の画面で止め、証明を記録させません (#596)。判定はユーザーエージェント (UA) の文字列だけで行います (`src/app/browserSupport.ts`)。

例外は macOS の Safe Exam Browser (SEB) です ([ADR-0064](../../docs/adr/0064-seb-mode-with-config-key-attestation.md))。SEB は WebKit で動きますが、UA に `SEB/<版>` があれば止めません (#1048)。SEB への対応は途中で、いまできるのは、開いて記録し、書き出すことと、コードの実行までです。

自動テストで確かめているのは、SEB を名乗らせた Playwright の WebKit までです。JavaScript を打鍵して書き出した証明が検証に通ること、`/seb` の入口で C / C++ と Python (`input()` を含む) を実行して書き出した証明が検証に通ることを、毎晩の E2E で見ています。実機の SEB では、調査用のページで使える機能を調べただけで、本物のサイトキーでの Turnstile ([#1055](https://github.com/shinyaoguri/typedcode/issues/1055))・日本語入力 ([#1056](https://github.com/shinyaoguri/typedcode/issues/1056))・試験モードの通し ([#1041](https://github.com/shinyaoguri/typedcode/issues/1041))・Moodle への提出 ([#1070](https://github.com/shinyaoguri/typedcode/issues/1070)) の確認が残っています。

- SEB には、いつもの URL の前に `/seb` を付けた入口 (`/seb/casual`・`/seb/class`・`/seb/exam` など) を開かせます。C / C++ と Python の実行は、この入口でだけ動きます (#1049 / #1050)。画面と保存の扱いは `/seb` の無い URL と同じで、配布物の作業スペースへ移っても `/seb` は残ります
- SEB の中で受験したことは、まだ証明に残りません。UA は偽れるので、SEB で開けたことは SEB を使った証拠になりません
- 日本語入力 (IME) は、WebKit では自動テストで確かめていません

## ブラウザ内コード実行

| 言語 | ランタイム | 補足 |
|----------|---------|---------|
| C | Wasmer SDK | Clang WASM、stdin/stdout 対応。**コンパイルの設定は固定で、利用者は変えられない** (#710): target は `-target wasm32-wasip1`、フラグは `-std=c17 -Wall -Wextra -Wpedantic -Werror=implicit-function-declaration -O0` (値の正本は `packages/code-runtime/src/executors/c/CExecutor.ts` の `C_COMPILE_FLAGS`)。規格は C17 の厳密モード (GNU 拡張のモードではない) で、`<math.h>` の `M_PI` や `<time.h>` の `nanosleep` のような POSIX の拡張は、`#define _XOPEN_SOURCE 700` などの機能マクロを `#include` より前に書かないと宣言されない。警告 (未使用の変数・printf の書式の不一致・未使用の引数など) はターミナルとその行のマーカーに出るが、実行は止めない。宣言の無い関数の呼び出しだけはエラーにする。最適化はしない (`-O0`)。コンパイラは Clang 22.1.6 (npm の [`@yowasp/clang`](https://github.com/YoWASP/clang)。初回実行時に約 20 MB を取得。[配信物の更新手順](scripts/README.md)。版の正本は `packages/code-runtime/src/origins.ts` の `CLANG_VERSION`。[ADR-0067](../../docs/adr/0066-yowasp-clang-for-c-and-cpp.md))、ランタイムは `@wasmer/sdk` 0.19.1 (`packages/code-runtime/package.json`)。**`clock()` は実時間** (プログラムの開始からの経過時間) を返す。ネイティブの C のような CPU 時間ではなく、入力待ちや `sleep` の間も進む。`CLOCK_PROCESS_CPUTIME_ID` も実時間で、この環境で CPU 時間を測る手段は無い (`getrusage` / `times` は正しい値を返さない)。刻みは 1 ミリ秒程度。値はブラウザ上の WebAssembly (`-O0`。ランタイムの初期化は含まない) での経過時間なので、ネイティブ環境の計測とは比べられない (#714) |
| C++ | Wasmer SDK | C と同じ Clang WASM。フラグは C とは別で、`-target wasm32-wasip1 -O2 -std=c++17 -fno-exceptions` (C の固定のフラグは付けない)。`<iostream>` (`std::cout` / `std::cin`)・`<string>`・`<vector>`・`<algorithm>` などの C++ 標準ライブラリが使える (コンパイラと同梱の libc++ はどちらも 22.1.6)。**例外 (`try` / `throw`) は使えない**: 書くと `cannot use 'throw' with exceptions disabled` のコンパイルエラーになる。同梱の libc++abi に例外の実体が無いため ([#573](https://github.com/shinyaoguri/typedcode/issues/573)) |
| Python | Pyodide | CPython を WebAssembly にしたもの。jsdelivr から読み込む |
| JavaScript | ネイティブ | ブラウザ eval + console キャプチャ |
| TypeScript | Monaco 同梱の TypeScript worker (`getEmitOutput`。型チェックなし) | JS にトランスパイルしてから JavaScript と同じ sandbox で実行 |
| p5.js | p5.js 1.11.10 | 自由利用だけ。ターミナルの隣に描画する (下の「p5.js のスケッチ」) |

### p5.js のスケッチ (自由利用だけ)

言語の一覧で「p5.js」を選び、`setup()` と `draw()` を書いて実行すると、ターミナルの隣に描画します (#1295)。`sketch.js` にあたるコードだけを書けばよく、HTML は要りません。授業・課題・試験と、Safe Exam Browser の中では選べません。

- **止めるまで動き続けます**。時間の上限はありません。「停止」のほか、描画かターミナルのパネルを閉じる・言語を変える・タブを閉じると止まります。動いている間に実行すると、前の描画を止めて最初から始めます
- **キー入力は、描画を 1 度クリックしてから**スケッチに届きます。クリックするとエディタからフォーカスが外れるので、記録にはフォーカスの移動が残ります
- `console.log` の出力とエラーはターミナルに出ます。捕まえていない例外と Promise の拒否は、描画の途中でも行番号と一緒に出し、そこで止まります。出力の上限は JavaScript と同じです
- **できないこと**: 画像・音・フォントなどの素材の読み込み (`loadImage` など)、`save()` / `saveCanvas()` での保存、外部との通信。WebGL と音は対象にしていません
- **同期の無限ループ** (`for (;;) {}` など) の最中も、編集・保存・停止ができます。これはブラウザが描画を別のプロセスで動かすことに頼っていて、確かめてあるのはデスクトップの Chromium 系のブラウザです (Google Chrome 159・macOS。自動テストは Playwright の Chromium)。メモリの少ない端末などでブラウザがプロセスを分けないと、無限ループの間はエディタも止まります
- ファイル名の拡張子は `.js` です。`.js` のファイルを読み込んだときの言語は、今までどおり JavaScript です
- **証明 (proof) には、実行の開始と終わり方を 1 件ずつ記録します**。止めた・やり直した・閉じたは `aborted`、例外は `failure`、起動できなかったときと出力の上限は `error` です。描画の内容とフレームは記録しません

**p5.js について**: 配信物には [p5.js](https://p5js.org/) 1.11.10 (npm の `p5`) を、変更を加えずに独立したファイルとして含めています。ライセンスは LGPL-2.1 で、全文 (`/runner/p5/p5-license.txt`) と、ソースの在処 (`/runner/p5/p5-notice.txt`。<https://github.com/processing/p5.js/tree/v1.11.10>) を一緒に配っています。

### プログラムの引数 (C / C++)

ターミナルの見出しの「引数」ボタンで、アクティブなタブのプログラムに渡す引数 (`argv[1]` 以降) を設定できます (#712。全モードで学生が編集できる)。`argv[0]` は従来どおり `main` で、引数が無ければ argc = 1 です。

- **1 つの欄が 1 つの引数**で、シェルの解釈はしません。空白・引用符・日本語を含む文字列も欄の値のまま 1 つの引数になり、空の欄は空文字列の引数になります
- **タブごと**に、モード・配布物の作業スペース別の localStorage (`typedcode-run-args` と、casual 以外はその名前のサフィックス) に保存します。リロードしても残り、設定メニューのリセットと、起動時に前のセッションを消して始めるとき (復旧ダイアログの「完全に削除する」と exam) に消えます。言語を変えても消えません (C / C++ に戻すとまた使えます)。保存に失敗したとき (ブラウザの保存領域の容量切れ・使えない環境) は、ダイアログにエラーを出して開いたままにし、引数は保存しません
- **渡せるのは C / C++ だけ**です。ほかの言語のタブではボタンを押せません (保存済みの引数があっても渡さず、実行するとターミナルにその旨を 1 行出します)
- **上限**は 32 個・1 つ 1024 文字 (JavaScript の文字列の長さ)、NUL 文字は使えません (C の argv に入らない。値の正本は `packages/editor/src/execution/runArgs.ts` の `MAX_RUN_ARGS` / `MAX_RUN_ARG_LENGTH`)。超えた引数は保存せず、ダイアログに理由を出します (追加は 32 個で止まり、欄の長さは入力で止まる)。保存されている値が壊れている・上限を超えているときは、引数なしとして扱います
- 実行するとターミナルに `$ Arguments (N): [...]` (各引数を JSON の文字列で。C1 制御文字 U+0080〜U+009F も `\u0080` の形で表示する) を出します。値は実行を始めた時点で固定し、実行中に編集しても次の実行から効きます
- **引数は証明 (proof) に記録しません** (stdin と同じく実行の入力で、ソースへの打鍵ではない)。配布物 (`.tcclass` / `.tcexam`) で指定する仕組みはありません

### 実行で使うファイル (C / C++、自由利用だけ)

ターミナルの見出しの「ファイル」ボタンで、プログラムに読ませる入力ファイルを追加し、プログラムが書いたファイルをダウンロードできます (#705)。授業・課題・試験ではボタンが出ず、実行も従来のままです。

- **入力**は `fopen("名前", "r")` で読めます。一覧は 1 組だけで、どのタブの実行にも同じものを渡します。実行ごとに複製を渡すので、プログラムが書き換えても PC 上の元のファイルと一覧は変わらず、次の実行にも残りません。実行中に一覧を変えても、効くのは次の実行からです
- **生成物**は `fopen("output/名前", "w")` のように `output/` の下に書いたファイルだけです (フォルダは用意してあります)。プログラムが 0 以外で終わっても取り出せます。一覧にあるのは最後の実行の分だけで、次の実行を始めると空になり、停止した実行の分は出ません。取り出せなかったものは、終了コードとは別に理由を出します
- **ページの中 (メモリ) にだけ置き**、ブラウザの保存領域・証明 (proof)・書き出す ZIP・救出ファイルのどれにも入れません。リロードすると消えます
- **上限**は 1 つ 16 MiB・合計 32 MiB、入力は 32 個・生成物は 64 個です (入力の値と名前の規則の正本は `packages/shared/src/exam/inputFiles.ts`、生成物は `packages/code-runtime/src/executors/files/executionFiles.ts`)。選んだファイルに 1 つでも使えないものがあれば、どれも追加せずに理由を出します。同じ名前のファイルを入れ替えるには、先に一覧から外します
- C / C++ 以外の言語の実行には渡しません。ほかの言語のタブでもダイアログは開けて、生成物を取り出せます

## 開発

```bash
npm run dev      # http://localhost:5173
npm run build
npm run preview
```

## 主要な仕組み

### イベント記録の流れ

```
User Action
    ↓
InputDetector (paste/drop 検出) / CopyDetector (コピー・切り取りの検出)
    ↓
OperationDetector (Monaco 変更イベント → 操作種別。IME の composition 系は CompositionTracker が composition に対応付けた編集にだけ付ける)
    ↓
KeystrokeTracker / MouseTracker など
    ↓
EventRecorder (キューイング、fire-and-forget)
    ↓
TypingProof.recordEvent() (@typedcode/shared)
    ↓
HashChainManager → PoswManager (Web Worker)
    ↓
StoredEvent → IndexedDB (イベント本体) + sessionStorage (タブ状態)
```

> IME の変換入力 (`insertCompositionText` / `insertFromComposition` / `deleteCompositionText`) は、Monaco の `onDidCompositionStart` / `onDidCompositionEnd` と編集の範囲を対応付けて分類します (#720)。文字種では推定しないので、composition を経ない複数文字の 1 行の挿入は、日本語などを含んでいても `insertReplacementText` として記録されます。

> proof データを localStorage に置くことはありません。イベント本体は IndexedDB (`typedcode-session`)、タブ状態は sessionStorage (`typedcode-tabs`) に保存されます (モード・配布物の作業スペース別に名前空間化。[system-spec §5.1](../../docs/system-spec.md))。

### Fire-and-Forget 記録

UI をブロックせずにイベントを記録します。

1. `record(event)` は即座に返る
2. PoSW 計算は Web Worker で実行 (反復数は `POSW_ITERATIONS` 固定)
3. UI は処理中の件数を `queuedEventCount` で表示
4. イベントは IndexedDB へ逐次保存

これにより暗号処理の負荷があってもタイピングの応答性が保たれます。

### 内部ペースト検出

外部からの貼り付けと、同一セッション内の自己コピーを区別します。キー (Ctrl+V / Cmd+V)・右クリックのメニュー・コマンドパレットのどれで貼っても、記録は同じです。

1. エディタの中でコピー・切り取りした文字列 (クリップボードに入ったものと同じ) を `SessionContentRegistry` に登録し、`copyOperation` として証明に記録。切り取りは、本文から消す編集より前に記録
2. ペースト発生時、貼り付けテキストを、登録済みの文字列と、開いている全タブの今の本文に照合 (改行コードの違いは無視)
3. 一致 → `insertFromInternalPaste` (許可、ピュアタイピングを破らない)
4. 不一致 → `insertFromPaste` (禁止、外部入力としてマーク)

これにより、自身がタイプしたコードのコピー＆ペーストは、元を消した後や切り取った後でも、ペナルティなしで許容されます。検索・置換の窓の入力欄、定義を覗く窓、エディタの外 (ターミナル・問題パネルなど) でのコピーは登録も記録もしません。

### 署名付きチェックポイント (時刻アンカリング)

直前のチェックポイントから **100 イベント** または **10 秒** のいずれかが先に成立した時点でチェックポイントを生成し、Workers の `/api/checkpoint/sign` で ECDSA-P256 署名と `serverTimestamp` を付与します。

- ネットワーク不安定下でも堅牢なよう、`SignedCheckpointService` はシングルフライトで順次フラッシュ
- 同一内容の再送はサーバ側の冪等処理 (`isIdempotentSigningRetry`) で吸収
- 署名失敗してもチェーン本体は継続 (best-effort)

### セッション復旧

ブラウザの再読み込みや予期せぬ終了に備えます。

1. イベントは IndexedDB へ逐次保存
2. リロード時に `sessionResumed` イベントを記録
3. 直前の保存状態からハッシュチェーンを継続
4. PoSW の計算待ちだったイベントは復元しない (チェーンに載らない。下の「[保存の時点と、失われうる範囲](#保存の時点と失われうる範囲)」)

### テンプレート注入

試験のスターターコードなどテンプレートをロードする場合の扱い。

1. `templateInjection` イベントを記録
2. 注入されたコンテンツはユーザータイプ分とは別に追跡
3. ピュアタイピング判定はテンプレートとユーザー入力を区別して評価

## 保存の時点と、失われうる範囲

入力した内容がいつブラウザの保存領域に書き込まれ、ブラウザやタブが落ちたときに何が失われうるか、どう取り戻すかをまとめます (#894)。保存先の一覧は [system-spec §5.1](../../docs/system-spec.md) にあります。イベント本体と、エディタの内容を含むタブの行、閉じたタブは IndexedDB (`typedcode-session`) に、リロードで使う軽量なタブ状態 (イベントを含まない) は sessionStorage (`typedcode-tabs`) に置きます (名前はモード・配布物の作業スペース別に名前空間化)。sessionStorage はリロードでは残り、タブを閉じると消えます。

### 保存までの遅れ

| 何を | どこへ | いつ |
|---|---|---|
| 証明のイベント (打鍵など) | IndexedDB | PoSW の計算が済んでハッシュチェーンに確定したとき、その場で 1 件ずつ、確定した順に書く |
| エディタの内容とタブの状態 | IndexedDB、続けて sessionStorage | 記録の受付や確定があるたびに保存を予約し、最後の予約から 100ms 次の予約が来なかったときにまとめて書く (`TabManager` の `SAVE_DEBOUNCE_MS`)。打ち続けている間や PoSW の計算待ちが続く間は予約が延び続けるので、書くのは手が止まった後になる |
| 同上 (ページを離れるとき) | sessionStorage だけ | `beforeunload` で同期的に書く (リロードの復元用)。IndexedDB への書き込みは待たない |

PoSW の計算待ちのイベント (処理待ち) はメモリにしか無く、IndexedDB にも sessionStorage にも書きません。処理待ちがある間、ステータスバーの保存状態は「保存待ち」になります。

### ブラウザやタブが落ちたときに失われうるもの

- **証明に残らないもの**: 落ちた時点で処理待ちだったイベントと、確定していても IndexedDB への書き込みが完了 (transaction の commit) していなかったイベント。処理待ちの量は PoSW の計算の遅れで決まるので、決まった秒数ではなく、端末の速さと打鍵の量で変わります。リロードでも処理待ちのイベントは復元しません
- **エディタに出る内容**: 再開すると、保存済みのイベントから組み立て直した内容 (証明に載っている版) を出します。保存済みのエディタの内容がこれと食い違うとき (処理待ちの打鍵が内容にだけ残っていたときなど) は、元の内容を「証明に記録されなかった編集」として消さずに残し、通知から差分の表示とダウンロードができます ([system-spec §5.4.1](../../docs/system-spec.md))。証明には入らないので、要る部分はエディタに打ち直します
- 保存済みのエディタの内容は、ブラウザごと落ちた (`beforeunload` を経ない) ときは最後に保存が済んだ時点のもの、リロードのときは離れる直前のもの (sessionStorage) です

### 保存に失敗したとき

ステータスバーの保存状態 (`#sync-status-item`) は、PoSW の進み具合ではなく保存の成否を表します (定義は `src/ui/tabs/syncStatus.ts`)。

| 表示 | 意味 |
|---|---|
| 同期済み | IndexedDB と sessionStorage の両方に保存でき、処理待ちも無い |
| 同期中... | 保存している |
| 保存待ち | 保存の予約中か、処理待ちのイベントがある |
| 一部のみ保存 | IndexedDB か sessionStorage の片方にだけ保存できた |
| 保存失敗 | どちらにも保存できなかった |

- 「一部のみ保存」「保存失敗」は、次の保存が成功するまで表示を変えません (打鍵で「保存待ち」に戻さない)。失敗した保存は 2 秒から倍々に、最大 60 秒の間隔で試し直します (`TabManager` の `SAVE_RETRY_INITIAL_MS` / `SAVE_RETRY_MAX_MS`)。その間に新しい入力があれば、その保存が試し直しを兼ねます
- IndexedDB への保存の失敗が容量切れらしいときは、セッション中 1 回だけ「保存できませんでした。ディスクの空き容量が不足している可能性があります」と通知します。保存先 (IndexedDB) に接続できなくなったときと、新しい版が別のタブで開かれたときも通知します
- 1 つのタブのイベントが非常に多い (約 50 万件) と、sessionStorage への保存が容量超過で失敗し、IndexedDB に保存できていても保存状態は「一部のみ保存」になります。その間、リロードで使うタブ状態は更新されません (#874)
- 保存に失敗していても、証明のエクスポートは止めません (証明はメモリ上のチェーンから作ります)
- 起動時にも空き容量を試し (書き込む量は [system-spec](../../docs/system-spec.md) の `STORAGE_PROBE_BYTES`)、書けなければ警告を出します。警告であって、「このまま続ける」で使い続けられます

### ブラウザが保存領域を消しうること

TypedCode は `navigator.storage.persist()` を呼ばず、保存領域を消さないようブラウザに求めていません。このため保存領域はブラウザの都合で消せる扱い (best-effort) で、ディスクの空きが逼迫すると、ブラウザが利用者に確認せずにこのサイトのデータ (IndexedDB を含む) を消すことがあります。利用者がブラウザの閲覧データ (サイトのデータ) を削除したときも消えます。TypedCode 自身は容量の監視も、逼迫したときの削除もしません。ブラウザ内の保存だけに頼らず、提出するものと残したいものは、エクスポートか救出でファイルに書き出してください。

### 授業・課題の作業スペース

`.tcclass` を「問題を読み込む」で開くと、配布物ごとの作業スペース (`/w/class/<classId>/<方針>`) に移ります (#646、[ADR-0062](../../docs/adr/0062-workspace-per-distributed-package.md))。練習 (`/`) からも開けます。

- 配布物 (classId) か方針 (教室で実施 / 持ち帰り) が違えば、タブも問題文も別になります。元のページや別の配布物のタブは消えず、その URL を開くと続きから書けます
- 同じ配布物の改訂版を読み込むと、書いたコードと記録はそのままで、問題文だけが新しくなります。足された問題にだけタブが増えます
- いまの作業を保存できないときは移りません。「このモードをリセット」で消えるのは、開いている作業スペースのデータだけです
- 証明の `mode` は配布物の方針で決まります (スクリーンショットを撮るなら `class`、撮らないなら `assignment`)

### 試験の作業スペース

`/exam` で問題パッケージ (`.tcexam`) を選ぶと、出題者の署名を確かめてから、その試験の作業スペース (`/w/exam/<examId>`、variant があれば `/w/exam/<examId>/<variant>`) に移り、監督コードの入力から始まります (#889、[ADR-0063](../../docs/adr/0063-exam-workspace-unlocks-in-its-own-gate.md))。

- 試験 (examId と variant) が違えば、記録は別になります。別の試験を始めても前の試験の復旧は出ず、前の試験の URL を開くか同じ `.tcexam` を選ぶと、前の記録を再開できます
- 開始前にリロードしても、選んだファイルは残ります。監督コードと解錠前の問題文は、URL にもブラウザの保存領域にも書きません
- 同じ試験で内容の違うファイルを選んで前の記録を再開すると、内容が違うことを知らせます。記録は元の問題のまま続きます
- この版より前に `/exam` で始めた試験が残っているときは、`/exam` でこれまでどおり再開できます

### 取り戻す方法

- **リロード**: 同じタブを再読み込みすると、確認なしに続きから復元します (sessionStorage のタブ状態と、IndexedDB のイベント)
- **タブやブラウザを閉じた後・落ちた後**: 同じモード (配布物から開いたものなら、同じ作業スペースの URL か、同じ `.tcclass` / `.tcexam`) を開き直すと「前回のセッションが見つかりました」が出て、「再開する」で IndexedDB から復元します。試験以外では、「新規セッション」を選んでも既定の「前回のファイルを残す」なら、前回のファイルは閉じたタブとして残ります
- **閉じたタブから開き直す** (#317 / #876、[ADR-0057](../../docs/adr/0057-keep-closed-tabs-as-archive.md)): 試験以外では、閉じたタブのコードと記録を IndexedDB に残し、メインメニューの「閉じたタブ」から開き直すと続きから記録できます。自動では消さず、消えるのは「完全に削除する」とリセットを選んだときだけです (ブラウザが保存領域ごと消したときを除く)。試験ではタブを閉じると削除し、この項目も出しません。扱いの一覧は [system-spec §5.1](../../docs/system-spec.md)
- **救出** (#300 / #544、[ADR-0042](../../docs/adr/0042-rescue-code-before-proof.md)): 設定メニューの「コードを救出 (証明なし)」(問題パネルがあるときは、パネル下部の「ログをダウンロード」の隣にもある) は、IndexedDB・認証・PoSW・ネットワークの成否を待たずに、エディタの内容とメモリ上の記録、残してある「証明に記録されなかった編集」をファイルに書き出します。保存に失敗しているときや IndexedDB に接続できなくなったときでも、コードを持ち出せます。証明ではないので提出の正本にはなりません。形式は [system-spec §5.4](../../docs/system-spec.md)

## 環境変数

| 変数 | 説明 | 必須 |
|----------|-------------|----------|
| `VITE_TURNSTILE_SITE_KEY` | Turnstile サイトキー | 任意 |
| `VITE_API_URL` | Workers API のエンドポイント | 任意 |

## ビルド時に注入される情報

ビルドプロセスは以下の変数をソースに注入します。

```typescript
__APP_VERSION__      // ビルドに渡した版 (TYPEDCODE_VERSION。タグ名から v を除いたもの。未指定なら dev+<コミット>)
__GIT_COMMIT__       // Git commit hash
__GIT_COMMIT_DATE__  // Git commit の日付
__BUILD_DATE__       // ビルド時刻
__STABLE_APP_URL__   // このアプリの安定版の URL (scripts/app-origins.mjs の production)。beta のビルドの画面が出すリンクの先
```

## 依存関係

版は各パッケージの `package.json` を参照してください (README には書き写しません)。

| パッケージ | 用途 |
|---------|---------|
| @typedcode/shared | 証明エンジンと型定義 |
| @typedcode/code-runtime | コード実行 (実行器・ターミナル・実行コントローラ。内部ライブラリ) |
| @typedcode/app-ui | 共有 UI (モーダル・ダイアログの a11y・markdown・Monaco の設定・外からの文字列のドロップ・共通 CSS。内部ライブラリ) |
| monaco-editor | コードエディタ本体 |
| @xterm/xterm | ターミナルの CSS (xterm.css。ターミナル本体は code-runtime) |
| jszip | ZIP エクスポート |
| yaml | テンプレート YAML 解析 |
| vite | ビルドツール (rolldown) |

## スクリーンショット機能

スクリーンショットは以下のタイミングで取得されます。

- 共有を始めたときと、その後の定期取得 (間隔は設定可能)
- 離脱 (window blur) の直後と、離れている間の 5 秒ごと
- 編集画面に戻ったとき (window focus)。写るのは戻ったときの画面で、離れている間に見ていた画面ではない
- 手動操作

離脱の直後と復帰時の撮影には上限があり、短い時間に往復を繰り返すと最後の 1 枚に畳まれます (`FocusCaptureLimiter`)。

撮影できるのは共有した画面だけです。別の端末や、共有の範囲の外 (共有していないディスプレイなど) は写りません。ブラウザが渡した最後のフレームを撮るので、離脱の直後の画像に離脱先の画面が写っているとは限りません。

ストレージ: IndexedDB + SHA-256 ハッシュ検証
エクスポート: ZIP 内 `screenshots/` ディレクトリ + `manifest.json`。入るのは、書き出した証明のどれかが撮影を記録した画像だけです (閉じたタブだけが記録した画像は入りません。端末には残り、タブを開き直して書き出せば入ります。前のセッションで閉じたタブでも同じです)
