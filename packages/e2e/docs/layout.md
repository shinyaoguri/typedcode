# packages/e2e — 構成 (ディレクトリ・命名の規則・設定ファイル)

ディレクトリの構成、spec の命名の規則、設定ファイルの役割を置く。spec を足す・探すときに読む。[AGENTS.md](../AGENTS.md) から移した節で、文中の「下記の罠」は [pitfalls.md](pitfalls.md) を指す。

**個々の spec・helper・スクリプトの説明 (何を確かめるか・Issue 番号) は、そのファイルの先頭の doc コメント (と git の履歴) に書き、この文書には足さない** (#1118)。ファイルごとの一覧を手で保つと、spec を足す並行 PR が同じ行を書き換えて衝突し、一覧も実態からずれていくため。spec の先頭 (import の次) に doc コメントがあることは `scripts/spec-headers.test.mjs` が確かめる (定数や関数に直に付いた doc コメントは、ファイルの説明とみなさない)。

## spec を探す

ファイル名と、先頭の doc コメントを引く (`packages/e2e/` で):

```bash
grep -rl '#1069' tests                  # Issue 番号から
grep -rl 'data-clang-' tests            # 状態契約の属性・セレクタから
ls tests/verify-web-*.spec.ts           # 対象の接頭辞から
head -40 tests/c-runtime-progress.spec.ts  # 先頭の説明を読む
```

helper・`scripts/` のファイルも、先頭の doc コメントに役割と使う側の spec を書いてある。

## ディレクトリ

```
tests/
├── *.spec.ts            # spec。名前は確かめる対象から付け、同じ対象の spec は接頭辞を揃える (下の「命名の規則」)
├── scenarios/*.spec.ts  # editor の利用シーン網羅 (#434)。各シナリオは expectConsistent() と verify-cli (fast) で締め、既知の製品バグは test.fixme('#N ...') で再現を置く
├── model/               # model-based E2E (#436)。spec は model-based.spec.ts。モデル・実アプリの操作・実行と報告を別のファイルに分ける
└── helpers/             # spec が共有するページオブジェクトと操作 (editor・検証 Web・verify-cli・/author・障害注入など)
scripts/                 # Node のスクリプト: 準備 (`npm run setup`)・実行の見張り・spec と config が使う判定。純関数の `<名前>.mjs` は隣の `<名前>.test.mjs` (node --test) で確かめる
exam-keys/               # exam の出題者鍵の差し替え (下記の罠): editor / verify の dev サーバ用 Vite プラグイン (vite.*.config.mjs が読む) と、verify-cli (tsx) 用の resolve フック
checkpoint-keys/         # 署名 cp・token の公開鍵に shared の凍結 proof (typing-proof@2) のテスト鍵を足す: verify の dev サーバ用 Vite プラグインと、verify-cli (tsx) 用の resolve フック。`localKeys.ts` は書き換えない
load/                    # 署名の負荷の測定 (`npm run bench:signing`)。Playwright を使わず tsx で動く。入口は signing.bench.ts、結果は packages/workers/docs/load.md。cRuntime.bench.ts だけは別で、ブラウザを起こして C の実行の待ち時間を測る (`npm run bench:c`)。cadence で始まるファイルは、授業の答案 ZIP から署名の間隔を集計する道具 (`npm run report:cadence`。cadence-report.md)
fixtures/                # exam の fixture (`npm run setup` が生成)。gitignore 済み
shots/                   # npm run shots の出力 (PNG・アニメーション WebP・manifest.json)。gitignore 済み
bench/                   # @bench の spec の出力 (JSON)。gitignore 済み
```

`scripts/*.test.mjs` は、`npm run check:fast` と deploy.yml の check job が `node --test 'packages/e2e/scripts/*.test.mjs'` で回す。

## 命名の規則

- **`*.spec.ts`**: 既定の `playwright.config.ts` (dev サーバ) で走り、CI の PR ゲート (deploy.yml の e2e-shard) に入る。同じ対象の spec は接頭辞を揃える (`verify-web-*`・`author-*`・`fault-*`・`code-execution-c-*`・`seb-*` など)。1 ファイルが CI で Playwright の Slow Test の閾値 (5 分) を超えたときは、同じ接頭辞のファイルに分けてきた (`fault-*`・`verify-web-*`・`verify-cli-strict*`)
- **タグ** (テストのタイトルに書く): `@nightly` は毎晩だけ (`NIGHTLY=1` のときだけ含める)、`@shots` は証跡の撮影だけ (`SHOTS=1`)、`@bench` は測定だけ (`BENCH=1`)。どれも通常の実行と CI のシャードからは `playwright.config.ts` / `playwright.build.config.ts` の grepInvert で外れる
- **`*.shots.spec.ts`**: 撮影 spec (何も assert しない) を増やすときの名前。require-tests がテストに数えない命名で、タイトルに `@shots` を付ける (今あるのは `shots.spec.ts`)
- **`*.bench.spec.ts`**: 測定の spec (assert なし)。タイトルに `@bench` を付け、`npm run bench:*` で 1 worker で走らせる
- **別の config だけで走る spec**: `production-build.spec.ts` (本番ビルド。ブラウザを変えるなどで別ファイルにするものは `<名前>.production-build.spec.ts`) と `deployed.spec.ts` (デプロイ済みの staging) は、既定の config が testIgnore で外し、それぞれ `playwright.build.config.ts` と `playwright.deployed.config.ts` が走らせる。`seb-webkit.spec.ts` は project `webkit-seb` (`WEBKIT=1`) だけで走る

## 設定ファイル

```
playwright.config.ts       # dev 用 (project は chromium。WEBKIT=1 のときだけ webkit-seb を足す。#1048): webServer で workers(:8787) + editor vite dev(:5173) + verify vite dev(:5174) + author vite dev(:5175)
ports.ts                   # 上のポート (E2E_*_PORT で上書き)。playwright.config.ts と global-setup.ts が読む (build 設定も workers の値を読む)
browser-env.ts             # ブラウザの locale / timezoneId (en-US・UTC = 従来の CI と同じ。#597)。3 つの config の `use` が読み、手元の TZ・LANG に依存させない。ja を通す spec は test.use で上書きする
global-setup.ts            # テストより前に、起こした / 再利用したサーバがこの作業ツリーのサーバかを照合し、違えば throw (#552。下記の罠)。照合部は checkIdentities として export (判定は scripts/server-identity.mjs)
global-setup.build.ts      # build 設定用: workers 1 台だけを checkIdentities で照合する (再実行例は test:build。#560)
playwright.build.config.ts # dist 用: workers + editor/author/verify を build し、editor を vite preview(:4173)、verify (:4174) と author (:4175) をそれぞれ別ポートの vite preview で配信 (本番と同じく別 origin。互いの URL は VITE_VERIFY_URL / VITE_EDITOR_URL / VITE_AUTHOR_URL でビルドに渡す。ポートは ports.ts の E2E_PREVIEW_PORTS。#857 / #858)
                           # dist の配置は deploy.yml と同じ: editor・verify・author の dist を重ねず、それぞれの vite preview で別の origin に配信する
playwright.deployed.config.ts # デプロイ済みの配信物用 (#655): サーバを起こさず globalSetup も持たない。baseURL は必須の E2E_DEPLOYED_URL (無ければ throw)。verify は E2E_DEPLOYED_VERIFY_URL、author は E2E_DEPLOYED_AUTHOR_URL (どちらも別 origin で必須。#857 / #858)。deployed.spec.ts だけを走らせる
vite.editor.config.mjs     # editor の dev サーバの設定: editor の vite.config.ts に exam-keys/ のプラグインを足し、起動時の空き容量の試験の書き込み量を縮める
vite.verify.config.mjs     # verify の dev サーバの設定: verify の vite.config.ts に exam-keys/ と checkpoint-keys/ のプラグインを足す
```
