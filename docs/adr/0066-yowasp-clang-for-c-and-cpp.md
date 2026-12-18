# ADR-0066: C / C++ のコンパイラを npm の `@yowasp/clang` (clang 22) に替え、ドライバの子プロセスを実行器が代わりに起こす

- **Status**: Accepted
- **Date**: 2026-12-18
- **Deciders**: @shinyaoguri
- **PR / Commit**: (#573 を閉じる PR。C も含める決定は #573 のメンテナ決定 2026-12-18)

## Context

C / C++ の実行系は、Wasmer レジストリの `syrusakbary/clang` 0.1.1 の webc を使ってきた。この webc は clang 16 と libc++ 19.1.6 の組み合わせで、版が食い違っていた。libc++ 19 は Clang 17 以降を要求する。そのため C++ で `<iostream>` / `<string>` / `<vector>` を取り込むと、コンパイルが終わらないかクラッシュした (#490 の切り分け)。#871 は、libc++ の `<__config>` が出す版の `#warning` を `-include` の guard で黙らせる手当てだった。

2026-11-23 のメンテナの決定は次のとおり (#573)。

- 版の揃った**既存の配布物**を探し、見つかって動けば差し替える
- **コンパイラの自前ビルドと、その配布の保守はしない**

2026-12-18 に調べた結果 ([#573 の記録](https://github.com/shinyaoguri/typedcode/issues/573#issuecomment-7839198881))。

- Wasmer レジストリには clang 16 系しか無かった (`syrusakbary/clang` 0.1.1、`clang/clang` 0.160000.1)
- npm の `@yowasp/clang` 22.0.0-git20695-13 (YoWASP。ISC) は clang 22.1.6 と libc++ 22.1.6 で、版が揃っている
- 中の `gen/llvm.core.wasm` は、clang・wasm-ld などを 1 つにまとめた LLVM の実行ファイルである。jco で component に包まれているが、このモジュール自体は import が `wasi_snapshot_preview1` だけの、普通の WASI preview1 のモジュールである。sysroot (wasi-libc・libc++・libc++abi・clang の resource dir) は `gen/llvm-resources.tar` にあり、`/usr` に置く前提になっている
- このモジュールを本番と同じ `@wasmer/sdk` 0.19.1 で読み込み、`<iostream>` / `<string>` / `<vector>` / `std::cin` を使うプログラムがコンパイル・リンク・実行まで通った
- 同梱の libc++abi には例外の実体が無い。clang 22 は wasm の C++ で例外を既定で有効にするので、`-fno-exceptions` を付けないと `<iostream>` だけのプログラムもリンクで落ちる。`try` / `throw` は使えない

前提:

- WASI ではプロセスを起こせない (`posix_spawn` が無い)。clang のドライバは cc1 と wasm-ld を子プロセスとして起こすので、ドライバをそのまま動かすとコンパイルできない。YoWASP 自身は `clang -###` の出力から子プロセスのコマンド列を読み取り、順に動かしている (`runClang`)
- Wasmer のサンドボックスに置けるファイルは `/workspace` の下だけで、プロセスごとの `/tmp` は共有されない
- C / C++ の実行系は専用の Worker の中で動き、取得した配信物はメイン側で持ち越す (ADR-0059)。配信物は R2 に置き、版と圧縮後のハッシュで URL を分ける (#1062)。進み具合は展開後の量で数える (#1069)

## Considered Options

### Option A: `@yowasp/clang` の `llvm.core.wasm` を Wasmer で動かし、ドライバの子プロセスを実行器が起こす (採用)

- Pros: 実行器の基盤 (Wasmer・専用の Worker・サンドボックス・入出力・停止・入力ファイルと生成物) をそのまま使える。C と C++ を 1 つのコンパイラで扱える。版が揃い、C++ の標準ライブラリが使える
- Cons: `llvm.core.wasm` を素の WASI として使うのは、YoWASP の公開 API ではなく、パッケージの中身に頼っている。`-###` の出力の読み取りを実行器が持つ。例外は使えない

### Option B: YoWASP 自身の実行環境 (`runClang`) で Worker の中でコンパイルし、実行だけを Wasmer に残す

- Pros: YoWASP の公開 API に乗る。ドライバの代行は YoWASP が持つ
- Cons: コンパイルと実行で WASI の実装が 2 つになる (jco の preview2 の shim と Wasmer)。入力ファイル (#992)、停止 (ADR-0059)、診断の受け渡しを 2 つの実行環境にまたがって作り直すことになる。npm のバンドル (`bundle.js`) を Worker に取り込むため、配信の形も変わる

### Option C: C++ だけを `@yowasp/clang` に替え、C は今の webc のまま残す

- Pros: C の挙動 (#710 のフラグ・診断) を変えずに済む
- Cons: 約 105 MB のコンパイラを 2 つ配り、保守する。C と C++ で clang の版が違い、同じ診断に違う文言が出る。C の OS の API (pthread・signal など。WASIX の libc で一部動いていた) を保てるのはこの案の利点だった

### Option D: 版の揃った clang を自前でビルドして webc にする

- Cons: 2026-11-23 の決定 (自前ビルドと配布の保守はしない) に反する

## Decision

**Option A を採る**。C と C++ を、npm の `@yowasp/clang` の `llvm.core.wasm` と sysroot で動かす。決め手は 2 つある。実行器の基盤 (Wasmer と ADR-0059 の Worker) を変えずに版の食い違いを解消できること、そして配布物を 1 つに保てること。

1. **配信物**: npm の tarball から `gen/llvm.core.wasm` と `gen/llvm-resources.tar` の中身を取り出し、1 つの tar (`llvm.wasm` と `usr/…`) にまとめる。これを従来どおり Brotli で圧縮し、R2 に置く。中身は npm の公開物のバイト列そのままで、ビルドはしない。1 つにまとめるのは、取得・進み具合・失敗の扱い・URL の版とハッシュ (#1062 / #1069) を 1 つの取得のまま保つため
2. **読み込み**: 実行器は tar をメモリ上で読み、`llvm.wasm` をモジュール、`usr/…` を `/usr/…` のファイルとして `packages.create` でパッケージにする。コマンドは `clang` / `clang++` / `wasm-ld` の 3 つで、どれも同じモジュールを指す。argv[0] (コマンド名) でツールが切り替わる
3. **ドライバの代行**: 実行器はまず `clang -###` (C++ は `clang++ -###`) を動かす。出力から子プロセスのコマンド列 (cc1 を入力ごとに 1 本と wasm-ld) を読み取り、同じサンドボックスで順に起こす。`/tmp/` を指す中間ファイルは、`/workspace` の下の実行系の予約名へ置き換える。どのプロセスも停止の対象にする (ADR-0059 の `holdProcess`)
4. **フラグ**: target は `wasm32-wasip1` にする (clang 22 では `wasm32-wasi` が非推奨の警告になる)。`clock()` (#714) のため、`-D_WASI_EMULATED_PROCESS_CLOCKS` と `-lwasi-emulated-process-clocks` を渡す (clang 22 のドライバはマクロを足さない)。C++ には `-fno-exceptions` を付け、#871 の guard は外す。C のフラグ (#710) の値は変えない
5. **例外は非対応**: `try` / `throw` はコンパイルエラーになる。利用者向けの README に制限として書く

## Consequences

### Positive

- C++ の標準ライブラリ (`<iostream>` / `<string>` / `<vector>` など) が使える。#871 の guard が要らなくなる
- C と C++ が同じ clang 22 で動き、配る配信物は 1 つのまま (展開後の大きさは約 104 MB で、従来の webc の約 109 MB とほぼ同じ)

### Negative / Trade-offs

- `llvm.core.wasm` を素の WASI として使うのは、YoWASP の公開 API ではない。将来の版で中身が component だけになるなどすると、そのままでは使えなくなる。そのときの退路は Option B (YoWASP の `runClang` を Worker の中で使う)。版を上げるときは、配信物のスクリプトが構造 (`llvm.wasm` が WASI のモジュールであること・sysroot の在処) を検査する
- `-###` の出力の形 (ヘッダの行・`"…"` で括った引数の行) に頼る。clang の版を上げたら、ドライバの代行のユニットテストの fixture を新しい出力で取り直す
- 例外が使えない。授業で例外を扱う C++ は書けない
- libc が WASIX の libc (旧 webc) から素の wasi-libc (wasm32-wasip1) に替わる。旧 webc で一部動いていた pthread (`pthread_create` が ENOTSUP)・`signal` / `raise` (`<signal.h>` が `#error`)・`pipe`・`fork`・`system`・`<threads.h>` の `thrd_create` は、コンパイルかリンクで落ちるか、実行時に失敗する。E2E に頼るものは無く、メンテナが受け入れた (2026-12-18。#573)。授業で扱うなら、ネイティブの環境で学ぶ (`docs/c-native-environment.md`)
- wasi-libc はホストの作業ディレクトリを使わず、`/` から相対パスを解決する。stdout の支援コード (#709) の constructor で `chdir("/workspace")` を呼び、入力ファイルと生成物 (#992) の相対パスを従来どおりに保つ
- clang 16 から 22 へ上がるので、C の診断の文言や警告の出方が変わりうる。nightly の実 clang の spec で確かめる

### Follow-ups / 残課題

- 例外を使えるようにする (例外の実体を持つ libc++abi を含む既存の配布物が出たら見直す)

## References

- `packages/code-runtime/src/executors/c/CExecutor.ts` (初期化とドライバの代行)、`clangBundle.ts` (tar の読み書き)、`clangDriver.ts` (`-###` の読み取り)
- `scripts/clang-asset.mjs`、`packages/editor/scripts/update-clang.sh`、`packages/editor/scripts/README.md`
- ADR-0059 (専用の Worker と配信物の持ち越し)、ADR-0051 (残課題の #573)
- #573、#490、#871、#714、#710、#1062、#1069
- [YoWASP Clang](https://github.com/YoWASP/clang) (`runClang` の `-###` の読み取り)
