# C / C++ コンパイラの更新

editor と作問画面が使う webc を Cloudflare R2 の `typedcode-assets` に置く。初回取得の実測は [#717](https://github.com/shinyaoguri/typedcode/issues/717#issuecomment-7778703105)、圧縮と更新手順は [#1062](https://github.com/shinyaoguri/typedcode/issues/1062)。

## 下見と公開

リポジトリのルートで Node.js 24 以降と `npm ci` 済みの環境を使う。公開時は対象バケットに書ける Wrangler の認証が要る。

1. [Wasmer の clang](https://wasmer.io/syrusakbary/clang) の版と webc hash を確認する。`packages/editor/scripts/update-clang.sh` は最新版を照会し、版が変わっていれば hash を尋ねてダウンロードする。既定では圧縮の下見まで。同じ版では終了する。
2. 元の webc の SHA-256、版、圧縮前後の大きさ、生成する URL を確認する。新しい版が使う標準ライブラリやフラグの互換性も確認する。公開する場合だけ `packages/editor/scripts/update-clang.sh --publish` を実行する。
3. 同じ版を再圧縮する場合や、入手済みの webc をそのまま公開する場合は、代わりに次を使う。例のファイルは展開済みの webc。

```sh
node scripts/clang-asset.mjs 0.1.1 /tmp/clang.webc
node scripts/clang-asset.mjs 0.1.1 /tmp/clang.webc --publish
```

## キャッシュと切り替え

- [origins.ts](../../code-runtime/src/origins.ts) が版と圧縮後 SHA-256 の先頭 16 桁から URL を作る。展開後の大きさ `CLANG_BUNDLE_SIZE` も同じファイルに持ち、取得の進み具合の分母にする (`Content-Length` は圧縮後の量なので使えない。#1069)。新版でも同じ版の再圧縮でも、配信するバイト列が変われば URL が変わる。末尾の `.bin` は [Cloudflare の標準キャッシュ対象](https://developers.cloudflare.com/cache/concepts/default-cache-behavior/)。`Content-Encoding: br` でブラウザが展開する。キャッシュは `public, max-age=31536000, immutable, no-transform`。
- [配信スクリプト](../../../scripts/clang-asset.mjs) は Brotli quality 9 で圧縮し、展開結果を照合する。`--publish` では既存キーを確認し、404 のときだけ作成する。公開 URL で本文全体・圧縮・キャッシュ指定・CORS・2 回目の CDN HIT を確認した後にだけ、版とハッシュと展開後の大きさを一緒に書き換える。途中で失敗したら応答と設定を確認し、同じ入力で再実行できる。既存キーの内容が違う場合は上書きせず、原因を調べる。
- 公開だけでは利用中のアプリは切り替わらない。差分と下記テストを確認し、PR に版、元の SHA-256、転送量、検証結果を残す。旧版のアプリが後から初めて C を実行する場合にも備えて、旧キーは削除・パージしない。問題があれば参照を前のコミットの状態に戻して通常のリリース手順を踏む。

## 検証

```sh
node --test scripts/clang-asset.test.mjs
NIGHTLY=1 npm run test -w @typedcode/e2e -- c-runtime-lazy.spec.ts code-execution-c-python.spec.ts --grep 'JS だけの起動|最初の C の実行|起動では C の実行系'
NIGHTLY=1 npm run test:build -w @typedcode/e2e -- --grep 'C(\+\+)? の hello'
```

コンパイラの版を上げる場合は、さらに `NIGHTLY=1 npm run test -w @typedcode/e2e -- --grep @nightly code-execution-c` で C / C++ の回帰を確認する。
