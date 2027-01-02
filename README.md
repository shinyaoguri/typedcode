# TypedCode

<img align="right" src="icon.png" alt="TypedCode Logo" height="150">

[![CI](https://img.shields.io/github/actions/workflow/status/shinyaoguri/typedcode/deploy.yml?branch=main&label=CI)](https://github.com/shinyaoguri/typedcode/actions/workflows/deploy.yml)
[![Live](https://img.shields.io/website?url=https%3A%2F%2Ftypedcode.dev&label=typedcode.dev)](https://typedcode.dev)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
![TypeScript](https://img.shields.io/badge/TypeScript-3178C6?logo=typescript&logoColor=white)
![Cloudflare Workers](https://img.shields.io/badge/Cloudflare%20Workers-F38020?logo=cloudflare&logoColor=white)
![Node](https://img.shields.io/badge/Node-%E2%89%A524-339933?logo=node.js&logoColor=white)

> **🚧 Work in Progress**
>
> このプロジェクトは活発に開発中です。破壊的変更・バグ・未完成の機能があり得ます。問題や提案があれば [Issue](https://github.com/shinyaoguri/typedcode/issues) でお知らせください。

[TypedCode](https://typedcode.dev) は、編集操作とキーストロークを SHA-256 ハッシュチェーンに記録する、改ざん耐性を備えた VSCode 風のコードエディタです。記録された編集列は改ざん耐性があり（署名チェックポイントがある場合は時刻アンカリングも付く）、エクスポート後の改変を検出できます。すべてブラウザ内で動作し、C / C++ は WebAssembly (Wasmer)、Python は WebAssembly (Pyodide)、JavaScript / TypeScript はブラウザ内で実行します。

主たる用途は、プログラミング試験・課題で**書いた過程を記録し、後から検証できるようにする**ことです。貼り付けや一括挿入は、止めるのではなく記録して検証結果に示します (貼り付けの記録があっても、改ざんが無ければ証明は有効です)。出題者が外からの貼り付けを禁止した試験だけは、エディタが受け付けません。AI の利用・書き写し・他人の支援を防ぐ仕組みではなく、誰が書いたかも証明しません ([防ぐもの / 防がないもの](#防ぐもの--防がないもの) 参照)。

**無料・無制限・サインアップ不要。ソースコードと打鍵内容はブラウザ外に出ません。**

**対応ブラウザ**: エディタで証明を記録できるのは Chromium 系のブラウザ (Chrome・Edge など) だけです。Safari と Firefox (と iOS のすべてのブラウザ) では「サポートされていないブラウザです」の画面で止まり、証明を記録しません。例外として、macOS の Safe Exam Browser (SEB) の中では開いて記録できます。C / C++ と Python の実行は、URL に `/seb` を付けた入口 (`/seb/casual` など) でだけ動きます。SEB での動作を自動テストで確かめているのは、SEB を名乗らせた WebKit までです。実機の SEB での通しの確認は残っています。検証アプリは他のブラウザでも開けますが、動作を保証するのは Chromium 系だけです (詳細は [packages/editor/README.md](packages/editor/README.md))。

TypedCode のサーバへ送られるのは、人間確認 (Cloudflare Turnstile) のトークンと、時刻アンカーのための**不透明なハッシュ・時刻・クライアント生成の識別子**だけです (セッション開始時の `sessionId` + フィンガープリントのハッシュ、署名チェックポイントのチェーン/コンテンツハッシュと時刻)。コード・キーストローク・個人情報は送信せず、証明の保管もしません ([ADR-0011 §5](docs/adr/0011-course-modes-and-path-routing.md))。ほかに、ページのアクセス解析に Cloudflare Web Analytics を使います (コードと操作の記録は含みません)。

## 防ぐもの / 防がないもの

TypedCode が暗号学的に保証するのは、記録された編集列が後から改変されていないことと、署名チェックポイントがある場合にその記録がサーバの署名した時刻に存在していたことです。「本人が自分の力で打った」ことは証明しません。同じ内容はエクスポート ZIP に同梱される README の「証明できること / 証明できないこと」にも書いてあり、根拠は [システム仕様 §8](docs/system-spec.md) にあります。

**防ぐもの**

- **記録後の改ざん**: エクスポート後に、記録イベントのハッシュ対象の値 (種別・時刻・入力内容・位置など) を書き換えると、SHA-256 ハッシュチェーンの検証で失敗する。表示用の説明文など、ハッシュ対象外のフィールドの書き換えは検出しない (範囲は [システム仕様 §8.1](docs/system-spec.md))
- **最終コードのすり替え**: エクスポートしたコードが記録された編集列の再生結果と一致しなければ、検証で失敗する
- **エディタへの貼り付け・ドロップ・一括挿入**: 打鍵とは別の種別で記録され、検証結果に現れる (読み手の判断材料であって、暗号的な保証ではない)
- **時刻の後付け** (署名チェックポイントがある場合): 署名された時点までの記録が、サーバの署名した時刻に存在していたことを示す。署名を後からまとめて取った記録には、疑いの警告 (post-hoc) が付く。署名が 1 つも無い記録に、時刻の裏付けは無い
- **事前の解答・別の問題へのすり替え** (試験モード): 解答のチェーンを、配布した問題と試験開始 (T0) 以降に暗号学的に束縛する

**防がないもの**

- **書き写し**: 手元の画面 (同じマシンの別ウィンドウなど) や別の端末に出した AI の出力・他人のコードを見ながら打ち直したものも、正しい証明になる。試験モードでも、試験時間内・同一マシンでの書き写しは防げない (監督者と後段の挙動分析が担う)
- **外部の支援**: AI・他人・資料の助けを借りていないこと
- **署名の無い記録の作り直し**: オフラインなどで署名が付かなかった記録は、いつ作られたかを示せない。初めから全部作り直されても見分けられない。採点者は、署名の無い証明を受理しない設定 (`verify-cli` の `--require-signed-checkpoints` など) を選べる
- **実時間をかけた自動入力**: 用意した台本を、人の速さに似せて正規のエディタへ流し込んだ記録は、署名も正しく付く。検出できるとは限らない
- **本人性**: 誰が打ったか。フィンガープリントは環境の識別であって個人の識別ではない (試験では提出先の LMS が担う)
- **人間が打ったこと**: スクリプトで合成・注入したイベントも同じく正しい証明になる。Turnstile の人間確認と打鍵パターンの分析は読み手の判断材料であって、暗号的な保証ではない
- **コードの品質・正しさ**

## 主な機能

- **改ざん耐性のある証明**: SHA-256 ハッシュチェーン。試験のタブと以前の形式で始めたタブは、Proof of Sequential Work (PoSW) も計算する ([ADR-0068](docs/adr/0068-threat-model-and-drop-posw.md) で新しい形式から外した)
- **時刻アンカリング**: サーバが署名したチェックポイント (ECDSA-P256) で、記録をサーバの時刻に結びつける。**セッション開始トークン** (ADR-0017) を取れたときは、記録の始まりがその発行より前ではないことも示せる。通信できたときだけ付き、どちらも付かなかった記録は、検証結果の時刻アンカーが「未アンカー」になる
- **人間認証**: Cloudflare Turnstile。セッション開始時は ECDSA 署名のセッション開始トークン (ADR-0017)、エクスポート前は Turnstile の検証結果を署名せずに記録 (#415)
- **網羅的なイベント追跡**: コンテンツ変更・キーストローク・マウス・フォーカス・可視性・ペースト/ドロップ検出・テンプレート注入・セッション復旧などを記録 (一覧は [`events.ts`](packages/shared/src/types/events.ts))
- **マルチタブ**: 複数ファイルを同時に編集し、タブ切替も追跡
- **スクリーンショット**: 定期撮影と、離脱したとき・編集画面に戻ったときの撮影、ハッシュ検証付き
- **ブラウザ内実行**: C / C++ は Wasmer SDK、Python は Pyodide (どちらも WebAssembly)、JavaScript / TypeScript はブラウザ内で実行
- **エクスポート形式**: 証明 JSON・ソースコード・スクリーンショット・検証手順を含む ZIP アーカイブ
- **日英バイリンガル UI**

## パッケージ構成

| パッケージ | 説明 |
|---------|-------------|
| [@typedcode/editor](packages/editor/) | Monaco ベースのエディタ。キーストローク追跡とコード実行を担当 |
| [@typedcode/author](packages/author/) | 作問画面 (`/author`)。教材フォルダの編集・一括検証・配布物の書き出し |
| [@typedcode/verify](packages/verify/) | Web ベースの証明検証アプリ |
| [@typedcode/verify-cli](packages/verify-cli/) | CLI 検証ツール (Node.js ≥24) |
| [@typedcode/shared](packages/shared/) | コアライブラリ: TypingProof / Fingerprint / 検証 / 型定義 |
| [@typedcode/workers](packages/workers/) | Cloudflare Workers API (Turnstile 連携・チェックポイント署名) |
| [@typedcode/e2e](packages/e2e/) | Playwright E2E テスト (実エディタで証明を生成し verify-cli で round-trip 検証) |
| [@typedcode/code-runtime](packages/code-runtime/) | 内部ライブラリ: ブラウザ内のコード実行 (実行器・ターミナル。editor と author が共有) |
| [@typedcode/app-ui](packages/app-ui/) | 内部ライブラリ: 共有 UI と共通 CSS (editor と author が共有。verify は画面部品だけを使う) |
| [@typedcode/structure-history](packages/structure-history/) | 試作: C の構造の変化と実行の時系列を記録から取り出す (アプリには組み込んでいない) |

## ライブデモ

安定版 (正式版) と beta 版の 2 つを公開しています。**授業や試験の提出物は、安定版で作ってください**。

| | 安定版 | beta 版 |
|---|---|---|
| エディタ | [https://typedcode.dev](https://typedcode.dev) | [https://beta.typedcode.dev](https://beta.typedcode.dev) |
| 検証アプリ | [https://typedcode.dev/verify/](https://typedcode.dev/verify/) | [https://verify-beta.typedcode.dev](https://verify-beta.typedcode.dev) |
| 作問画面 | [https://typedcode.dev/author](https://typedcode.dev/author) | [https://author-beta.typedcode.dev](https://author-beta.typedcode.dev) |
| 更新 | 2 月と 8 月。そのほかの月は、緊急の修正だけ | 動作を確認した変更を、週 1 回を目安に |
| 用途 | 授業・試験・提出物の検証 | 次の正式版を先に試す |

beta 版を使うときの注意:

- beta 版の画面の上には「BETA」の印と、安定版へのリンクがいつも出ている
- **保存データは安定版と別**: 書きかけのコードも設定も、安定版と beta 版の間では引き継がれない
- **beta 版で作った証明は、[beta 版の検証アプリ](https://verify-beta.typedcode.dev)で検証する**: 次の正式版が出るまで、安定版の検証アプリでは検証できない。正式版が出た後も、安定版の検証アプリは beta 版の時刻署名を時刻の証拠に数えない

安定版の検証アプリと作問画面は、エディタと同じ origin の `/verify` と `/author` で開きます。beta 版の 3 つのアプリは、それぞれ別の origin です。安定版も次の正式版 (`v2027.2.0`。#857 / #858) で同じように分かれ、`/verify` と `/author` は `https://verify.typedcode.dev` と `https://author.typedcode.dev` へ転送されます。上の表のリンクは、その後もそのまま使えます (作問画面は origin が変わるので、教材フォルダは新しい origin で開き直す)。

## クイックスタート

### 1. 依存関係をインストール

```bash
npm install
```

### 2. 環境セットアップ

詳細手順とチェックリストは [docs/setup.md](docs/setup.md) を参照。**動作確認は doctor で**:

```bash
npm run doctor          # ローカル設定をチェック
npm run doctor -- --cf  # Cloudflare 側 (KV / wrangler 認証) も検証
```

未設定のものは「**何を、どこに、どう書くか**」が出力されるので、それに沿って 1 つずつ潰していきます。

### 3. 開発サーバを起動

```bash
# 全パッケージを同時起動 (editor + verify + author + workers)
npm run dev

# 個別起動
npm run dev:editor    # http://localhost:5173
npm run dev:verify    # http://localhost:5174 (editor の /verify はここへリダイレクト)
npm run dev:author    # http://localhost:5175 (editor の /author はここへリダイレクト)
npm run dev:workers   # http://localhost:8787
```

## ビルド

```bash
# 全パッケージ
npm run build

# 個別ビルド
npm run build:editor
npm run build:verify
npm run build:author
npm run build:verify-cli
```

## 公開

エディタ・検証アプリ・作問画面・Workers は、アプリと環境 (dev / beta / production) の組ごとに別々に公開し、別々に戻せます。1 つを公開しても、他のアプリの配信は変わりません。手順は [CONTRIBUTING.md](CONTRIBUTING.md) の「リリース」と「本番を戻す」、分けた理由は [ADR-0052](docs/adr/0052-independent-app-packages-and-deployments.md) にあります。

## テスト

ユニットテストは shared / editor / author / code-runtime / app-ui / verify / verify-cli / workers にあります (Vitest)。CI は `test:coverage` を持つ**全ワークスペース**をカバレッジ付きで回し (各パッケージのカバレッジの床を下回ると失敗)、さらに別 job で E2E (Playwright) を実行します。どちらもデプロイのゲートです。テストの方針は [ADR-0034](docs/adr/0034-replace-manual-verification-with-automated-tests.md) と [CONTRIBUTING.md](CONTRIBUTING.md) の「完了の定義」を参照。

```bash
# CI と同じ検査を 1 コマンドで (typecheck → lint → カバレッジ付きユニットテスト → build・dry-run → E2E)
npm run check
npm run check:fast   # E2E (と test:build) を除く

# CI と同じユニットテスト一式 (カバレッジ付き)
npm run test:coverage

# 個別実行 / カバレッジ
npm run test:run -w @typedcode/shared
npm run test:coverage -w @typedcode/shared

# E2E (編集 → export → verify-cli の round-trip)
npm run test -w @typedcode/e2e
```

## アーキテクチャ

### 動作の流れ

1. **イベント記録**: ユーザー操作 (キーストローク・カーソル移動・ペーストなど) を型付きイベントとして捕捉
2. **ハッシュチェーン**: 各イベントを SHA-256 でハッシュ化し、前イベントのハッシュへ連結
3. **PoSW 計算**: Web Worker で各イベントごとに反復ハッシュ計算 (UI ブロックなし)。反復数は proof の形式で決まり、ファイルからは読まない: 新しいタブの既定 `typing-proof@2` は PoSW を計算しない。以前のタブの続きが使う legacy 1.2.0 は 10,000 (`POSW_ITERATIONS`)
4. **時刻アンカリング**: チェックポイントを Workers で署名 (ECDSA-P256) し、サーバ時刻を結びつける
5. **人間認証**: ファイル作成時とエクスポート前に Turnstile で人間確認 (試験では、作成時の分を試験開始の画面を出している間に先に取る)
6. **エクスポート**: 全イベント履歴・ハッシュチェーン・フィンガープリント・スクリーンショットを含む証明ファイルを出力
7. **検証**: チェーン整合性・タイムスタンプ・PoSW (持つ形式だけ)・署名済みチェックポイントを独立に検証

### イベントタイプ

カテゴリ分けされた union 型として定義されています。一覧と分類は [`packages/shared/src/types/events.ts`](packages/shared/src/types/events.ts)、許可/禁止の方針は [docs/adr/0005-input-type-policy.md](docs/adr/0005-input-type-policy.md) を参照してください。

### エクスポートファイル形式 (ZIP)

左のダウンロードボタン (試験では問題パネルの「ログをダウンロード」) で、開いている全タブを 1 つの ZIP に書き出します。ZIP 名はタブが 1 つなら `{filename}_TC{timestamp}.zip`、2 つ以上なら `ALL_TC{timestamp}.zip` で、以下を含みます (タブごとのファイルはタブの数だけ入ります):

- `{filename}.{ext}` — ソースコード
- `{filename}_proof.json` — 証明 JSON (下記構造)
- `{filename}_problem.md` — 問題文 (授業・課題で問題を読み込んだタブだけ。配布ファイルの問題文の写しで、証明の対象外。番号は証明 JSON と同じ)
- `screenshots/` — 撮影された画面 (JPEG)。この ZIP の証明のどれかが撮影を記録した画像だけで、削除したファイルだけが記録した画像は入らない
- `screenshots/manifest.json` — スクリーンショットのハッシュとメタデータ
- `README.md` — 検証手順 (英語)
- `README.ja.md` — 検証手順 (日本語)
- `tab-switches.json` — タブ間の切替の記録 (切替が 1 件以上あるときのみ。ハッシュ鎖の外の監査用情報)

**証明 JSON の形式**は proof ごとに決まります。新しいタブは、試験も含めて `typing-proof@2` です。以前の形式 (legacy 1.2.0) で記録を始めたタブはその形式のまま続くので、移行中は 1 つの ZIP に違う形式が混ざることがあります。検証器 (Web / CLI) は proof ごとに形式を見分けて検証します。式と項目の正本は [システム仕様 §4.11・§4.12・§5.3](docs/system-spec.md)。

`typing-proof@2` (`kind` と `specVersion` を持つ。言語の決定と変更を `languageSet` イベントとしてチェーンに記録する):
```json
{
  "kind": "typing-proof",
  "specVersion": 2,
  "mode": "casual",
  "language": "c",
  "typingProofHash": "sha256...",
  "typingProofData": { "initialEventChainHash": "...", "finalEventChainHash": "...", "finalContentHash": "...", "fingerprintHash": "...", "nonce": "...", "metadata": {...} },
  "proof": { "events": [...], "finalHash": "..." },
  "fingerprint": { "hash": "...", "components": {...} },
  "metadata": { "userAgent": "...", "timestamp": "...", "isPureTyping": true },
  "checkpoints": [...],
  "sessionStartToken": { "payload": { "kind": "session-token", ... }, "signature": "...", "keyId": "..." },
  "content": "..."
}
```

試験の proof は `sessionStartToken` の代わりに、配布した問題パッケージと試験開始への束縛を表す `exam` を持ちます (legacy 1.2.0 も同じ)。

legacy 1.2.0:
```json
{
  "version": "1.2.0",
  "typingProofHash": "sha256...",
  "typingProofData": { "finalContentHash": "...", "deviceId": "...", "metadata": {...} },
  "proof": { "events": [...], "finalHash": "..." },
  "fingerprint": { "hash": "...", "components": {...} },
  "metadata": { "userAgent": "...", "timestamp": "...", "isPureTyping": true },
  "checkpoints": [...],
  "sessionStartToken": { "payload": {...}, "signature": "...", "keyId": "..." },
  "rootAnchored": true
}
```

> 試験の問題パッケージ (`.tcexam`) も作問画面の既定の出力は新しい形式 `exam-package@2` で、エディタは従来の形式の `.tcexam` を開かず「作問画面で書き出し直す」と表示します。
>
> legacy 1.2.0 の `sessionStartToken` / `rootAnchored` は ADR-0017 (casual/class の root サーバアンカー) で加わった任意フィールド。session/start が成功したときのみ付き、無くても (オフラインなど) 検証は通る。
>
> 検証できる legacy の版は 1.2.0 だけです。beta 版にだけ出た `typing-proof@1` の証明も、対応していない版として受理しません。1.0.0 と 1.1.0 の証明は、当時の規則で検証したと言える検証器が無いので、対応していない版として受理しません (改ざんとは表示しません)。検証できる版の一覧は [システム仕様 §6.5](docs/system-spec.md) にあります。

## 技術スタック

| レイヤー | 技術 |
|-------|------------|
| エディタ | Monaco Editor, xterm.js |
| 実行環境 | Wasmer SDK (C / C++)、Pyodide (Python)。どちらも WebAssembly |
| 検証 UI | Chart.js, Highlight.js |
| ビルド | Vite 8, TypeScript 7 |
| Workers | Cloudflare Workers, Wrangler |
| テスト・品質 | Vitest (ユニット)、Playwright (E2E)、Biome (lint / format) |

## 関連ドキュメント

- [docs/system-spec.md](docs/system-spec.md) — システム仕様書 (詳細)
- [docs/c-class-guide.md](docs/c-class-guide.md) — C の授業の前の準備、一斉に使うときの見込み、限度、障害のときの行動 (教員向け)
- [docs/seb-macos-guide.md](docs/seb-macos-guide.md) — macOS の Safe Exam Browser で試験を行うときの設定、当日の流れ、制約 (教員向け)
- [docs/c-native-environment.md](docs/c-native-environment.md) — C の授業を macOS の Apple clang で補う手順と、TypedCode との環境差の表
- [AGENTS.md](AGENTS.md) — プロジェクト概要と、AI エージェントと人間に共通する規約の正本 (Claude Code は [CLAUDE.md](CLAUDE.md) から読み込む)

## ライセンス

MIT License
