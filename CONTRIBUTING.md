# Contributing — 開発の進め方

TypedCode のブランチ運用は **タグ式 GitHub Flow** です。判断の根拠は [ADR-0028](docs/adr/0028-tag-based-github-flow.md) を参照。本ファイルは日々の**手順** (ブランチ運用・worktree 並行作業・マージ後の掃除・リリース) を扱います。

## 全体像

```
release/A.B                                       ●──●      ← 期間外の緊急修正のときだけ、そのサイクルの最後の版から切る (cherry-pick → patch)
                                                 ╱
tags          …-beta.N  vA.B.0  vA.B.1-beta.1  vA.B.1       ← beta は確認したコミットを昇格。2 月・8 月 (メンテナンス期間) は beta を何回でも昇格
                  ●        ●           ●        ●           ← 正式版と patch だけが production へ (承認ゲート)
main     ●──●──●──●──●──●──●──●──●──●──●──●──●──●──●────    ← 唯一の長命ブランチ (push で dev 自動デプロイ)
          ╲  ╱   ╲  ╱      ╲  ╱
feature   ●─●    ●─●        ●─●                             ← 機能ごとに切る (PR → main, squash)
```

| 対象 | 役割 | デプロイ |
|---|---|---|
| `main` | 唯一の長命ブランチ・常時統合 | push → **dev** 自動 (https://dev.typedcode.pages.dev。verify は `https://dev.<verify のプロジェクト>.pages.dev`、author は `https://dev.<author のプロジェクト>.pages.dev`) |
| `vYYYY.M.P-beta.N` タグ | beta 版 (確認したコミットを手で昇格。目安は週 1 回。[ADR-1528](docs/adr/1528-promote-beta-from-a-confirmed-commit.md)・[ADR-0055](docs/adr/0055-release-channels-and-calendar-versioning.md)・[ADR-0065](docs/adr/0065-maintenance-month-releases.md)。`P` はふだん 0) | Release を作った後に、タグの ref で配信を起こす → **beta** 自動 (承認なし。https://beta.typedcode.dev、verify は https://verify-beta.typedcode.dev、author は https://author-beta.typedcode.dev。下の「beta 環境」) |
| `vYYYY.M.P` タグ (main) | 正式版 (2 月・8 月のメンテナンス期間に beta を昇格。期間中は `vYYYY.M.0` → `vYYYY.M.1` → … と何回でも) | 昇格がタグの ref で配信を起こす → **production** (承認ゲート付き。https://typedcode.dev と https://verify.typedcode.dev) |
| `release/A.B` と `vA.B.P` タグ | 期間外 (学期中) の patch (緊急修正のときだけ) | patch の起動がタグの ref で配信を起こす → **production** (承認ゲート付き) |
| `<type>/*` | 機能開発 (`feat/*`, `fix/*`, ...) | PR → preview URL 自動発行 (editor・verify・author。`https://pr-<PR 番号>.<project>.pages.dev`) |

環境の呼び方 (#1526)。URL・ワークフロー・設定では内部の名前を使う:

| 呼び方 | 内部の名前 | いつ更新されるか |
|---|---|---|
| **開発版** | `dev` | main に入ると自動で |
| **ベータ版** | `beta` | 確認の済んだ開発版を昇格したとき (目安は週 1 回。急ぐときはいつでも) |
| **本番** | `production` | 2 月・8 月のメンテナンス期間に、ベータ版から昇格したとき。期間外は緊急修正の patch だけ |

公開先は GitHub からも開ける: PR 画面の「View deployment」(その PR の editor の preview。verify と author の URL は PR のコメント)、リポジトリのトップ右の Deployments 欄 (環境ごとの最新)、https://github.com/shinyaoguri/typedcode/deployments (環境ごとの履歴)。

いま各環境で配信中の版とコミットは、開発版 (dev) の verify の `/status/` (`https://dev.<verify のプロジェクト>.pages.dev/status/`) で見比べられる (#1506。[packages/verify/docs/status-page.md](packages/verify/docs/status-page.md))。

- `develop` / `hotfix/*` ブランチは**ありません**。`release/A.B` はメンテナンス期間の外 (学期中) の緊急修正のときだけ、そのサイクルの最後の正式版のタグから切ります (下の「本番緊急修正」)。それ以外は main が常にリリース候補です。
- **Pages は editor・verify・author の 3 つのプロジェクトに分かれ、origin も別** (#857 / #858 / [ADR-0052](docs/adr/0052-independent-app-packages-and-deployments.md))。各アプリの dist をそのまま自分のプロジェクトへ送る (重ね合わせない)。editor の origin の `/verify` は verify の、`/author`・`/author.html` は author の正規の origin へ 302 で転送する (`_redirects`)。互いの origin はビルド時の `VITE_VERIFY_URL` / `VITE_EDITOR_URL` / `VITE_AUTHOR_URL` で埋め込むので、URL は環境 (preview・dev・beta・production) ごとに決まる。配信の前提 (人が用意するもの):
  - Cloudflare の verify 用と author 用の Pages プロジェクト (Direct Upload、production branch は `main`) と、それぞれの名前を入れたリポジトリの **variable** `CLOUDFLARE_VERIFY_PROJECT_NAME` / `CLOUDFLARE_AUTHOR_PROJECT_NAME` (公開 URL に出るので secret にしない。例: `typedcode-verify` / `typedcode-author`)。無いと build-preview・editor / verify / author の公開 (`publish-app.yml`)・deploy-preview の最初の step が落ちる
  - production の `verify.typedcode.dev` と `author.typedcode.dev` を、それぞれのプロジェクトのカスタムドメインにすること (#857 / #858 を含む最初の正式版より前に)。手順は [docs/setup.md](docs/setup.md) の M2・M3
- **開発版の内部の名前は `staging` から `dev` に変えた** (#1532)。Worker (`typedcode-api-staging`・`wrangler.staging.toml`)・署名鍵の環境・verify-cli の `--allow-staging-keys` は `staging` のままで、`dev` の editor と PR プレビューがこの Worker を使う。以前の `staging.<project>.pages.dev` へは配信せず、`dev` へ転送する (`redirect-staging.yml` で 1 度だけ出した配信)。同じ配信物は `rev-<コミットの先頭 12 桁>.<project>.pages.dev` でも開ける (#1585。状況ページで、環境の間のコミットを開くと並ぶ)
- `release/A.B` は自分のコミットの `deploy.yml` で配信されるので、分割より前の正式版の patch は旧構成 (verify や author を editor の dist に重ねた 1 つのプロジェクト) のまま出る
- **公開の単位はアプリ + 環境** (#1104 / [ADR-0052](docs/adr/0052-independent-app-packages-and-deployments.md) §2)。`deploy.yml` は、アプリごとに別の job (`publish-dev-<app>` / `publish-beta-<app>` / `publish-production-<app>`) で再利用ワークフロー [`publish-app.yml`](.github/workflows/publish-app.yml) を呼ぶ。そのアプリだけを build し、dist のファイルごとの sha256 の一覧 (`manifest.sha256`) とその sha256 (digest) を作って、成果物 `<app>-<environment>` (dev と beta は 30 日、production は 90 日保存) に上げてから送る。送った後はそのアプリの配信後検査をし、app・environment・commit SHA・digest・配信 ID (Pages は deployment ID、Workers は Version ID) を run の summary と成果物 `publish-record-<app>-<environment>` に残す
  - main の push では全アプリ (editor・verify・author・workers) を dev へ出す。1 つのアプリだけを出し直すときは、`workflow_dispatch` の入力 `apps` (カンマ区切り) で選ぶ。test / check / e2e は毎回走る
    ```bash
    gh workflow run deploy.yml --ref main -f apps=author          # dev の author だけ (他のアプリの配信は変わらない)
    gh workflow run deploy.yml --ref main -f apps=verify,author   # 複数
    gh workflow run deploy.yml --ref <beta タグ> -f apps=verify   # beta の verify だけ (承認なし)
    gh workflow run deploy.yml --ref <tag> -f apps=verify         # production の verify だけ (正式版と patch のタグ。承認が要る)
    ```
    空や知らない名前を渡すと `select-apps` job が落ち、何も出さない
  - 順序: editor は workers の後に出す (editor は Worker を呼ぶ。workers を選ばなかった run では待たない)。verify と author は Worker を呼ばないので待たない。production では公開の job ごとに承認が要る。workers の後に始まる editor の承認がもう一度要るか (同時に待っている job はまとめて承認できる) は未確認なので、最初の staging と production の run で観測してここに書く
  - 同じアプリと環境への公開は直列になる (`publish-app.yml` の job の concurrency `publish-<app>-<environment>`。他のアプリは止めない)。ただし GitHub の concurrency は待機を 1 つしか持たないので、同じアプリと環境の公開を 3 つ続けて積むと、待機中だったものは取り消されて最新だけが走る。run 全体も ref ごとに 1 つずつ走る (ファイル先頭の concurrency) ので、main の push の run と main の ref の `workflow_dispatch` の run も同じ規則で待ち合い、待機中の古い run は取り消される

## 普段の開発フロー

ブランチは `<type>/<短い説明>` で命名します。type は下記コミット型と同じものを使います (例: `feat/exam-timer`, `fix/posw-worker-race`, `docs/adr-0029`, `chore/ci-cache`)。

```bash
# 1. main 最新から worktree を作る (メインのチェックアウトは main のまま。詳細は「並行作業」)
git fetch origin
git worktree add .claude/worktrees/my-change -b feat/my-change origin/main
cd .claude/worktrees/my-change && npm ci

# 2. 作業してコミット (Conventional Commits: feat:/fix:/docs:/test:/refactor:/chore:/ci:/perf:/build:)
git add -A
git commit -m "feat(editor): add foo"

# 3. push して PR を作る (base = main)
git push -u origin feat/my-change
gh pr create --fill

# 4. CI 通過 + セルフレビュー後、Squash and Merge → 掃除
#    (main が先へ進んでいても、衝突していなければ更新は要らない。下の箇条書き)
gh pr merge --squash --delete-branch
```

- **PR は小さく** (目安 ±400 行)。1 PR = 1 つの関心事。
- **PR タイトルも Conventional Commits 形式にする**。Squash and Merge では PR タイトルがマージコミットのメッセージになります。
- マージ前に lint / type check / test / build が緑であること (main は required status checks で強制)。push の前に手元で回す範囲は、下記「完了の定義」の「手元で必ず回す範囲」。
- **main が先へ進んでも、衝突していなければブランチを更新しなくてよい** ([ADR-1155](docs/adr/1155-recheck-open-prs-when-main-advances.md))。代わりに、main が進むたびに `merge-recheck.yml` が開いている PR を新しい main に重ねて `npm run check:fast` と同じ検査を回し直し、組み合わせで落ちる PR の auto-merge を外してコメントする。コメントが付いたら main を取り込んで直し、auto-merge を掛け直す。このワークフローが赤いのは「止めた PR がある」印で、main が壊れた印ではない。e2e は回し直さないので、e2e でしか分からない組み合わせの事故は main の CI で見つかる (staging への公開はそこで止まる)
- **衝突したら main を merge で取り込む**。手元で `git fetch origin && git merge origin/main` して解き、push する。衝突が無いのに最新の main の上で確かめたいときは `gh pr update-branch` (PR 番号を省くと今いるブランチの PR。GitHub 上で main を merge する) でもよい。squash merge なので、PR のブランチに merge コミットが入っても main の履歴は直線のまま
  - **`--rebase` は付けない** (UI の「Update with rebase」も同じ)。GitHub がサーバー上で rebase したコミットは署名されず、押した人の名義で force push されるので、ruleset の `required_signatures` でマージできなくなる。merge 方式なら GitHub が merge コミットに署名するので通る (#923)
  - **Dependabot の PR は自分で更新しない**。`@dependabot rebase` をコメントすると、Dependabot が署名付きで作り直す。Dependabot 以外が push すると、Dependabot はその PR の rebase を引き受けなくなる (#919 で踏んだ。戻すには `@dependabot recreate`)
- 「完了」の基準は下記「完了の定義」。**CI が緑なら手動の動作確認は不要**にすることが目標で、そのためにテストを足す。
- マージされると main push の CI が開発版 (dev) へ自動デプロイする。どの環境もデプロイ直後に `scripts/post-deploy-check.mjs` がその deploy の不変 URL (alias・custom domain ではなく) で editor / verify / author の COOP・COEP・CSP (editor は SEB 用の入口と runner のページの COEP も) と editor の旧入口 (`/verify`・`/author`) の転送、Worker の署名 readiness、Pages の Origin に対する CORS preflight を検査し、不備があれば deploy job を失敗させる (#579)。beta の Worker では、dev と production の editor の Origin が通らないことも見る (#845)。検査はアプリごとに分かれていて (`CHECK_APP`。#1104)、公開した job はそのアプリの検査だけをする。開発版では続く `e2e-dev` job がその deploy (dev へ出したもの) の URL をブラウザで通す (打鍵 → 署名付き checkpoint → export → verify-cli と `/verify/`。#655)。開発版は Turnstile の公開テストキーで動くので、本物の Turnstile は production でしか通らない ([ADR-0049](docs/adr/0049-staging-turnstile-testing-keys.md))。人が触って確かめるなら https://dev.typedcode.pages.dev で。
- **マージしたら、メインのチェックアウトから `git sweep` を実行して**ローカルブランチと worktree を掃除する (下記「マージ後の掃除」)。

## 完了の定義 (Definition of Done)

機能追加のたびに手で動作確認するのをやめ、「CI が緑なら手動確認は不要」を成り立たせるための基準です。判断の根拠は [ADR-0034](docs/adr/0034-replace-manual-verification-with-automated-tests.md)。

- **UI の振る舞いを変える / 足すなら E2E を 1 本以上** (`packages/e2e/tests/`)。検査には翻訳テキストや見た目ではなく、**生の enum 値・状態を出す `data-*` 属性** (状態契約) を使い、そのフックも同じ PR で実装に足す。証明に関わる振る舞いは、従来どおり verify-cli の結論をオラクルにする ([packages/e2e/AGENTS.md](packages/e2e/AGENTS.md))
- **画面の a11y・i18n・レイアウトは既存の E2E が見張る** (#728): 対象画面の axe の違反が既知の基準から増えない・ja / en で翻訳キーの名前が画面に出ない・狭い画面ではみ出さない、を `packages/e2e/tests/{a11y-axe,i18n-leak,layout-overflow}.spec.ts` が検査し、ja / en のキー集合の一致は editor / verify のユニットテストが見る。新しい画面・ダイアログを足したら巡回 (`tests/helpers/uiTour.ts`) にも足す。axe が通ることはスクリーンリーダーでの実操作の確認ではない (対象・限界・基準の更新手順は [packages/e2e/README.md](packages/e2e/README.md) の「a11y・i18n・レイアウトの検査」)
- **ロジックはユニットテスト** (各パッケージの `__tests__/` か `*.test.ts`。書き方は [packages/shared/AGENTS.md](packages/shared/AGENTS.md) の「テスト規約」)
- **バグ修正は先に赤いテスト**: 再現するテストが落ちるのを確かめてから直す。すぐ直さない既知バグは E2E なら `test.fixme('#N ...')` で再現を置き、修正 PR で外す
- **新しいテスト・検査は壊して赤を見てから仕上げる** (バグ修正に限らない): 検証対象の振る舞いを一時的に壊すか直した行を戻して、そのテストが赤くなるのを確かめる。壊しても緑のままのテストは書き直す。何を壊して赤くなったかは、PR の受け入れ条件の対応表の「壊すと赤になるか」列に書く。カバレッジと `require-tests` はテストの検証力を見ないため ([ADR-0037](docs/adr/0037-see-red-before-trusting-new-tests.md))
- **proof の保証に関わる検査を足す・既知の除外を解消したら対応表を直す**: どの検査が何を保証し、何を観測しないか (fast / full、モック / 本物の PoSW、合成 / 実ブラウザ、凍結 / 同時生成、既知の除外) は [docs/assurance-map.md](docs/assurance-map.md) が正本
- **変異検査の対象ファイルを変えたら、変更行に `npm run mutate` を回す**: `packages/shared/stryker.config.json` の `mutate` にあるファイル (対象の正本はそこ。検証系の数ファイル) を変えた PR は、変更行に絞って変異検査 ([StrykerJS](https://stryker-mutator.io/)) を回し、生き残った変異をテストで殺すか、同値変異 (振る舞いが変わらない変異) と判断した理由を PR の対応表に書く。道具は手元のコマンドだけで、CI にも `npm run check` / `check:fast` にも載せない (全体で数分かかり、同値変異が常に残る)。ADR-0037 の「壊して赤を見る」を機械でやるもので、カバレッジと `require-tests` が見ない検証力を測る ([ADR-0040](docs/adr/0040-mutation-testing-with-stryker-locally.md))。使い方は下の「変異検査」
- **カバレッジは下げない**: 各パッケージの `vitest.config.ts` の `coverage.thresholds` が実測値の床で、下回ると CI の test job が落ちる。**機能 PR では床を動かさない**。床は、main で週 1 回測る定期ジョブ ([coverage-ratchet.yml](.github/workflows/coverage-ratchet.yml)) が「上げられる値」を Issue で知らせるので、それを受けた専用の PR で、Issue の表の値 (CI と同じ環境の実測) を書いて上げる。手元の実測は CI を上回りうるので、手元の `npm run coverage:ratchet` の値をそのまま使わない ([ADR-0039](docs/adr/0039-raise-coverage-floors-in-dedicated-prs.md))
- **テストが本当に不要なら理由を書く**: 実装 (`packages/*/src`、ページエントリの `packages/*/*.html`、配信の振る舞いを変える設定 `packages/*/vite.config.ts`・`packages/*/public/_headers`・`packages/workers/wrangler*.toml`) を変えてテストを変えていない PR は、CI の `require-tests` ([pr-checks.yml](.github/workflows/pr-checks.yml)) が落とす。挙動を変えないリファクタなどでテストが不要な場合は、PR にラベル `no-test-needed` を付け、PR 本文の `## テスト不要の理由` 見出しの下に理由を書く (ラベル・本文の編集で再判定される)。依存更新の PR は対象外。`docs` / `ci` / `chore` 型が対象外になるのは実装を変えていない PR だけで、型の名乗りだけでは免除しない (#591)
- **見た目・動きを変えたら before/after を本文へ**: editor / verify の見た目・動きを変える PR は、PR 本文の「見た目の証跡」に before/after の証跡を示す。UI に触れた PR には CI ([visual-evidence.yml](.github/workflows/visual-evidence.yml)) が base と head で撮った before/after をコメントするので、変化が写っている画面を `自動撮影: 02-editor.png` のようにファイル名で名指しする ([ADR-1390](docs/adr/1390-count-ci-captures-named-in-the-body.md))。変えた画面が撮影の対象に無ければ、撮影 spec (`packages/e2e/tests/shots.spec.ts`) に足すか、画像 (動きはアニメーション WebP) を本文に載せる。画像はコミットせず Gyazo へ上げて URL を貼る (手順と Gyazo が落ちたときの退避は [docs/agent-environment.md](docs/agent-environment.md))。見た目に効くパス (editor / verify の HTML・CSS・UI 部品) を変えてどちらも無い PR は、CI の `require-visual-evidence` ([pr-checks.yml](.github/workflows/pr-checks.yml)) が落とす。撮影が終わるまでの十数分は赤く、コメントが付くと自動でやり直される。見た目が変わらない変更 (ロジック・data-* の追加など) なら、ラベル `no-visual-change` を付ける。`docs` / `ci` / `chore` 型でも、見た目に効くパスを変えていれば免除しない ([ADR-0036](docs/adr/0036-visual-evidence-on-prs.md))
- **PR は必ず Issue を閉じる**: PR 本文の Test plan の `### Closes #N` で GitHub が Issue を紐づけていない PR は、CI の `require-issue` ([pr-checks.yml](.github/workflows/pr-checks.yml)) が落とす。型 (`docs` / `ci` / `chore`) では免除しない。受け入れ条件を持たない PR だけラベル `no-issue` で通す (本文の編集・ラベルの付け外しで再判定される。dependabot の PR は対象外)。段階に分けた作業の扱いは [docs/issue-workflow.md](docs/issue-workflow.md) ([ADR-0038](docs/adr/0038-every-pr-closes-an-issue.md))
- **自動化できない確認は理由とともに残す**: 見た目の最終確認など、手で確かめたことは PR 本文の「自動化できず手動で確認したこと」に理由つきで書く
- **手元で必ず回す範囲**: 変更の種類ごとに次のとおり。目的は CI で赤になる往復を減らすことで、マージの安全は CI の必須チェックが守る ([ADR-1040](docs/adr/1040-limit-required-local-checks.md))

  | 変えたもの | push の前に手元で回すもの |
  |---|---|
  | すべての変更 | `npm run check:fast` |
  | UI・振る舞い | 上に加えて、関係する E2E の spec (`npm run test -w @typedcode/e2e -- <spec か --grep>`)。足した・直した E2E は、ここで赤と緑の両方を見る (ADR-0037) |
  | 配信・ビルドの設定 (`packages/*/vite.config.ts`・配信ヘッダと転送の生成・code-runtime の配信の設定など) | 上に加えて `npm run test:build -w @typedcode/e2e` (dev の E2E では拾えない退行があるため。#255) |

  - **E2E の全件は CI に任せる** (e2e job が必須チェックとして全件を回す)。手元で `npm run check` を丸ごと回すのは任意
  - **一度通した検査を二度回さない**。サブエージェントに任せたときは、通した検査のコマンドと結果を報告させ、同じコミットならメインループはそれを使う。その後にコードを変えたら、変えた範囲の検査を回し直す
  - 例: 作問画面の文言だけを直したなら `check:fast` と author の E2E の spec。`vite.config.ts` も変えたなら `test:build` を足す
- **`npm run check` の中身** (typecheck → lint (Biome + docs の `[[...]]` 参照の検査) → workflow の検査 (`lint:workflows` = actionlint + shellcheck) → README の依存表と package.json の名前の突合 (`node scripts/check-deps.mjs`。依存の版は package.json が唯一の正で、README は名前と用途だけ) → カバレッジ付きユニットテスト → `scripts/*.test.mjs` などの node:test → 全パッケージの build → verify-cli の配布物の smoke (`test:dist`) → Workers の staging / beta / production の `--dry-run` → E2E → 本番ビルドの E2E (`test:build`))。順序と引数は CI の check job / e2e job の step に合わせてある (CI の step を変えたら `package.json` の `check:fast` / `check` も合わせる)。E2E と `test:build` を除いた `npm run check:fast` もある (build を含むので数分かかる)

`scripts/` のテストのうち `*.test.mjs` (PR ゲートの `require-tests` / `require-visual-evidence` / `require-issue` など) と、e2e の環境準備とサーバ照合のテスト `packages/e2e/scripts/*.test.mjs` (`setup-env` / `server-identity`) は CI (check job) で `node --test 'scripts/*.test.mjs' 'packages/e2e/scripts/*.test.mjs'` として走る。`sweep.test.ts` は使い捨てのリポジトリを組み立てる統合テストなので CI 常設にはしておらず、スクリプトを変えたときに手元で回す (下記「マージ後の掃除」)。

## 変異検査 (StrykerJS)

実装を 1 か所ずつ機械的に壊し (`>=` → `>`、条件を `false` に、など)、テストが赤くなるかを測る。壊しても緑のまま生き残った変異 (survived) が、テストの足りない箇所を指す。判断の根拠は [ADR-0040](docs/adr/0040-mutation-testing-with-stryker-locally.md)。

```sh
# 設定にある全ファイル (数分)。ファイルごとの killed / survived / timeout / no coverage が端末に出る
npm run mutate -w @typedcode/shared

# 範囲を絞る (--mutate は設定の mutate を置き換える)。`ファイル:開始行-終了行`、1 行なら `ファイル:行-行`
npm run mutate -w @typedcode/shared -- --mutate 'src/verification.ts:100-150'
# 1 行 (行範囲なしの `ファイル:行` は Stryker が `did not result in any files` と警告して対象 0 件になり、変異を 1 件も作らないので、必ず `行-行` と書く)
npm run mutate -w @typedcode/shared -- --mutate 'src/verification.ts:259-259'
# 複数ファイル・複数範囲はコンマ区切り
npm run mutate -w @typedcode/shared -- --mutate 'src/verification.ts:100-150,src/utils/hashUtils.ts'
```

- パスは `packages/shared` からの相対 (`src/...`)。変更した範囲は `git diff -U0 <ファイル>` の `@@ -a,b +c,d @@` の `c` から `c+d-1` で分かる
- 判定は shared のテストだけで行う。作業ファイルは `packages/shared/.stryker-tmp/` に出て、終了時にソースは元に戻る (`inPlace`。verify-cli の fixture を相対パスで読むテストが sandbox のコピーでは動かないため)。**走っている間は対象のファイルを編集せず、同じ作業ツリーで別の変異検査も走らせない**
- `npm run mutate` は、`packages/shared/.stryker-tmp/` が既にあると変異を始めずに止まる (`scripts/stryker-guard.mjs`。実行中のものと重ねない・中断の残骸の上で回さないため。#600)。`npx stryker run` を直接打つとこの検査を通らないので、`npm run mutate` から回す
- **途中で止まったとき** (Ctrl-C の二度押し・プロセスの kill・マシンの停止): 元のファイルは `packages/shared/.stryker-tmp/backup-*/` に `packages/shared` からの相対パスのまま退避されている。走っていないこと (`pgrep -fl stryker` が何も出さない) を確かめてから、`cp -R packages/shared/.stryker-tmp/backup-*/. packages/shared/` で戻し、`git status` と `git diff` で変異が残っていないことを見てから `rm -rf packages/shared/.stryker-tmp` する。退避は実行前の作業ツリーそのもの (未コミットの変更も含む) なので、`git checkout` で戻すより確実
- 同値変異は常に残る (対象の件数や内訳は実行のたびに端末で見る)。読み方は「survived のうち、そのファイルの判定が変わるのに緑のもの」だけ拾う。殺すテストを足したら、ADR-0037 のとおり、足したテストが壊して赤くなることも確かめる
- 対象ファイルを増やす・減らすときは `packages/shared/stryker.config.json` の `mutate` を直す (docs には書き写さない)

## 個別のコマンド

毎回使うコマンド (install・dev・build・lint・test・check) は [AGENTS.md](AGENTS.md) の「ビルド・開発コマンド」にあります。ここには、使う場面の決まっているものを置きます。

```bash
# 検査の内訳 (どれも npm run check に含まれる)
npm run lint:docs   # docs/ とルートの *.md に [[...]] 形式のローカル記憶参照が残っていないか (#343)。root から各 AGENTS.md までの合計が 32 KiB 未満か (#1279)
npm run lint:changelog  # changelog.d/ の断片の名前と本文を検査 (= node scripts/release.mjs lint。書き方は changelog.d/README.md)
node scripts/check-deps.mjs  # packages/*/README.md の依存表 (名前と用途だけ。版は書かない) と package.json を名前で突合 (#269)

# 検査ではないもの (check にも CI にも含めない)
npm run mutate -w @typedcode/shared         # 変異検査 (StrykerJS)。shared の検証系を変えたら変更行に回す。`check` / `check:fast` には含めない・CI にも載せない (数分かかる)。範囲の絞り方は CONTRIBUTING.md「変異検査」、根拠は ADR-0040
npm run coverage:ratchet                    # 各 vitest.config.ts の床を実測まで引き上げる。機能 PR では回さない (床は定期ジョブの知らせを受けた専用の PR で上げる。ADR-0039)
npm run shots -w @typedcode/e2e             # 見た目・動きの証跡を packages/e2e/shots/ に撮る (検査ではない。ADR-0036)
npm run bench:posw -w @typedcode/e2e        # 記録側 PoSW のスループットと backlog を 1 倍と CPU 4 倍相当で測る (検査ではない。ADR-0045)
npm run bench:export -w @typedcode/e2e      # export の容量 (件数ごとの proof の JSON の大きさ・各段階の時間・メモリ) を測る (検査ではない。#628)
npm run bench:signing -w @typedcode/e2e     # 署名の負荷 (定常・一斉提出・通信復旧) を模擬の KV で測る (検査ではない。packages/workers/docs/load.md。#1013)
npm run bench:c -w @typedcode/e2e           # C の実行の待ち時間・受信量・メモリを 1 台のブラウザで測る (検査ではない。docs/c-class-guide.md。#1475)
npm run --silent report:cadence -w @typedcode/e2e -- <フォルダ>  # 授業の答案 ZIP から、署名の間隔ごとの疎の割合を件数だけで出す (検査ではない。packages/e2e/docs/cadence-report.md。#1649)

# リリース (scripts/release.mjs。手順は下の「リリース」「本番緊急修正」)
node scripts/release.mjs notes  # 前回の v* タグ以降に追加された changelog.d/ の断片 (と断片の無い fix / feat の件名) から Release ノートを組む (stdout)
node scripts/release.mjs beta   # 次の beta 版と打つコミットを決める (tag= / sha= を stdout。出せないときは exit 3。Deploy の run を gh api で読むので GITHUB_REPOSITORY が要る)
node scripts/release.mjs promote --beta <beta タグ>      # beta を正式版へ昇格するときの版・コミット・前回の正式版 (tag= / sha= / since=。拒否は exit 2)
node scripts/release.mjs patch --branch release/A.B      # release/A.B の先端に打つ patch の版 (tag= / sha=。拒否は exit 2)
node scripts/release.mjs verify-tag <tag>                # production へ出すタグの位置の検証 (deploy.yml の release-gate が呼ぶ。拒否は exit 1)
```

## 並行作業 (git worktree)

作業はメインのチェックアウトでブランチを切り替えるのではなく、git worktree で並行作業します。リポジトリ直下は常に main のままにしておき、ブランチでの作業は worktree 側で行います。これにより、レビュー中に別タスクを並行で進めたり、main で動作確認しながらブランチを編集したりできます。Claude Code のセッションも同じ流儀で `.claude/worktrees/` 配下に worktree を作って動きます。

```sh
# 作成 (main 最新からブランチを切って .claude/worktrees/ 配下に展開)
git fetch origin
git worktree add .claude/worktrees/<name> -b <type>/<説明> origin/main
cd .claude/worktrees/<name>
npm ci

# ...編集 → commit → push → PR...

git worktree list   # 一覧確認
```

### 気をつけること

- **`node_modules` は worktree ごとに独立。** 作成した直後は必ず `npm ci` する。メインのチェックアウトも、`git pull` で lockfile が変わったら `npm ci` し直す (忘れると「コマンドが見つからない」系のエラーになる)
- **dev サーバのポートは自動割当 ([ADR-0030](docs/adr/0030-dev-port-autoswitch.md))。** `npm run dev` は既定ポート (editor 5173 / verify 5174 / author 5175 / workers 8787) が使用中だと**セットごと +10** (5183/5184/5185/8797, …) して空きへ移り、editor の `/verify` と `/author` のリダイレクト先 (verify と author の dev サーバ。#829 / #807。verify は本番でも別 origin = #857) と `VITE_API_URL` も追従する。複数 worktree・別プロジェクトとの同時起動は無調整で共存でき、実際の URL は起動バナーで確認する。個別起動 (`npm run dev:editor` 等) は従来どおり固定ポート (衝突時は vite が +1 フォールバックするだけで配線は追従しない点に注意)
- **skip-worktree はインデックス単位で、worktree 間で共有されない。** メインのチェックアウトで隠している `packages/workers/wrangler.toml` のローカル版は、新しい worktree には存在しない (HEAD のプレースホルダ版がチェックアウトされる)
- **gitignore 済みのローカル設定も worktree ごとに別。** `.dev.vars` や dev 鍵の置き場 `packages/shared/src/checkpointKeys/localKeys.ts` / `packages/shared/src/examAuthorityKeys/localKeys.ts` (#338) は新しい worktree に引き継がれない (`localKeys.ts` は `npm ci` の postinstall が `.example` の空配列版を置く)。ユニットテストはそのまま通るが、worktree 内で workers をローカル起動するには上の `wrangler.toml` と合わせて再セットアップが必要 ([packages/workers/AGENTS.md](packages/workers/AGENTS.md) の手順)。E2E は `npm run setup -w @typedcode/e2e` が鍵を実行時生成するので不要
- **`git stash` は全 worktree 共有。** 取り違えやすいので、作業を退避したいときは stash ではなく WIP コミットにする
- **同じブランチは一つの worktree にしかチェックアウトできない** (main はリポジトリ直下が使っているので、worktree で main は開けない)
- worktree の実体は `.claude/worktrees/` にあり、git 管理外 (.gitignore 済み)。消すときは `rm -rf` ではなく `git worktree remove` (または下記 sweep) を使う (git 側の登録も一緒に消えるため)

## マージ後の掃除 (git sweep)

掃除は個別の手作業ではなく `git sweep` に寄せます (方針の背景は [ADR-0029](docs/adr/0029-merge-cleanup-script.md))。仕組みは三段構え:

1. **リモートブランチ**: GitHub の「Automatically delete head branches」が有効なので、PR マージで自動削除される
2. **リモート追跡ブランチ**: `fetch.prune = true` (clone ごとに `git config fetch.prune true`) で fetch 時に自動削除される
3. **ローカルブランチと worktree**: [scripts/sweep.sh](scripts/sweep.sh) が upstream の消えた (`[gone]`) ブランチを worktree ごと削除する

セットアップ (clone ごとに一度):

```sh
git config fetch.prune true
git config alias.sweep '!bash scripts/sweep.sh'
```

運用方針: **PR をマージしたら、その流れでメインのチェックアウトから `git sweep` を実行する** (人でもエージェントでも、マージした者が実行する)。定期バッチにはせず、マージ直後の習慣として回します。

スクリプトは安全側に倒してあり、次の worktree はスキップして残します:

- 現在いる worktree
- 未コミットの変更がある worktree
- **使用中の worktree** (その中を cwd とするプロセスがいる。中で動いている Claude Code セッションやシェルなど)

スキップの理由が「自分自身」の場合——マージを終えたセッションがまだその worktree の中にいて「使用中のプロセスあり」と出る場合——セッションを閉じる必要はありません。Claude Code の `ExitWorktree` ツール (action: `keep`) でメインのチェックアウトに戻ってから `git sweep` を再実行すれば、その worktree も削除できます。`action: remove` で直接消す手もありますが、squash merge ではローカルコミットが「未マージ」と誤検知され確認を求められがちなので、`keep` で抜けて sweep に任せるほうが安全です (sweep は upstream の消滅で判定するため誤検知しない)。

スクリプトの動作検証は `npx vitest run scripts/sweep.test.ts` (使い捨てのリポジトリを組み立てる統合テスト)。CI 常設ではなく、スクリプトを変更したときに手元で回します。

### 注意: worktree を消すと、その中のセッションは再開できない

Claude Code のセッションは作業ディレクトリ単位で管理されるため、worktree を削除すると、その中で動いていたセッションは後から再開・追加依頼ができなくなります (`No conversation found with session ID` エラー)。

- **マージ後の追加依頼は、worktree の古いセッションに投げず、main から新しいセッション・新しい worktree で始める**
- 引き継ぎの真実を GitHub に置く運用 ([docs/issue-workflow.md の「コメントの置き場」](docs/issue-workflow.md#コメントの置き場)) を守っていれば、セッションが消えても失われる情報はない
- どうしても再開したい場合は、同じパスに worktree を作り直せば resume できる (会話ログ自体は `~/.claude/projects/` に残っている)

## Issue と着手

Issue の起票・着手してよい条件 (`verify: triaged`)・着手時の確認・作業中に踏んだ問題の行き先・コメントの置き場・ラベルは、[docs/issue-workflow.md](docs/issue-workflow.md) にまとめてあります (毎回守る要点は [AGENTS.md の「Issue と着手」](AGENTS.md#issue-と着手))。人にもエージェントにも同じ規律が効くので、ここには写しを置きません (写しは必ず古くなるため)。

## リリース (正式版 = beta の昇格)

production へ出す道は 2 つあり、どちらを使うかは日付 (JST) で決まる ([ADR-0055](docs/adr/0055-release-channels-and-calendar-versioning.md) の決定 1・2・5・6 を [ADR-0065](docs/adr/0065-maintenance-month-releases.md) が改めた)。

| 時期 | production へ出す道 | 中身 | 版 |
|---|---|---|---|
| **メンテナンス期間** (授業の無い 2 月と 8 月。その月の 1 日から月末まで) | main の beta を昇格する (この節)。期間中は何回でも | 制限なし (破壊的な変更も含む) | `vYYYY.M.0` → `vYYYY.M.1` → `vYYYY.M.2` … (`YYYY.M` はその月) |
| **期間外** (それ以外の月 = 学期中) | `release/A.B` からの patch (下の「[本番緊急修正](#本番緊急修正-patch)」) | 3 種類の緊急修正だけ | そのサイクルの最後の版 `vA.B.k` の次の `vA.B.(k+1)` |

昇格は beta と同じコミットに正式版のタグ (beta タグから `-beta.N` を除いた名前) を打ち、Latest の Release を作り、そのタグの ref で配信 (`deploy.yml`) を起こす。期間中の 1 回目は `vYYYY.M.0-beta.N` を昇格して `vYYYY.M.0`。その後の beta は同じサイクルの次の版 (`vYYYY.M.1-beta.N`) になり、昇格すると `vYYYY.M.1`。期間が終わると、beta は次のサイクルの `.0` (2 月の後なら `vYYYY.8.0-beta.N`) へ進む。

```bash
# 1. 昇格する beta を選ぶ (そのサイクルの最新の beta。Releases の prerelease か git tag で見る)
git fetch --tags origin
git tag --list 'v*-beta.*' --sort=-creatordate | head

# 2. 下見: タグを打たず、配信も起こさず、打つタグ・コミット・前回の正式版・ノートを run の summary に出す
gh workflow run release.yml -f action=promote -f beta_tag=vYYYY.M.P-beta.N -f dry_run=true

# 3. 昇格する (タグ・Release を作り、タグの ref で Deploy を起こす)
gh workflow run release.yml -f action=promote -f beta_tag=vYYYY.M.P-beta.N

# 4. Actions の Deploy の run (ref がタグのもの) で、test / check / e2e / nightly-gate / release-gate の後に production の承認を押す
#    (公開の job ごとに承認が要る。上の「全体像」の「公開の単位はアプリ + 環境」)
```

- 手元の下見は `git fetch --tags origin` の後に `node scripts/release.mjs promote --beta <beta タグ>` (`--today YYYY-MM-DD` で日付を変えられる)。ノートは前回の正式版 (期間中の 2 回目以降なら、同じ期間に出した 1 つ前の版) 以降の全断片で、途中の beta のノートに載ったものも含む (`node scripts/release.mjs notes --since <前回の正式版> --to <beta タグ>` で見られる)
- About に出る版はタグ名から決まる (`publish-app.yml` の production のビルドがタグ名を `TYPEDCODE_VERSION` として渡す) ので、版の bump の PR は要らない。ノートの材料と書き方は [changelog.d/README.md](changelog.d/README.md)
- **昇格できない場合** (run は赤で終わり、理由が notice と log に出る):
  - 渡したタグが beta 形 (`vYYYY.M.P-beta.N`) でない、またはそのタグが無い
  - その版 (`vYYYY.M.P`) が既に出ている (期間中に同じ版を一度出した後の、古い beta)
  - サイクルの月がまだ来ていない (3 月に `v2027.8.0-beta.N` は昇格できない。2 月の正式版 `.0` が 3 月にずれたら、2 月の最後の beta を昇格する)
  - `.0` の後の版 (`vYYYY.M.P-beta.N`、P ≥ 1) を、そのサイクルのメンテナンス期間の外で昇格しようとした (3 月に `v2027.2.1-beta.N` は昇格できない。期間外は下の「本番緊急修正」の patch で出す)
  - `deploy.yml` に `workflow_dispatch` が入る前 (#844 より前) のコミットに打った beta タグ (`v2027.2.0-beta.1` など) は、昇格の判定は通っても、そのコミットの `deploy.yml` では配信を起こせない。昇格に使わない
- 配信の定義は、タグのコミットにある `deploy.yml` になる (`workflow_dispatch` は指定した ref の定義で走る)。タグの ref でも test / check / e2e を再実行し、`release-gate` が `node scripts/release.mjs verify-tag` でタグの位置 (`vA.B.0` は main の祖先。`.0` の後の版は `vA.B.0` の子孫で、main (期間中の昇格) か `release/A.B` (期間外の patch) の祖先。main の祖先なら `release/A.B` は無くてよい) を検証する。production の公開の job (`publish-production-<app>`) は、これらと `nightly-gate` がすべて通ってから承認待ちになる
- `nightly-gate` は main の `e2e-nightly.yml` の最新の完了 run が `success` のときだけ通る (#593)。進行中は飛ばすが、失敗・cancelled・完了 run なし・API 取得失敗は拒否する。タグと nightly の SHA 一致は要求しない。ゲートは環境を持たない別 job なので、本番の承認待ちより前に止まる
- `nightly-gate` が落ちたら、原因を直し、`gh workflow run e2e-nightly.yml --ref main` で nightly を走らせて成功を待つ。その後、タグの ref の Deploy の run の失敗 job を re-run する (`gh run rerun <Deploy-run-id> --failed`、または Actions の Re-run failed jobs)。タグの付け替えは不要
- 配信を起こし直すとき (Deploy の run を最初からやり直す・昇格の run の配信の起動が失敗した) は `gh workflow run deploy.yml --ref <tag>`。1 つのアプリだけなら `-f apps=<app>` を足す。タグは打ち直さない
- **タグの付け替え・削除はしない** (ruleset でも禁止)。本番が壊れたら、まず下の「[本番を戻す](#本番を戻す-ロールバック)」で直前のデプロイへ戻し、fix を入れて**次の版**で前へ進める (メンテナンス期間中は次の beta の昇格、期間外は次の patch)
- 破壊的な証明フォーマット変更は `PROOF_FORMAT_VERSION` とも対応させる。
- **いつリリースするか** ([ADR-0055](docs/adr/0055-release-channels-and-calendar-versioning.md)・[ADR-0065](docs/adr/0065-maintenance-month-releases.md)): 正式版は 2 月と 8 月のメンテナンス期間に昇格で出す。期間中は、破壊的な変更を含めて何回出してもよい。`.0` の後の版は期間の外では昇格できない (`release.mjs promote` が拒否する)。`.0` の昇格の時期は規約で守る (遅れた `.0` を期間の後に昇格する道は残してある)。期間外の変更は、下の「beta 版」として積む。
  - **本番に効くセキュリティ修正を main に入れたら、7 日以内**に production へ出す (メンテナンス期間中は次の beta の昇格、期間外は下の「本番緊急修正」の patch)。本番に効くセキュリティ修正とは、`security` ラベルの Issue を閉じた PR と、Dependabot の security update のこと。PR 側の `security` ラベルは付け漏れが多いので、Issue 側のラベルで判断する
- **授業・試験の期間の凍結は別に設けない** (#662 は ADR-0055 で決着した)。期間外 (学期中) に production へ入るのは patch だけになる

### beta 版 (確認してから昇格)

開発版 (dev) を確認し、問題の無かったコミットを beta へ昇格する (#1528 / [ADR-1528](docs/adr/1528-promote-beta-from-a-confirmed-commit.md))。間隔は週 1 回が目安で、急ぐ修正はいつでも出してよい。自動では出ない。

```bash
# 1. 候補のコミット・版・前回の beta からの変更 (ノート) を、run の summary で見る。タグは打たない
gh workflow run release.yml -f dry_run=true

# 2. 候補の動作を確かめる。開発版はその後の merge で進むので、いま出ているコミットは状況ページ (/status/) で見る

# 3. 確かめたコミットを指定して昇格する
gh workflow run release.yml -f commit=<確かめたコミット>
```

- [`release.yml`](.github/workflows/release.yml) が、指定したコミットに beta 版 (`vYYYY.M.P-beta.N`) のタグを打って、prerelease の GitHub Release を作る (Latest にはしない)。その後、タグの ref で Deploy を起こして beta 環境へ配信する (下の「beta 環境」)。beta 形のタグ (`-` を含む) では production へ配信しない
- 次のどれかを満たさなければ、タグを打たずに run を赤で終える。別のコミットを代わりに選ぶことはしない
  - `commit` が、最新のタグ (beta を含む) より新しい main のコミットである
  - そのコミットの `Deploy` (開発版への配信と実 URL の E2E) が success
  - 最新のタグからそのコミットまでに `fix` / `feat` のコミット (`feat(scope)!:` も含む) がある
  - main の最新の完了 nightly が success (`nightly-gate.mjs` と同じ判定)
- 版の決め方: 向かうサイクル (`YYYY.M`) は、メンテナンス期間 (2 月・8 月) の中ならその月、外ならその後で最初に来る 2 月か 8 月 (日付は JST)。`P` はそのサイクルの正式版の最大 + 1 で、まだ無ければ 0 (期間中に `v2027.2.0` を出した後は `v2027.2.1-beta.N`、3 月 1 日からは `v2027.8.0-beta.N`)。`N` は同じ `YYYY.M.P` の beta タグの最大 + 1 (根拠と例は [ADR-0055 の決定 2](docs/adr/0055-release-channels-and-calendar-versioning.md#2-版の形と決め方) と [ADR-0065](docs/adr/0065-maintenance-month-releases.md))
- 手元の下見は `git fetch --tags origin` の後に `GITHUB_REPOSITORY=shinyaoguri/typedcode node scripts/release.mjs beta` (`--commit <sha>` でコミットを、`--today YYYY-MM-DD` で日付を指定できる。出せないときは exit 3)
- **打ったタグは消せない** (ruleset)。間違えたら消さずに、次の番号で前へ進める

### beta 環境

beta 版は、利用者が次の正式版を先に試せる環境へ配信する (#845)。editor は https://beta.typedcode.dev、verify は https://verify-beta.typedcode.dev、author は https://author-beta.typedcode.dev で、About には `vYYYY.M.P-beta.N` が出る。3 つのアプリとも、画面の上に「BETA」の印・注意書き・安定版へのリンクがいつも出る (#1103。出すかは版の文字列だけで決まり、そのための環境変数は無い = shared の `isBetaVersion`。安定版と beta の URL の置き場は `scripts/app-origins.mjs`)。

- **配信**: `release.yml` の beta が Release を作った後に `gh workflow run deploy.yml --ref <beta タグ>` を打つ。タグの ref の run で test / check / e2e を通ってから、`publish-beta-<app>` が承認なしで出す (main の ref では開発版だけ、正式版と patch のタグでは production だけが走る)。`dry_run` では起こさない。配信に失敗したら、原因を直して同じコマンドを打ち直す (タグは打ち直さない)
- **分かれているもの**: Worker (`typedcode-api-beta`)・KV・署名鍵・Turnstile の widget は、staging とも production とも別。利用者のブラウザの保存データ (書きかけの作業・教材フォルダの記憶・設定) も origin ごとなので、beta と production で別になる
- **beta で作った proof の確かめ方**: beta の署名鍵 (registry の `environment: 'beta'`) は、production の verify と、既定の verify-cli では時刻の証拠に数えない (改ざん扱いにはならず、アンカーの無い proof と同じになる)。https://verify-beta.typedcode.dev で検証するか、verify-cli に `--allow-beta-keys` を付ける。授業や試験の提出物は production で作ってもらう
- **前の beta へ戻す**: 前の beta タグの ref で Deploy を起こし直す。タグのコミットから build し直すので、test / check / e2e を通るぶん時間がかかる (`restore.yml` は dev と production だけを扱う)

  ```bash
  gh release list --limit 10                                                   # 戻す先の beta タグを選ぶ
  gh workflow run deploy.yml --ref <前の beta タグ> -f apps=editor,verify,author  # まず Pages だけを戻す
  gh workflow run deploy.yml --ref <前の beta タグ> -f apps=workers               # Worker 側が原因だったときだけ
  ```

  Pages を先に戻すのは「本番を戻す」と同じ理由 (新しい Worker + 前の editor は動くことが保証されているが、逆は保証しない)。戻せるのは `publish-beta-*` の定義を含むタグだけで、それより前のタグの ref で起こすと、何も配信せずに緑で終わる。次の beta 版が出ると、また main の内容に進む

## 本番を戻す (ロールバック)

本番が壊れて fix を待てないときは、保存済みの成果物へ戻す (#656 / #1105)。タグも CI も通さないので数分で済む。戻すのは応急処置で、**その後に fix を入れて次の版を出し、前へ進める** (出し方は上の「リリース」と下の「本番緊急修正」。タグは付け替えない)。

**戻す順序は Pages → Workers (deploy の逆順)**。まず Pages (editor / verify / author) だけを戻すのが基本で、それで直らず Worker 側が原因と分かったときに Worker も戻す。「新しい Worker + 1 つ前の editor / verify」は動くことが不変条件で保証されている ([packages/workers/AGENTS.md](packages/workers/AGENTS.md) の不変条件 10) が、逆の「1 つ前の Worker + 新しい editor / verify」は保証しない。Worker だけを戻すときは、そのリリースで editor / verify が Worker の新しい API や応答に依存していないかを先に確かめる (`git diff <前のタグ> <今のタグ> -- packages/workers/src`)。

**書き手の版より前へ Pages を戻さない** (#937 / #1386、ADR-0053 §5、ADR-0069 の決定 8)。#1386 を含む版から、editor の新しいタブは `typing-proof@2` を書く (試験も同じで、作問画面は `exam-package@2` を書く = #1402)。それより前の production デプロイへ Pages を戻すと、すでに学生・教員の手元にある新形式の proof・問題パッケージ・記録中のタブを、戻した editor と検証 Web が読めない。その版より前の振る舞いが要る不具合は、戻さずに fix を入れた patch で前へ進める。`restore.yml` はこの下限 (#1388 の squash merge `fb4cb95`) を含まないコミットへは戻さない (下の「拒否されたら」)。beta だけに出た `typing-proof@1` / `exam-package@1` は、もう読まない (#1403)。Worker の legacy の発行は #938 (#916 D6) で撤去するまで残る (切り替えより前の editor と、復元した legacy のタブが使う)。

以下、`<project>` は Pages のプロジェクト名。editor は GitHub の secret `CLOUDFLARE_PROJECT_NAME` の値、verify はリポジトリの variable `CLOUDFLARE_VERIFY_PROJECT_NAME` の値 (#857)、author は variable `CLOUDFLARE_AUTHOR_PROJECT_NAME` の値 (#858)。3 つは別のプロジェクトなので、Pages は壊れたものだけを戻せる (複数を戻すなら、アプリごとに同じ操作をする)。互いへのリンクと editor の `/verify`・`/author` の転送は origin を指すだけなので、1 つだけを戻しても外れない。wrangler は `npx wrangler login` で Cloudflare アカウントに入った状態で、`packages/workers` から打つ。

### Pages (editor・verify・author): `restore.yml`

Pages のアプリは [`restore.yml`](.github/workflows/restore.yml) で、アプリと環境を指定して 1 つずつ戻す。戻るのは指定したアプリだけで、他のアプリと Workers の配信は変わらない。

```bash
# dev: 戻す先の main の Deploy の run を選ぶ (その run が戻すアプリを公開していること。main の push の run は全アプリを出す)
gh run list --workflow deploy.yml --branch main -L 10
gh workflow run restore.yml -f app=author -f environment=dev -f target=<run ID>

# production: 戻す先の production デプロイを選ぶ (Source 列が commit。上が新しい)
cd packages/workers
npx wrangler pages deployment list --project-name <project> --environment production
gh workflow run restore.yml -f app=editor -f environment=production -f target=<deployment ID>
#    → Actions の Restore app の run で、Environment "production" の承認を押す (公開と同じ承認)

# 結果は run の summary (app・commit・digest・配信 ID・配信後検査・戻す元・置き換えた現役) と、成果物 publish-record-<app>-<environment>
```

- **dev** は、その run が保存した成果物 (`publish-app.yml` の `<app>-dev`) を、再ビルドせずに `--branch=dev` で送り直す。送る前に dist を記録の digest と照合し、一致しなければ送らない。Cloudflare の rollback は production デプロイにしか効かない (dev は `--branch=dev` の preview デプロイ) ので、送り直す形にしている
- **production** は Cloudflare の rollback API で、Cloudflare に残っている成功した production デプロイへ戻す (再ビルドも送り直しもしない)
- 同じアプリと環境への公開 (`deploy.yml`) とは直列になる (job の concurrency `publish-<app>-<environment>`)。記録は公開と同じ形で、戻す元と置き換えた現役が足される
- 前へ戻すとき (戻した版から新しい版へ) も同じ操作で、新しい方の run・デプロイを target にする
- 成果物は dev が 30 日、production が 90 日で消える。dev で成果物の消えた run へ戻すなら、その run の `publish-dev-<app>` job を再実行して build から出し直す (`gh run rerun <run-id> --job <job-id>`)。元のデプロイとバイト単位では同じにならない (`__BUILD_DATE__` とアセット名が変わり、secrets も再実行の時点の値を使う)。この経路は下の検査を通らないので、先に手元で `node scripts/publish-guard.mjs check --target <その run の commit> --current <現役の commit>` を打って確かめる (全履歴が要る)
- **beta は `restore.yml` では戻さない**。前の beta タグの ref で `deploy.yml` を起こす (上の「beta 環境」)
- **v2027.2.0 より前の production (v1.5.x) は `restore.yml` で戻せない**。`release/1.5` のコミットは下の形式の下限を含まないので拒否される (v1.5.x の production は、verify と author を editor に重ねた 1 つのプロジェクトでもある)。その間は、Cloudflare のダッシュボードの Workers & Pages → `<project>` → Deployments → All deployments で、戻す先の行の ⋯ → "Rollback to this deployment" を選ぶ

**拒否されたら、戻さずに fix を出して前へ進む**。`restore.yml` は、送る前に [`scripts/publish-guard.mjs`](scripts/publish-guard.mjs) で次を検査し、どれかに当たれば何も送らずに赤で終わる (理由は run の annotation と log に出る):

- **鍵の信頼情報が違う**: 戻す先のコミットと現役のコミット (Cloudflare のデプロイに記録されたもの) で、`packages/shared/src/checkpointKeys/` か `packages/shared/src/examAuthorityKeys/` が違う。Pages のバンドルは鍵の registry を埋め込んでいるので、戻すと鍵の失効・追加まで巻き戻る ([ADR-0052](docs/adr/0052-independent-app-packages-and-deployments.md) §2)。差分は `git diff <戻す先> <現役> -- packages/shared/src/checkpointKeys packages/shared/src/examAuthorityKeys`
- **形式の下限より前**: 戻す先のコミットが #1388 (`fb4cb95`) を含まない (上の「書き手の版より前へ Pages を戻さない」)
- **成果物が記録と一致しない** (dev): dist が `manifest.sha256` と違う、`manifest.sha256` の sha256 が記録の digest と違う、記録の app・environment・commit が戻すものと違う
- **target が違う** (dev): main の `deploy.yml` の push / workflow_dispatch の run でない (fork の PR の run は、同じ名前の成果物を上げられる)

当たったときは、壊れた振る舞いを直す fix を main に入れ、dev は main の push で、production は次の版 (上の「リリース」の昇格か、下の「本番緊急修正」の patch) で前へ進める。鍵を失効させた後に壊れたなら、失効を残したまま直す (古い成果物へ戻すと、失効させた鍵を信頼し直すことになる)。

### Workers

Workers は `restore.yml` の対象外。Worker 側が原因と分かったときだけ、wrangler で戻す (`<env>` は `staging` か `production`)。

```bash
cd packages/workers
npx wrangler versions list --config wrangler.<env>.toml
npx wrangler rollback <version-id> --config wrangler.<env>.toml --message "<戻す理由>"
npx wrangler deployments status --config wrangler.<env>.toml   # 現役の版を確認
```

- `wrangler rollback` は `--message` を付けると確認の対話を飛ばす。版 ID を省くと 1 つ前の版になる。戻せるのは直近 100 版まで。前へ戻すときも同じコマンドで新しい版の ID を指定する
- 開発版で `publish-dev-workers` job を再実行して出し直すこともできる。GitHub の再実行は、その job を needs に持つ job も走らせるので、editor も build から出し直される (その editor は上の検査を通らない)

### 戻るもの・戻らないもの

- **戻る**: Pages の配信物 (editor / verify / author のバンドル。`VITE_API_URL` などビルド時に埋め込んだ値も含む)。Worker のコードと、**版ごとに記録されている secret の組・`compatibility_date`・vars** (`npx wrangler versions view <version-id> --config ...` で secret の名前と bindings が見える)。署名鍵のローテをまたいで戻すと旧 `keyId` の鍵で署名することになる。公開鍵レジストリは append-only なので、その鍵を `revoked` にしていなければ動く
- **戻らない**: KV のデータ (`CHECKPOINT_SESSIONS`)、GitHub の secrets / Environment、Pages のカスタムドメインや設定。戻した後に `wrangler secret put` すると新しい版ができ、それが現役になる (戻した状態が上書きされる)

## 本番緊急修正 (patch)

**メンテナンス期間 (2 月・8 月) の中は、緊急修正も昇格で出せる**。fix を main に入れ、次の beta を上の「[リリース](#リリース-正式版--beta-の昇格)」の手順で昇格する (急ぐなら `gh workflow run release.yml` で beta を先に打つ)。中身の制限も無い。そのサイクルの `.0` をまだ出していないうちに、production の前のサイクルの版だけを直したいときは、下の期間外と同じ手順でそのサイクルの `release/A.B` から patch を出してもよい。

**期間外** (学期中) の production は、そのサイクルの最後の版 `vA.B.k` (期間中に main から出した最後の版か、その後の patch) のまま動くので、main の先端 (未リリースの変更を含む) からは出さない。`vA.B.k` のタグから切った `release/A.B` に fix だけを cherry-pick して、patch `vA.B.(k+1)` を出す ([ADR-0055 の決定 6](docs/adr/0055-release-channels-and-calendar-versioning.md#6-学期中の-patch)・[ADR-0065](docs/adr/0065-maintenance-month-releases.md))。

**期間外の patch にしてよいのは次の 3 つだけ**: 本番に効くセキュリティ修正・データを失う不具合・授業や試験が続けられない不具合。機能の追加と見た目の変更は次のメンテナンス期間まで待つ。本番に効くセキュリティ修正を main に入れたら 7 日以内に production へ出す (上の「リリース」の「いつリリースするか」)。この制限は規約で守る (`release.mjs` は中身を見ない)。

```bash
# 1. fix を先に main へ入れる (普段の開発フローと同じ。PR は Issue を閉じる)

# 2. release/A.B が無ければ、そのサイクルの最後の版 vA.B.k (production に出ている版) のタグから切る (最初の patch が要るときだけ)
git fetch --tags origin
git tag --list 'vA.B.*' --sort=-v:refname | grep -v -- - | head -n 1   # 最後の版 vA.B.k (beta 形を除く)
git push origin 'vA.B.k^{commit}:refs/heads/release/A.B'

# 3. main の fix を cherry-pick した PR を release/A.B 宛てに出す
git fetch origin
git worktree add .claude/worktrees/backport-x -b fix/backport-x origin/release/A.B
cd .claude/worktrees/backport-x
git cherry-pick -x <main の fix のコミット>
git push -u origin fix/backport-x
gh pr create --base release/A.B --label no-issue --title "fix: …" --body "<元の fix の PR (#N) への参照>"

# 4. merge した後、patch を出す (先に -f dry_run=true で下見できる)
gh workflow run release.yml -f action=patch -f branch=release/A.B

# 5. Actions の Deploy の run (ref が vA.B.P のもの) で、test / check / e2e / nightly-gate / release-gate の後に production の承認を押す
```

- **`release/A.B` にだけある修正を作らない**。fix は必ず先に main へ入れ、その cherry-pick を入れる (次の正式版で修正が消えないように)
- backport の PR は `Closes #N` で Issue を閉じられない (紐づけは既定ブランチ宛ての PR にしか作られない)。本文に元の fix の PR を書き、ラベル `no-issue` を付けて `require-issue` を通す。Issue は元の fix の PR が閉じている
- `release/**` 宛ての PR と push でも test / check / e2e が走り、PR にはプレビューも出る。開発版へは出さない (開発版への公開は main の ref だけ)
- patch のタグは `release/A.B` の先端に打たれる。版は `vA.B.<既存の最大 + 1>` (メンテナンス期間中に main から出した版も数える)。先端に新しいコミットが無い (既に `vA.B.*` が付いている)・`vA.B.0` が無い・先端が `vA.B.0` の子孫でない、のどれかなら拒否される。手元の下見は `node scripts/release.mjs patch --branch release/A.B`
- **`release/A.B` は最後の版から切る**。期間中に main から何回か出したサイクルで古い版 (`vA.B.0` など) から切ると、その後に出した版の変更が patch で production から消える。切る元を確かめる検査は無い (`verify-tag` が見るのは `vA.B.0` の子孫であることまで) ので、手順 2 のコマンドで最後の版を確かめてから切る
- 配信の定義は patch のタグのコミット (= `release/A.B`) にある `deploy.yml` になる。main の構成が変わった後も、`release/A.B` は自分のコードに合う定義で出せる
- 本番緊急修正も `nightly-gate` を通す。赤なら上の「リリース」の復旧手順で nightly を緑にしてから失敗 job を再実行する
- **patch の配信は、起こしてから production の承認待ちになるまでに 20 分ほどかかる** (タグの ref で test / check / e2e を再実行するため。`v1.5.0` の通しでは約 19 分だった。#844)。本番が壊れていて待てないときは、先に上の「[本番を戻す](#本番を戻す-ロールバック)」で直前のデプロイへ戻し、その後に patch で前へ進める
- 初回の正式版 (`v2027.2.0`) までの production は `v1.5.x` で、その間の緊急修正は `release/1.5` から出す

## ADR を積み重ねる stacked PR

ADR を連続で積む stacked PR は、**squash すると土台の SHA が変わって後続 PR が壊れる**。この経路だけは squash せず、**flatten ブランチに cherry-pick → PR → Rebase and merge** で main へ着地する (main は PR 必須のため直 push はしない)。詳細は [ADR-0028](docs/adr/0028-tag-based-github-flow.md) / 既存運用。

## GitHub リポジトリ設定 (推奨)

Settings → General → Pull Requests:

- **Default to squash merging** を有効化 (普段の feature→main を squash 既定に)
- Rebase merging も有効のまま (stacked PR の flatten 用)
- **Automatically delete head branches** を有効化 (消えては困るブランチ = main と `release/*` は ruleset が削除から保護している。`git sweep` の 1 段目でもある)

Rulesets:

- `main` と `release/*`: 削除・force-push 禁止 + **PR 必須 + required status checks (test / check / e2e / pr-title / require-tests / require-visual-evidence / require-issue)**。`main` の必須チェックは、最新の main の上で緑であることまでは求めない (strict ではない。上の「普段の開発フロー」)。`main` は ruleset `protect-key-branches`、`release/*` は別の ruleset `protect-release-branches` で守る (`release/*` には直線の履歴の規則を入れない。理由と作り方は [docs/setup.md](docs/setup.md) の「Rulesets」)
- `v*` タグ: 削除・更新禁止

コミットの規約は [Conventional Commits](https://www.conventionalcommits.org/) に従います。
