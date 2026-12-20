# @typedcode/verify

TypedCode のエクスポートファイルを検証する Web アプリ。VSCode 風 UI で証明の妥当性を確認できます。

## 機能

- **ファイル投入**: ドラッグ＆ドロップ、ファイル選択、File System Access API によるフォルダ同期
- **ハッシュチェーン検証**: すべての SHA-256 ハッシュを再計算して検証
- **PoSW 検証**: Web Worker で Proof of Sequential Work を検証
- **検証モード**: full (PoSW 込み) / fast (PoSW 反復省略) の切替。未署名 cp の sampling は成功条件にしない (ADR-0004)
- **時刻アンカリングの検証**: 署名済みチェックポイントの ECDSA-P256 署名・連結ハッシュ・サーバ時刻整合性を検証 (詳細展開対応)
- **新仕様 `typing-proof@1`・`typing-proof@2` の検証**: proof ごとに仕様を見分け、新仕様は仕様別の検証器で検証して検証 CLI と同じ判定にする。結果に仕様の識別子と言語の切り替えの履歴を表示 (署名 cp の post-hoc の照合も legacy と同じ基準で行い、正直な proof の時刻アンカーは「アンカー済み」になる。#939。問題パッケージ `exam-package@1` の読み込みは未対応)
- **タイムライン可視化**: シークバー付きのインタラクティブなタイムライン
- **チャート**: マウス軌跡・イベント分布などを Chart.js で描画
- **スクリーンショット検証**: 撮影画像のハッシュ検証と、離脱の回数・撮影の間隔の表示 (参考値。写るのは共有した画面だけで、別の端末や共有の範囲の外は写らない)
- **試験束縛の検証**: `proof.exam` の root 束縛を検証し、`.tcexam` 問題パッケージを読み込めば署名・packageHash・問題内容まで完全検証 (ADR-0006)
- **三層保証バッジ**: 整合性 / 時刻アンカー / 著述性を分けて表示 (ADR-0020)
- **分析レポート (advisory)**: 打鍵動態などの手掛かりを検証結果とは独立に提示 (ADR-0009)
- **プロセス要約**: 作業時間・書き直し・停止などの中立な記述と「見どころ」へのジャンプ
- **操作の記録**: 新仕様 `typing-proof@2` の証明が持つ、答案の文字の由来・編集の原因・検索と置換・撮影の失敗・実行環境の確認の表示
- **署名を受け取った記録**: 新仕様 `typing-proof@2` の証明について、イベントがどの署名チェックポイントの発行より後で、どの発行より前に記録されたかの表示
- **マルチファイル**: ZIP 形式に含まれる複数ファイルの証明に対応
- **差分表示**: タブ切替や session 復旧をまたいだ差分の可視化
- **i18n**: 日本語と英語の UI

検証はすべてブラウザ内で完結します (ネットワークアクセスなし)。

## 公開先

エディタとは別の Pages プロジェクト・別の origin で配信します (#857 / [ADR-0052](../../docs/adr/0052-independent-app-packages-and-deployments.md))。

| 環境 | URL |
|---|---|
| production | https://verify.typedcode.dev |
| beta | https://verify-beta.typedcode.dev (beta のエディタ https://beta.typedcode.dev で作った proof はここで検証する) |
| staging | `https://staging.<verify のプロジェクト>.pages.dev` |
| PR の preview | `https://pr-<PR 番号>.<verify のプロジェクト>.pages.dev` (PR のコメントに載る) |

エディタの origin の `/verify` (例: https://typedcode.dev/verify) は、上の URL へ転送されます (302)。origin が違うので、テーマと言語の設定 (localStorage) はエディタと共有しません。

## 対応ブラウザ

動作確認は Chromium のみ (E2E は Chromium でしか回していない。[ADR-0033](../../docs/adr/0033-e2e-round-trip-harness-as-deploy-gate.md))。他のブラウザ (Safari・Firefox など) は保証しません。editor と違って遮断はしていないので開けますが、壊れたときの報告を受けてから確かめます (#596)。

## 開発

```bash
npm run dev      # http://localhost:5174 (npm run dev で全体を起こすと、editor の /verify はここへリダイレクト)
npm run build    # dist/ に base `/` で出す。配信ヘッダ (COOP / COEP / CSP) の _headers も dist の直下に生成する
npm run preview
```

ビルドに `TYPEDCODE_TRUST_STAGING_KEYS=true` を渡すと、staging の Worker の鍵で署名された proof も時刻アンカーに数えるビルドになります (#321。deploy.yml が staging と PR プレビューのビルドにだけ渡す)。渡さないビルド (本番・手元) は本番の鍵 (と手元の開発用の鍵) だけを数え、staging の鍵の proof は整合性を落とさずに「アンカーなし」と理由を表示します。beta も同じ形で、`TYPEDCODE_TRUST_BETA_KEYS=true` を渡したビルドだけが beta の Worker の鍵を数えます (#845。publish-app.yml が beta のビルドにだけ渡す)。2 つは独立していて、staging のビルドは beta の鍵を、beta のビルドは staging の鍵を数えません。どちらも値は `true` / `false` のどちらかで、それ以外はビルドを止めます。

## 主要な仕組み

### 検証の流れ

```
File Selection (ドラッグ＆ドロップ / File System Access API)
    ↓
FileProcessor (JSON パース or ZIP 展開)
    ↓
形式判定 (単一 proof / 複数 proof を含む ZIP)
    ↓
VerificationEngine.verify()
    ↓
VerificationQueue (Web Worker)
    ├─ シーケンス番号チェック
    ├─ タイムスタンプ連続性チェック
    ├─ previousHash 検証
    ├─ ハッシュ再計算
    ├─ PoSW 検証 (POSW_ITERATIONS 反復)
    ├─ 署名済みチェックポイントの検証
    └─ runAnalysis (ADR-0009。advisory のみで valid に不反映)
    ↓
UI 表示 (三層保証バッジ, ResultPanel の各カード, charts)
```

### 検証モード (ADR-0004 のハードニング)

**未署名チェックポイントの sampling は成功条件にしない**。検証成功判定には常に**フルチェーン検証**を使う (PR #60)。モードは PoSW 再計算の有無だけを切り替える:

| モード | 内容 | 速度 |
|------|-----------|-------|
| **full** (既定) | チェーン整合 + content replay + metadata 再計算 + 全 PoSW 再計算 | O(n)、PoSW 込みで最も遅い |
| **fast** | full から PoSW の反復再計算のみ省略 (iterations の整合性は確認) | O(n)、PoSW 抜き |
| **audit** | 現状 full と同等 (将来: 決定的サンプリング余地) | O(n) |

署名済みチェックポイントは別レイヤの**時刻アンカリング**として連結検証する (チェーン検証の代替ではない)。詳細は [system-spec §6](../../docs/system-spec.md)。

### 三層保証バッジ (ADR-0020)

結果画面の最上部に、性質の異なる 3 つの保証を**分けて**表示します。導出は shared の `deriveAssurance` (verify-cli と同一実装)。

| チップ | 何を示すか |
|---|---|
| **整合性** | ハッシュチェーン・PoSW・スクリーンショットが改ざんされていないか |
| **時刻アンカー** | サーバ署名済みチェックポイントで時刻が裏付けられているか (root アンカー・アンカー密度を含む) |
| **著述性** | **常に advisory**。ピュアタイピングか否かと分析シグナル数の事実併記のみで、判定色は使わない |

入力は実証拠のみで、proof に記録された自己申告の `mode` は保証の導出に使いません (参考表示のみ)。

### 検証結果の判定 (`TrustCalculator`)

加減点スコアではなく **issue リスト**を組み立て、その最悪の severity から結果を決めます。

| severity | 例 |
|---|---|
| **error** → Failed | metadata 不正、ハッシュチェーン不正、スクリーンショットの改ざん、アンカー済み署名 cp が invalid、試験束縛の失敗 |
| **warning** → Partial | 未アンカー / アンカー密度が疎 (ADR-0016) / root 未サーバアンカー (ADR-0017)、非ピュアタイピング (ペースト・バルク挿入)、ソース不一致、画面共有のオプトアウト、スクリーンショット欠損 |
| (issue なし) → Verified | — |

### 分析レポート (ADR-0009)

検証 (valid) と**直交する advisory** として `AnalysisReportCard` に表示します。**判定ではありません** — 分析結果は `valid`・信頼バッジ・タブの状態に一切反映しません。

- 各シグナルは severity (`info` / `notice` / `review`) と要約に加え、**根拠となるイベント番号**を持ちます
- 根拠をクリックすると、そのイベント適用直後の状態へタイムラインがジャンプします (「シグナルを見る → 現場を検分」)
- 打鍵動態 (打鍵速度・キー押下間隔・ポーズなど) もここに advisory シグナルとして折り込まれます。**human / suspicious のような判定ゲージは持ちません** ([ADR-0023](../../docs/adr/0023-analysis-platform-not-judge.md) の非判定方針)
- シグナルの後に「分析の材料」を出します。打鍵の試料が足りているか、挿入された文字がどの入力の記録 (打鍵・補完・IME・貼り付けなど) と結び付くかの中立の数値で、シグナルが無いことと、見る材料が足りないことを読み分けるためのものです。「対応が取れない」は不正を意味しません (マウスでの補完の確定・音声入力・支援技術でも出ます)
- 分析ロジックは `@typedcode/shared` に置きます (verify 側に分析器を書かない)

### プロセス要約カード

shared の `summarizeProcess` (純関数) の結果を、カード列の先頭に**中立な記述**として表示します (疑いの表示ではありません)。初回実行・最長停止・最大書き直し・復帰直後のバースト・外部入力といった「見どころ」から、当該イベントへジャンプできます。

### 操作の記録カード

`typing-proof@2` の証明には、編集の原因 (打鍵・貼り付け・すべて置換など)、検索と置換 (何を何に置き換えたか・文字列の出どころ)、撮影の失敗、実行環境の確認が記録されます。このカードは、それを**中立な記述**として並べます (判定には影響しません)。値は検証 CLI の `--- Recorded operations ---` と同じです。

先頭の「答案の文字の由来」は、その記録から数えたものです。打鍵・IME・補完・記録の中からのコピー・外部・テンプレート・不明に分け、入れた文字の**累計**と、最後の答案に**残った**文字を並べます。

- 残りの合計は、答案の長さと同じです。合わなければ値を出さず、「数えられませんでした」と出します
- 元に戻す・やり直しで戻った文字と、動かしただけの文字は、由来をそのまま引き継ぎ、累計に足しません
- 記録の中からのコピーには、写した元の文字が外部だった数を「うち元が外部」として添えます
- エディタの中で切り取って貼り戻した文字は、コピーと同じ「記録の中からのコピー」に入ります。古い版のエディタが書き出した証明には切り取りの記録が無いので、外部に入ります。外部の文字数だけから、外の文章を使ったとは言えません
- 置換の文字列の一部だけが外部のときは、入った文字すべてを外部に数えます (上限)。整形などの編集コマンドで入った文字と、由来をたどれなかった文字は「不明」です

カード全体の言葉の使い分け:

- `typing-proof@1` とそれより前の証明では「この版では記録しない」と出します。記録が 0 件だったという意味ではありません
- 「記録なし」は記録する版で記録が無いこと、「不明」は記録したときに決められなかったことを表します。どちらも不正を意味しません
- ハッシュチェーンの検査を通らなかった証明では、記録の中身を出しません

### 署名チェックポイントの受領 (時刻アンカーのカード)

`typing-proof@2` の証明には、サーバの署名チェックポイントを受け取ったことが記録されます。受け取ったという記録は、その署名の発行より後にしか書けないので、イベントを「署名チェックポイント A の発行より後、B の発行より前」の区間に分けられます。「時刻アンカー」カードの中に、2 つの発行の間が長い区間から 5 件までと、区間の総数を出します (全件は検証 CLI の `--result-json`)。判定には影響しません。

- 言えるのは発行の前後だけです。その間に何をしていたか、なぜ間が空いたかは、この記録からは分かりません
- 対応する署名チェックポイントが証明に無い受領は、時刻の下界に数えず、件数を出します。不正を意味しません
- `typing-proof@1` とそれより前の証明では「この版では記録しない」と出します。「記録なし」は、記録する版で受領が無いことを表します
- ハッシュチェーンか署名チェックポイントの検査を通らなかった証明では、受領の中身を出しません

### 試験束縛カード (ADR-0006)

`proof.exam` を持つ証明は、root 束縛を Web Worker が検証します。「問題パッケージを読み込む」から `.tcexam` を取り込むと、出題者署名・packageHash・復号した問題内容ハッシュ・提出期間まで検証して当該タブを再検証します。

### チャート可視化

| チャート | 用途 |
|-------|---------|
| **IntegratedChart** | 時間軸上のタイピング速度・フォーカス状態・キーストローク |
| **TimelineChart** | アノテーション付きイベント分布 |
| **MouseChart** | マウス位置ヒートマップ |

チャートは以下に対応:
- ズーム / パン (chartjs-plugin-zoom)
- 撮影時刻にスクリーンショットをオーバーレイ (定期・離脱・編集画面に戻ったとき・手動を分けて表示)
- `ChartEventSelector` によるイベントフィルタ

## 対応形式

### 単一ファイル (JSON)

```json
{
  "version": "1.0.0",
  "typingProofHash": "sha256...",
  "typingProofData": {
    "finalContentHash": "...",
    "finalEventChainHash": "...",
    "metadata": { "isPureTyping": true }
  },
  "proof": {
    "events": [...],
    "finalHash": "..."
  },
  "fingerprint": { "hash": "...", "components": {...} },
  "checkpoints": [...]
}
```

### ZIP 形式

- `<name>_proof.json` — 証明本体 (タブ数ぶん。同名は `_proof_N.json`)
- `screenshots/` — スクリーンショット (JPEG)
- `screenshots/manifest.json` — ハッシュとメタデータ
- `README.md`, `README.ja.md` — 検証手順

## 検証結果

| 結果 | 説明 |
|--------|-------------|
| Verified | issue なし |
| Partial | warning のみ (ペースト/ドロップ・未アンカーなど。上の severity 表を参照) |
| Failed | error あり (チェーン整合性の破綻・改ざん検出など) |

## 検証エラー

| エラー | 説明 |
|-------|-------------|
| Sequence mismatch | イベント順序が不整合 |
| Timestamp violation | タイムスタンプが逆行 |
| Previous hash mismatch | チェーンの連結が破綻 |
| PoSW verification failed | PoSW 値が不正 |
| Hash mismatch | 計算ハッシュと記録ハッシュが不一致 |
| Signed checkpoint mismatch | 署名済みチェックポイントの連結ハッシュが不一致 |

## File System Access API

verify アプリは File System Access API によるフォルダ同期に対応します。

```typescript
// フォルダを選択して自動同期
const handle = await showDirectoryPicker();
// 変更時に自動で再検証
```

開発中のリアルタイム検証に便利です。

## 依存関係

版は各パッケージの `package.json` を参照してください (README には書き写しません)。

| パッケージ | 用途 |
|---------|---------|
| @typedcode/shared | コア型と検証ロジック |
| @typedcode/verifier | 検証の入口 (shared の仕様別の入口を包み、公式の信頼を明示的な値で渡す) |
| chart.js | チャート描画 |
| chartjs-plugin-annotation | チャートのアノテーション |
| chartjs-plugin-zoom | チャートのズーム/パン |
| diff | 差分計算 |
| highlight.js | シンタックスハイライト |
| jszip | ZIP の解凍 |
| vite | ビルドツール |

## 環境変数

実行時に読むものはありません。verify アプリは Workers API を含む外部サービスを一切呼びません (証明の検証はすべてクライアント側で完結します)。

ビルド時に読む公開値:

| 変数 | 意味 |
|---|---|
| `VITE_EDITOR_URL` | エディタの origin (末尾の `/` なし)。エディタへのリンクに埋め込む。未指定のビルドは production の `https://typedcode.dev`、dev は editor の dev サーバ。deploy.yml が環境ごとに渡す |
| `TYPEDCODE_TRUST_STAGING_KEYS` / `TYPEDCODE_TRUST_BETA_KEYS` | 上の「開発」を参照 |
