# ADR-0059: C / C++ の実行系 (Wasmer + clang) を専用の module Worker で動かし、停止では Worker を terminate する

- **Status**: Accepted (コンパイラは ADR-0066 で clang 16 の webc から `@yowasp/clang` の clang 22 の bundle に替えた。専用の Worker・停止での terminate・取得物の持ち越しの決定は変わらない)
- **Date**: 2026-11-29
- **Deciders**: @shinyaoguri
- **PR / Commit**: (#711 を閉じる PR。直し方の決定は #711 のメンテナ決定 2026-11-23)

## Context

C / C++ は `@wasmer/sdk` の上の clang 16 (webc) で、エディタの親ページの realm で動いていた (ADR-0041 と ADR-0056 は対象外として残した)。#711 の 1 段目 (PR #752) で、run ごとの `ActiveRun` と段階の境目の確認を入れ、停止した run が利用者のプログラムの起動へ進まないようにした。

しかし実 Clang で確かめると、Wasmer の `Process.kill()` は協調的で、走っている wasm を止めなかった (#711 のコメント 2026-11-20)。

- コンパイル中に止めると、run は約 30ms で `aborted` になる。一方で clang の wasm は SDK の worker の上で、本来のコンパイルの終わり (重いコンパイルで約 30 秒) まで走り続ける。`wasmer.close()` もそれを待つ
- 無限ループの利用者のプログラムも同じで、exit 137 で返った後も worker を塞いだまま残る

累積の影響を計測した (修正前、dev、4 コアの VM の headless Chromium)。無限ループの実行と停止を 12 回繰り返した結果:

| 回 | 残った worker | 塞がった worker | 待機中の CPU | RSS | 実行からプログラムの起動まで |
|---|---|---|---|---|---|
| 1 | 5 | 1 | 1.0 コア | 1050 MB | 1.3 秒 |
| 4 | 20 | 4 | 4.0 コア (使い切る) | 1808 MB | 2.2 秒 |
| 12 | 60 | 12 | 3.97 コア | 3744 MB | 4.6 秒 |

12 回の範囲では、実行できなくなる所までは行かなかった。ただ、止めるたびに CPU とメモリが溜まり、エディタ全体が重くなり続ける。メインスレッドの JS heap は 12 MB のままで、増えているのは worker の側だった。

前提:

- Wasmer の worker pool は SharedArrayBuffer を使うので、実行する場所は cross-origin isolated でなければならない (親は COOP `same-origin` + COEP `credentialless`)
- 本番ビルドでは、SDK が `new URL(..., import.meta.url)` で自分で解決する worker と wasm-bindgen の glue を、`vite.config.ts` の `wasmerSdkBundledWorkers` が差し替えている (#364)
- 利用者の C / C++ のコードは WASI の中で動き、ページの JS や DOM、IndexedDB に届かない。JS / TS (ADR-0041) や Python (ADR-0056) とは事情が違い、#711 で要るのは隔離ではなく確実な停止である

## Considered Options

### Option A: Wasmer の実行系ごと、専用の同じ origin の module Worker に入れ、停止で `terminate()` する

`CExecutor` / `CppExecutor`、SDK、SDK の worker pool (Worker の中から起こす nested worker) を 1 本の Worker に入れる。メイン側は `ILanguageExecutor` を満たす代理だけを持つ。

- Pros:
  - `terminate()` は Worker の中の nested worker と wasm をまとめて止め、協調を要らない
  - 中のロジック (`ActiveRun`・stdin の pipe・エラー解析) をほぼそのまま再利用できる
  - SDK の URL の解決、`worker-src 'self' blob:` の CSP、COEP がそのまま効く。Worker の中でも `crossOriginIsolated` が true になる
- Cons:
  - 停止の後の run は、Worker と Wasmer を作り直して clang を読み直す (下の Consequences の遅れ)
  - メイン側と Worker の間にメッセージの層が 1 段増える
  - Worker の中の様子が page から見えないので、E2E には dev 限定のトレースが要る

### Option B: Option A と同じことを opaque origin の sandbox iframe (ADR-0056 と同じ箱) でやる

- Pros: Python と同じ箱にそろう。iframe の除去で止まる
- Cons (実装・計測はしていない。既知の制約からの判断):
  - SDK の `new URL(import.meta.url)` の解決が壊れる
  - opaque origin の Blob の classic Worker からは module Worker を起こせない (docs/pitfalls/code-execution.md)
  - webc の取得が `Origin: null` の CORS になる
  - CSP の継承と `allow="cross-origin-isolated"` の扱いが要る
  - 一方、C / C++ には隔離で塞ぐべき穴 (#719 のような記録への到達) が無いので、これらを払う理由が無い

### Option C: SDK の内部の worker を参照して強制終了する

- Pros: 構成を変えずに済む
- Cons: 公開の API ではないので、SDK の更新で壊れやすい (#711 で不採用と決定)

### Option D: 現状を仕様として受け入れ、終わらないコンパイルに上限時間を設けるなど別の緩和にとどめる

- Pros: 変更が小さい
- Cons: 停止のたびに CPU とメモリが溜まることは直らない (#711 で不採用と決定)

## Decision

**Option A** を採る。Wasmer と clang を run 用の専用の同じ origin の module Worker (`executors/c/clangWorker.ts`) で動かし、停止では Worker を `terminate()` して、次の run で作り直す。C / C++ のコードは WASI の中にいて、ページの記録に届かない。だから要るのは opaque origin の隔離 (Option B) ではなく、確実に止められる箱である。

契約 (詳細は `packages/code-runtime/docs/pitfalls/code-execution.md`):

- 代理 (`ClangWorkerExecutor`) の `abort()` の動き:
  - run が走っていれば (作り直しの初期化中・コンパイル中・実行中)、Worker を terminate して run を `aborted` で確定する
  - run が無く初期化だけが進んでいれば、Worker を terminate して `ClangInitializationStoppedError` で reject する
  - どちらでもなければ何もしない。`CodeExecutionController` の契約 (aborted を 1 回だけ記録する) は変えない
- メッセージには run の番号を付け、今の Worker の今の run の分だけを扱う
- clang の webc は、最初の Worker が取得したものをメイン側で持ち越し、次の Worker に渡す (取り直さない)
- Worker は cross-origin isolated でなければ初期化しない (fail closed)
- #617 の「C / C++ の実行系は最初の実行まで読み込まない」を保つ。Worker も最初の `initialize()` まで起こさない
- 本番ビルドでは `wasmerSdkBundledWorkers` を `worker.plugins` に置く。Vite 8 では、トップレベルの `plugins` が本番の Worker のバンドルに掛からない

## Consequences

### Positive

- 修正後は、停止のたびに worker が 0 本になり、待機中の CPU は基準 (0.35 コア) に戻る。RSS は dev で約 680 MB、本番ビルドで約 620 MB のまま増えない (同じ手順の計測)
- コンパイル中の停止で、clang が裏で走り続けない。`code-execution-c-abort.spec.ts` の `test.fail()` を外した
- SDK の glue がメインのグラフから外れたので、not-found のページが glue を modulepreload しない状態は保たれた

### Negative / Trade-offs

- 停止の後の最初の実行が遅くなる。本番ビルド、手元の VM で hello の起動まで 1.6〜4.4 秒かかる:
  - 初期化し直し (持ち越した webc から clang を新しい Wasmer に読み込む): 0.5〜2.9 秒
  - 新しい Worker での最初のコンパイル: 0.8〜1.2 秒 (温まった Worker なら約 0.3 秒)
  - 停止から間を置いて再実行するほど長かった
- webc (約 110 MB) をメイン側でも持ち、Worker を作るたびに structured clone で渡す
- Worker の中の様子を E2E から読むため、dev 限定のトレース `window.__tcClangTrace` を足した (本番ビルドからは除かれる。docs/state-contract.md)
- 初期化の後に Worker の `error` が出ても、記録するだけにしている (修正前の親の realm と同じ扱い)。Worker が落ちたまま応答しないと、run は利用者が停止するまで待つ

### Follow-ups / 残課題

- 停止の直後に予備の Worker を温めて、作り直しの遅れを隠す案がある (メモリと引き換え。必要になったら別 Issue)
- run 中の Worker の異常 (メモリ不足で落ちるなど) を検知して run を失敗にする扱いは、実害が出たら別 Issue
- 本番の画面では、読み込み中に `#clang-loading-overlay` が停止ボタンを覆う。読み込み中に止められるのは `/author` (と、おそらく Ctrl+C) だけ

## References

- `packages/editor/src/executors/c/ClangWorkerExecutor.ts`・`clangWorker.ts`・`clangWorkerHost.ts`・`clangWorkerProtocol.ts`
- `packages/editor/vite.config.ts` (`worker.plugins`)
- `packages/e2e/tests/code-execution-c-abort.spec.ts`・`production-build.spec.ts` (#711)・`code-execution.spec.ts` (#820)
- ADR-0041 (JS / TS の sandbox。C / C++ を対象外とした)、ADR-0056 (Python の opaque origin の runner)
- #711、PR #752 (#747)、#617、#364、#573
