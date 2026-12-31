# packages/e2e — AGENTS.md

`@typedcode/e2e` は **実物のエディタをブラウザで動かし、証明を export して verify-cli (と検証 Web) で検証する round-trip E2E**。editor の記録系・shared の検証系・CLI・verify の表示を 1 本で同時に検証する。

このファイルには、毎回読む責務・不変条件・罠だけを置く。理由・例外・表・一覧は [docs/](docs/) にあるので、下の「触る前に読む」で当たる文書を、コードを触る前に読む (置き場の規則は root の [AGENTS.md](../../AGENTS.md)「ドキュメント階層」)。

## 責務と境界

- **持つ**: Playwright でのシナリオ駆動 (Chromium。SEB の WebKit は `WEBKIT=1` の project `webkit-seb` だけで、nightly が回す。#1048)、export ZIP の取得、verify-cli の spawn と exit code / `--result-json` (どの検査で落ちたか = `failedCheck`。stdout の文言ではなくこれを assert する) / `--analysis-json` / `--analysis-bundle` 判定、敵対的パック (偽造・改竄・合成打鍵・AI 一括投入) の負のオラクル、検証 Web (verify) に ZIP を入れて状態契約を読む Web↔CLI パリティ
- **持つ (UI)**: UI の振る舞いの検査。ただし **`data-*` 属性の状態契約** (実装が生の enum 値・状態を属性で出す) を読んで assert し、翻訳テキスト・CSS クラス・見た目には依存しない ([ADR-0034](../../docs/adr/0034-replace-manual-verification-with-automated-tests.md))。見た目は DOM / 状態 / a11y (axe) / レイアウト不変条件で機械検査する
- **持つ (証跡)**: 人が見る見た目・動きの証跡を撮る撮影 spec (`tests/shots.spec.ts`、タイトルに `@shots`)。**何も assert しない** (待ち合わせは data-* の状態契約と既存ヘルパの wait 系だけ)。通常の実行と CI のシャードからは `playwright.config.ts` の `grepInvert` で外し、`npm run shots` (`SHOTS=1`) のときだけ走る。base と head で同じ画面になるよう `ja-JP`・`Asia/Tokyo`・light・1280×800 で撮り、撮るたびに変わる値 (時計・ハッシュ・日時) は `VOLATILE_VALUES` で見えなくするか `pinText()` で決まった字にし、静止画は `shoot()` で撮る (#1520)。何を撮ったかは `shots/manifest.json` (`[{file, caption}]`) が正本で、ファイル名は連番で固定する (CI の `.github/workflows/visual-evidence.yml` が base と head で撮り、before/after を `file` で対にして PR にコメントする / #393)。画像を比べて合否を出すのではないので、下の「画素比較を持たない」とは矛盾しない ([ADR-0036](../../docs/adr/0036-visual-evidence-on-prs.md))
- **持たない**: 画素比較 (スクリーンショット差分。OS 差と基準画像の運用コストで不採用 / ADR-0034)、翻訳テキストや見た目に依存した assert、ユニットテスト (各パッケージの `__tests__` が担う)、proof 生成/検証ロジック本体 (editor / shared)

## 重要な不変条件

1. **オラクルの第一は verify-cli の結論**: 「編集 → export → verify-cli が pass/fail」を軸にする。証明に関わる判定は DOM ではなくチェーン検証の exit code / analysis JSON で行う。UI の状態を見るのはその補助で、`data-*` の状態契約に限る (翻訳テキスト・見た目を読まない)
2. **負のオラクルを必ず持つ**: 改竄シナリオは verify-cli が **exit 1 で拒否する**ことを assert する (1 種でも素通りすると「壊れた検証器」を緑と誤認する)。positive control (無改竄が pass) と対で置く
3. **信頼打鍵と合成打鍵を区別**: Playwright の `keyboard.type` は CDP 経由で `isTrusted=true`。合成打鍵 (ADR-0018) は `page.evaluate(dispatchEvent)` で `isTrusted=false` を注入する
4. **CI 時間を意識**: PoSW full 検証は重い。**PoSW を full (既定) で再計算するのは legacy-tab-recording の 1 本だけ** (PoSW を含む完全検証の positive control)。happy-path もモードを指定せず full で流すが、既定の typing-proof@2 は PoSW を持たないので重くない (#1386)。他のシナリオはすべて `--mode fast` を渡す (検証対象がイベント意味論・チェーン整合性であり PoSW 再計算は不要)。新しい spec を足すときも既定で fast にすること。例外は検証 Web のキャンセル (`verify-web-ui.spec.ts`、#331) の 1 本で、「処理中」の項目を掴むために legacy の proof を full で流す (fast は PoSW を飛ばして一瞬で終わる)。もう 1 本は検証 Web で選び直した検証モード (`verify-web-mode.spec.ts`、#1074) で、full を選んで整合性が `proven` になることでしか選んだモードが検証まで届いたと言えないので、凍結 proof (legacy の試験。12 イベント) 1 件だけを full で検証する (同じ spec の、反復回数の申告を書き換えた proof も full だが、最初のイベントで止まるので再計算しない。#1185)。実行は `workers: 2` の 2 並列 (flake が再発したら 1 に戻す)。CI の PR ゲート (deploy.yml の e2e-shard。shard ごとに `timeout-minutes: 30`) は 16 分割 + `--fully-parallel` でテスト単位に分配するので、PR ゲートに入る spec は同じファイルの他のテストと別の worker・別の順で走っても通るように書く (#1037。docs/running.md)
5. **既知バグは失敗する再現を先に置く**: すぐ直さないバグは `test.fixme('#N ...')` (Issue 番号をタイトルに含める) で再現を置き、修正 PR で `fixme` を外す
6. **検証 Web の判定は verify-cli と突き合わせる**: verify Web の判定 (`data-status` / `#assurance-strip` / `#result-status-icon` の data-*) は、同じ ZIP に対する verify-cli の判定 (`runVerifyCliWithVerdicts`: proof ごとの `valid` + `--analysis-bundle` の三層保証) と一致することを assert し、値そのもの (fast なら integrity `partial` など) も併せて見る (両方が同じ向きに壊れても緑にしないため)。CLI から機械的に読めない **success / noted / warning、verified / noted / partial の区別は Web だけの TrustCalculator の導出**なので、パリティの対象外 (`tests/helpers/verifyWeb.ts` の `expectWebCliParity` の doc)

## 触る前に読む

| すること | 先に読む |
|---|---|
| spec を足す・探す、helper や設定ファイルの役割を知る | [docs/layout.md](docs/layout.md) (ディレクトリ・命名の規則・設定ファイル。個々の spec の説明は各ファイルの先頭) |
| nightly・本番ビルド・開発版・ベンチ・証跡の回し方、CI のシャード、`helpers/app.ts` の入口 | [docs/running.md](docs/running.md) |
| spec が不安定・環境で落ちる、新しい操作を書く | [docs/pitfalls.md](docs/pitfalls.md) |

## 構成

ディレクトリ・命名の規則・設定ファイルの役割は [docs/layout.md](docs/layout.md)。**spec を足したら、その先頭 (import の次) に、何を確かめるかの doc コメント (`/** ... */`) を書く** (`scripts/spec-headers.test.mjs` が確かめる)。helper・スクリプトも同じく先頭に役割を書く。個々のファイルの説明や Issue 番号は layout.md に足さない (#1118)。

## 実行

```bash
npm run test -w @typedcode/e2e               # 全シナリオ (サーバは Playwright が自動起動)。pretest が setup と install-browsers を先に走らせる (#335)
npm run test:build -w @typedcode/e2e         # 本番ビルドのスモークのみ (build → editor・verify・author を別ポートの vite preview = 別 origin で配信。#857 / #858)
npm run test:webkit -w @typedcode/e2e        # SEB の UA の WebKit だけ (打鍵 → export → 検証・貼り付け・undo。pretest:webkit が WebKit を入れる。#1048。C の実行も見るなら NIGHTLY=1 を付ける。#1049)
npm run test:headed -w @typedcode/e2e        # 失敗調査 (ブラウザ表示)
```

- nightly・開発版 (`test:deployed`。editor は `E2E_DEPLOYED_URL`、verify と author は別 origin なので `E2E_DEPLOYED_VERIFY_URL` と `E2E_DEPLOYED_AUTHOR_URL`)・証跡 (`shots`)・ベンチ・セットアップのコマンドと、CI のシャードは [docs/running.md](docs/running.md)
- **`@nightly` は通常の実行と CI のシャードから外れる** (`playwright.config.ts` と `playwright.build.config.ts` の grepInvert。`@shots` と同じ扱いで、`NIGHTLY=1` のときだけ含める)
- **editor の UI 状態は状態契約と `expectConsistent()` で判定する** (#433)。`helpers/app.ts` の入口 (`openModeFresh` など) は docs/running.md
- **`npm run test` / `test:build` は終了の見張り (`scripts/exit-watch.mjs`) の下で走る**: テストの後 `DEFAULT_GRACE_MS` たってもランナーが終わらなければ、待機箇所の診断をログに出して exit 1 で止める (#1068。読み方は docs/running.md)

## よくある罠

見出しだけを並べる。本文 (理由・経緯・回避の書き方) は [docs/pitfalls.md](docs/pitfalls.md) にあり、同じ見出しで始まる。罠を足すときは、本文を docs/pitfalls.md に書き、ここには見出しを 1 行足す。

- 別の作業ツリーのサーバは再利用しない (#552)
- exam の出題者鍵は開発者の鍵置き場に書かない (#229, #338)
- exam の解錠は Argon2id がメインスレッドで同期に走る
- `verify-cli` は tsx で src を直接実行
- 署名を求める試験の spec は、人間確認が済んでから解錠する (#1325)
- 待ちの既定は 30 秒で、`waitFor` 系にも効く (#584)
- class のリロードに `reloadAndResume()` は使えない
- 打鍵直後の即リロードはイベント取り残し
- URL を開くだけで保存データは消えない (#323)
- verify Web の判定は「選んだファイル」のもの
- verify Web の完了待ちはサイドバーの全行で見る
- `vite preview` は `server.proxy` を引き継ぐ
- headless では本物の window blur が出ない
- headless shell は、wasm の範囲外のアクセスでページごと落ちる (#1501)
- 画面共有は fake-media フラグで動く
- 画面共有の停止は `track.stop()` では再現できない
- API の障害は 1 つずつ塞ぐ
- 応答を書き換えるときは `refetch(route)` で取り直す (#1404)
- `setOffline` は読込後にだけ使う
- 長い composition は文字数ぶんのイベントになる (#783)
- 打鍵 1 文字は約 5 件のイベントになり、処理の速さは負荷で大きく変わる (#892)
- 打鍵した改行は `\r\n` になる
- Monaco が処理するキー (undo / redo・全選択・文書末尾への移動) は Ctrl 系で押す
- 補完の一覧は、打鍵の途中で自動でも開く (#1543)
- ターミナルの文は、実行の終わりより後に画面へ出る (#1638)
- 閉じたダイアログは、消える動きの間 DOM に残る (#1638)
- WebKit の project では CDP が使えず、キーは Mac の UA に従う (#1048)
- `page.clock` の時刻表記は `hh:mm:ss`
- AI 一括投入の再現は dev フック経由
- 保存済みの `currentHash` を書き換える改ざんは、tabs 行と `tabProgress` の両方を書き換える (#627)
- dev サーバ向けの spec は本番ビルドの退行を検出できない (#255)
