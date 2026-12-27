# C / C++ コンパイラの更新

editor と作問画面の C / C++ の実行系は、npm の [`@yowasp/clang`](https://www.npmjs.com/package/@yowasp/clang) (YoWASP。ISC) から作る clang の bundle を Cloudflare R2 の `typedcode-assets` から取得する。bundle は tarball の `gen/llvm.core.wasm` を `llvm.wasm`、`gen/llvm-resources.tar` の中身 (sysroot) を `usr/…` に置いた 1 つの tar で、中身は npm の公開物のバイト列そのまま (ビルドはしない)。形式は [clangBundle.ts](../../code-runtime/src/executors/c/clangBundle.ts)、選んだ理由は [ADR-0067](../../../docs/adr/0067-yowasp-clang-for-c-and-cpp.md)。初回取得の実測は [#717](https://github.com/shinyaoguri/typedcode/issues/717#issuecomment-7778703105)、圧縮と更新手順は [#1062](https://github.com/shinyaoguri/typedcode/issues/1062)。

## 下見と公開

リポジトリのルートで Node.js 24 以降と `npm ci` 済みの環境を使う。公開時は対象バケットに書ける Wrangler の認証が要る。

1. `packages/editor/scripts/update-clang.sh` は `npm view @yowasp/clang version` で最新版を照会し、`origins.ts` の `CLANG_VERSION` と違えば `npm pack` で tarball を一時フォルダに取る (npm が integrity を照合する。install scripts は動かない)。既定では bundle の組み立てと圧縮の下見まで。同じ版では終了する。
2. tarball と bundle の SHA-256、版、圧縮前後の大きさ、生成する URL を確認する。スクリプトは tarball の `package.json` の名前と版、bundle の構造 (先頭の `llvm.wasm` が wasm のモジュールであること、`/usr/include/c++/v1/__config` と `/usr/lib/wasm32-wasip1/libc++.a` があること) を検査する。新しい版の標準ライブラリやフラグの互換性も確認する (`llvm.core.wasm` を素の WASI のモジュールとして使うのは YoWASP の公開 API ではないので、中身の形が変わっていないかを見る。ADR-0067)。公開する場合だけ `packages/editor/scripts/update-clang.sh --publish` を実行する。
3. 同じ版を再圧縮する場合や、入手済みの tarball をそのまま使う場合は、代わりに次を使う。例のファイルは `npm pack @yowasp/clang@22.0.0-git20695-13` が作る tarball。

```sh
node scripts/clang-asset.mjs 22.0.0-git20695-13 /tmp/yowasp-clang-22.0.0-git20695-13.tgz
node scripts/clang-asset.mjs 22.0.0-git20695-13 /tmp/yowasp-clang-22.0.0-git20695-13.tgz --publish
```

## キャッシュと切り替え

- [origins.ts](../../code-runtime/src/origins.ts) が版と圧縮後 SHA-256 の先頭 16 桁から URL (`wasm/clang-bundle-<版>-<ハッシュ>.br.bin`) を作る。展開後の大きさ `CLANG_BUNDLE_SIZE` も同じファイルに持ち、取得の進み具合の分母にする (`Content-Length` は圧縮後の量なので使えない。#1069)。圧縮後の大きさ `CLANG_TRANSFER_SIZE` は、読み込みの表示に通信量として出す (#1527)。新版でも同じ版の再圧縮でも、配信するバイト列が変われば URL が変わる。末尾の `.bin` は [Cloudflare の標準キャッシュ対象](https://developers.cloudflare.com/cache/concepts/default-cache-behavior/)。`Content-Encoding: br` でブラウザが展開する。キャッシュは `public, max-age=31536000, immutable, no-transform`。
- [配信スクリプト](../../../scripts/clang-asset.mjs) は bundle を決定的な tar に組み、Brotli quality 9 で圧縮し、展開結果を照合する。`--publish` では既存キーを確認し、404 のときだけ作成する。公開 URL で本文全体・圧縮・キャッシュ指定・CORS・2 回目の CDN HIT を確認した後にだけ、版とハッシュと展開後・圧縮後の大きさを一緒に書き換える。途中で失敗したら応答と設定を確認し、同じ入力で再実行できる。既存キーの内容が違う場合は上書きせず、原因を調べる。
- 公開だけでは利用中のアプリは切り替わらない。差分と下記テストを確認し、PR に版、tarball の SHA-256、転送量、検証結果を残す。旧版のアプリが後から初めて C を実行する場合にも備えて、旧キー (Wasmer の webc を置いていた `wasm/clang-0.1.1-…` を含む) は削除・パージしない。問題があれば参照を前のコミットの状態に戻して通常のリリース手順を踏む。

## 検証

```sh
node --test scripts/clang-asset.test.mjs
NIGHTLY=1 npm run test -w @typedcode/e2e -- c-runtime-lazy.spec.ts code-execution-c-python.spec.ts --grep 'JS だけの起動|最初の C の実行|起動では C の実行系'
NIGHTLY=1 npm run test:build -w @typedcode/e2e -- --grep 'C(\+\+)? の hello'
```

コンパイラの版を上げる場合は、さらに `NIGHTLY=1 npm run test -w @typedcode/e2e -- --grep @nightly code-execution-c` で C / C++ の回帰を確認する。ドライバの代行 (`clangDriver`) のユニットテストの fixture は `clang -###` の出力そのものなので、新しい版の出力で取り直す。

版を上げたら、画面から開けるライセンスの一覧 (#1415) も合わせる。bundle の中身 (LLVM・libc++・wasi-libc の版と、`libc.a` に取り込まれているもの) を確かめ直し、`packages/code-runtime/licenses/` の文を上流から取り直して、[runtimeLicenses.ts](../../code-runtime/src/runtimeLicenses.ts) の版・出所・`CLANG_LICENSES_FOR` を書き換える (確かめ方は同じファイルの先頭のコメント)。`CLANG_VERSION` だけを変えると、ユニットテストとビルドが止まる。
