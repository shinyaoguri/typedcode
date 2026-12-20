# ADR-0028: ブランチ運用をタグ式 GitHub Flow にする (main 1 本 + v* タグで production リリース)

- **Status**: Accepted (Supersedes [ADR-0026](0026-lightweight-git-flow-branching.md)。production へ出す契機・緊急修正の経路・`release/*` の扱い・タグの打ち方は [ADR-0055](0055-release-channels-and-calendar-versioning.md) が置換する。実装は #842〜#845 で、それまでは本 ADR の手順が現行。タグで全アプリと workers を一括で公開する点は [ADR-0052](0052-independent-app-packages-and-deployments.md) がアプリ別の公開へ置換し、#1104 で実装した。末尾の「追補: 公開の単位をアプリ + 環境にする」)
- **Date**: 2026-07-07
- **Deciders**: (PR 上の合意者 / レビュアー)
- **PR / Commit**: 移行 PR

## Context

ADR-0026 (2026-06-29) で軽量 Git Flow (main=リリース, develop=常時統合) を明文化したが、その後のレビューで運用実態との乖離と構造的なコストが確認された:

1. **リリース運用の形骸化**: タグは 0 個のまま、develop→main 昇格は 2026-06-05 (PR #64) を最後に停止し、develop が 163 コミット先行していた。「リリースを番号付きイベントとして区切る」という Git Flow 採用の根拠自体が実践されていなかった。昇格間隔が空くほど一括リリースの粒度が大きくなり、デプロイリスクが増す構造。
2. **Dependabot との構造的な不整合**: セキュリティ更新は常に既定ブランチ宛という GitHub の仕様に対し、既定ブランチを develop に変える回避策 (ADR-0026 追記, 2026-07-02) が必要だった。それ以前にはセキュリティ PR (#119) が main に直接マージされ、**develop 未反映の main-only コミット**が発生していた (次回昇格でのコンフリクト/先祖返りの火種)。
3. **hotfix 両面反映の運用リスク**: ADR-0026 自身が Negative として自認していた「main と develop の両方へ人手で反映」は、過去に分岐ずれの後始末コミット (902b1e1) を実際に生んでいる。

一方、ADR-0026 が GitHub Flow (Option A) を却下した理由は「リリースを番号付きイベントとして区切る場所がない (main = 即本番)」だったが、これは**「GitHub Flow = merge 即本番」という前提に立った誤り**で、タグリリース変種を検討していなかった。

## Considered Options

### Option A: 軽量 Git Flow の維持 (ADR-0026 現状)
- Pros: 移行コストゼロ。常設 staging (develop) と本番ブランチ (main) の分離が明確。
- Cons: 上記 1〜3 のコストを払い続ける。リリース運用が回っていない実態では「2 ブランチの維持費だけ払っている」状態。→ **却下**。

### Option B: タグ式 GitHub Flow (本 ADR)
- `main` 1 本のみ。全 PR は main 宛 (squash)。main push で **staging** に自動デプロイ。
- **production へのデプロイは `v*` タグ push をトリガー**にする。タグ = 番号付きリリースイベントそのもので、GitHub Releases がリリース台帳になる。既存の GitHub Environment "production" 承認ゲートはそのまま生きる。
- Pros: ADR-0026 の却下理由「リリースの区切りがない」を**タグで解消**しつつ、ブランチ 1 本化で Dependabot 問題・main-only コミット・hotfix 両面反映が構造的に消滅する。既定ブランチ回避策 (2026-07-02) も不要になり main に戻せる。`PROOF_FORMAT_VERSION` との対応付けはタグ (リリースノート) で継続できる。
- Cons: 「本番に何が入っているか」のブランチ表現を失う (タグ `git checkout vX.Y.Z` で代替)。staging の安定 URL エイリアスを develop から staging へ変える必要 (Turnstile ドメイン再登録を伴う)。→ **採用**。

### Option C: 即本番の教科書的 GitHub Flow (merge = production デプロイ)
- Pros: 最小構成。
- Cons: リリースを意図的なイベントとして区切れない (試験運用中に本番を触らない、という製品特性に反する)。承認ゲートを毎マージに掛けると staging の自動性を失う。→ **却下** (ADR-0026 の却下理由はこの変種にのみ妥当だった)。

## Decision

**Option B (タグ式 GitHub Flow)** を採る。

### ブランチ・タグと経路

| 対象 | 役割 | トリガ → デプロイ | マージ方式 |
|---|---|---|---|
| `main` | 唯一の長命ブランチ・常時統合・常時リリース候補 | push → **staging** 自動 (Pages `--branch=staging`) | feature→main は **squash** |
| `v*` タグ | 番号付きリリース | タグ push → **production** (Environment 承認ゲート) | `gh release create` で作成 |
| `feature/*` | 機能開発 | PR → preview URL | squash |

- `develop` / `release/*` / `hotfix/*` は廃止。緊急修正は「main へ fix PR → 即パッチタグ」の最短経路で行う。
- `staging` はブランチ名として**予約** (Pages の staging エイリアスと衝突するため)。`beta` も同じ理由で予約する (#845)。
- ADR stacked PR の cherry-pick flatten は維持するが、main が PR 必須になるため「flatten ブランチ → PR → **Rebase and merge**」方式に変更する。

### リリースゲート (タグの安全装置)

1. タグ push でも test / check / e2e を**再実行**する (タグは CI 未通過コミットにも打てるため、タグ時の再検証が唯一の強制ゲート)。
2. deploy-production はタグコミットが **main の祖先であることを検証** (`git merge-base --is-ancestor`) してからデプロイする。
3. Pages の production デプロイは `--branch=main` を明示する (タグ checkout は detached HEAD のため、省略すると preview 扱いになる)。
4. ruleset で `v*` タグの削除・更新を禁止。本番の巻き戻しは**新しいパッチタグ**で行う (タグ付け替えはしない)。
5. main は PR 必須 + required status checks (test / check / e2e)。

### GitHub / Cloudflare 設定の変更

- GitHub 既定ブランチを develop → **main に戻す** (ADR-0026 の 2026-07-02 回避策は不要になる。dependabot.yml の `target-branch` も削除)。
- Environment `production` の deployment branch policy は「タグを許可する」状態を維持する (branch のみに絞るとタグデプロイが拒否されリリース不能になる)。
- Turnstile staging widget の Domain に `staging.<project>.pages.dev` を登録。Workers の `ALLOWED_ORIGINS` は staging がワイルドカード (`https://*.typedcode.pages.dev`) のため**変更不要**。

## Consequences

### Positive
- リリースが GitHub Releases + タグとして履歴に残り、承認ゲートで意図的なイベントであり続ける。
- Dependabot・セキュリティ更新・新規 PR・clone 初期値がすべて main に自然集約される (回避策の廃止)。
- main-only コミット / 分岐ずれ / hotfix 両面反映という事故クラスが構造的に消滅する。
- 昇格という重いイベントがなくなり、小さく頻繁なリリースが可能になる。

### Negative / Trade-offs
- 「本番のコード」をブランチとして checkout できない (タグで代替: `git checkout v1.1.0`)。
- リリースごとに CI を再実行するコスト (~20 分)。リリース頻度が上がって問題になったら e2e のみタグ時 skip を再検討する。
- 将来チームが増えて統合ブランチが再び必要になったら、その時点で新 ADR を起こす。

## 追補: 公開の単位をアプリ + 環境にする (2026-12-17, [#1104](https://github.com/shinyaoguri/typedcode/issues/1104))

本 ADR は、タグ (と main の push) 1 つで editor・verify・author の Pages と Worker を 1 つの job でまとめて build して公開していた。Pages が 3 つのプロジェクト・3 つの origin に分かれた (#857 / #858) 後も一括のままで、author だけ・verify だけを出すことができなかった ([ADR-0052](0052-independent-app-packages-and-deployments.md) §2)。

- 公開の単位を **アプリ + 環境** にする。`deploy.yml` はアプリごとに別の job (`publish-staging-<app>` / `publish-beta-<app>` / `publish-production-<app>`。beta は #845 で足した) で再利用ワークフロー `publish-app.yml` を呼び、そのアプリだけを build・記録 (commit SHA・成果物の digest・配信 ID)・公開・配信後検査する
- 公開するアプリは `workflow_dispatch` の入力 `apps` で選ぶ (既定は全部)。main の push は全アプリを staging へ出し、main の ref の dispatch は選んだアプリを staging へ、beta 形のタグの ref の dispatch は選んだアプリを beta へ、正式版と patch のタグの ref の dispatch は選んだアプリを production へ出す (例: `gh workflow run deploy.yml --ref main -f apps=author`、`gh workflow run deploy.yml --ref <tag> -f apps=verify`)。タグの付け方と production へ出る契機は [ADR-0055](0055-release-channels-and-calendar-versioning.md) のまま変えない
- 上の「リリースゲート」はそのまま残す。タグの ref でも test / check / e2e を再実行し、タグの位置の検証 (2 の祖先照合。今は `scripts/release.mjs verify-tag`) は環境を持たない `release-gate` job に移した。production の公開の job はどれも test / check / e2e / nightly-gate / release-gate を待ち、Environment `production` の承認を受ける
- 同じアプリと環境への公開は直列にし (job の concurrency `publish-<app>-<environment>`)、他のアプリの公開は止めない。editor は Worker を呼ぶので workers の後に出す
- 保存した成果物への復旧は [#1105](https://github.com/shinyaoguri/typedcode/issues/1105) で足した (`restore.yml`。アプリと環境を指定し、鍵の信頼情報が違う版と形式の下限より前の版へは戻さない)。手順は CONTRIBUTING の「公開の単位はアプリ + 環境」と「本番を戻す」

## References

- [ADR-0026](0026-lightweight-git-flow-branching.md) (superseded — 軽量 Git Flow と当時の前提)
- 移行 PR [#188](https://github.com/shinyaoguri/typedcode/pull/188) (リリース方針・stacked PR 運用のメモ書きもこの移行で更新した。メモは作者のローカルにあり、内容は ADR-0026 / 本 ADR に転記済み)
- [CONTRIBUTING.md](../../CONTRIBUTING.md) (本 ADR を実務手順に落とした運用ガイド)
- 外部: [GitHub Flow](https://docs.github.com/en/get-started/quickstart/github-flow) / [nvie の追記 (2020): 継続的デリバリーの Web アプリには Git Flow より GitHub Flow 系を推奨](https://nvie.com/posts/a-successful-git-branching-model/)
