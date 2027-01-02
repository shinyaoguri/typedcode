# TypedCode システム仕様書

編集の全過程を改ざん耐性のある形で記録し、その記録が後から改変されていないことを第三者が検証できるシステムの設計仕様。検証できる主張は §1 の三層に分かれ、「人間が打鍵で書いた」ことの証明ではない。

このドキュメントは、署名済みチェックポイント (Phase 1〜5) と**試験モード** (ADR-0006〜0011) 統合後の最新状態を反映する。試験を含む動作モード (casual/class/assignment/exam) は URL パスで分岐する (ADR-0011)。

---

## 1. システム目的

TypedCode は、ブラウザ上のコードエディタにおける編集操作 (キーストローク、貼り付け、選択、削除など) を **逐次** ハッシュチェーンに記録し、その記録を後から **暗号学的に検証可能** にすることを目的とする。外部の検証者が再現可能な手順で確認できる主張は、強度の異なる**三層** (ADR-0020) に分かれる:

- **整合性 (決定的)**: この編集列はこのエディタ内でこの順序で記録され、エクスポート後 1 bit も改変されていない
- **時刻アンカー (決定的)**: 記録はサーバ署名された時間窓の中に存在した (試験は T0 束縛が regime を担う)
- **著述性 (advisory)**: 打鍵列が転写でなく著述に見えるか — **確率的な参考情報であり「人間が書いた」ことの証明ではない** (分析層 = ADR-0009 と読み手の判断に委ねる)

「人間がキー打鍵で順番に入力した」という素朴な一文は上記三層の合成であり、検証 UI / CLI はこれを 1 つの PASS/FAIL に圧縮せず三層で併記する (overclaim の構造的抑止)。

### 想定ユースケース
- 学習目的: タイピング演習・コーディング試験
- 教育目的: コーディング能力の客観的記録
- 採用試験: ライブコーディング課題の事後検証
- AI 生成物との分別の**補助**: 一括生成・貼り付けでないことの根拠提示 (書き写しは区別できない — §8.3)
- **試験モード** (ADR-0006〜0011): 大学試験で生成 AI / 自動入力の不正を抑止する。封印された問題を監督コードで解錠し、解答チェーンを「その問題・試験開始 (T0) 以降」に暗号学的に束縛する。ローカル完結・サーバ非依存・匿名で、本人性は外部 (Moodle 提出) が担う。試験は動作モードの 1 つ (`/exam`) で、モードは URL パスで確定する (ADR-0011)。監督コードは試験ごとに省ける (ADR-1624。省いた試験では、試験開始以降に束縛されない)。詳細は後述「試験モード」節。

### スコープ外
- 思考内容の証明 (内容のロジック品質や正しさは扱わない)
- 「人間 X が打鍵した」という個人同定 (キーストロークパターンは収集するが個人特定の証明はしない)
- 完全な不正防止 (後述の限界節を参照)

---

## 2. 脅威モデル

### 想定攻撃者
- 出力された proof ファイルを編集して、不正な記録を「正しい」と見せかけたい
- LLM/別エディタで書いたコードを、あたかも自分が打鍵したかのように proof を捏造したい
- 過去の他人の proof を流用したい
- Workers 署名サーバが将来停止した後に proof を改ざんしたい
- **(試験モード)** 試験開始 (T0) 前に問題を読んで事前 solve したい / 配布と異なる別問題の解答をすり替えたい / 過去回・他人の試験 proof を流用したい / 提出後に改ざんしたい

### 想定信頼境界
| 構成要素 | 信頼度 |
|----------|--------|
| 録画時のクライアント (ブラウザ実行コード) | 半信頼 (ユーザは自分の DevTools を操作可能、コードは公開) |
| Cloudflare Workers (`/api/checkpoint/sign`) | 信頼 (秘密鍵が安全に管理されている前提) |
| Cloudflare KV | 高信頼 (eventual consistent を許容) |
| 公開鍵レジストリ (`registry.ts`) | 信頼 (git 履歴で追跡、PR レビュー) |
| 検証者 (verify ページ / verify-cli) | 自由 (誰でも実行可能、決定的な検証ロジック) |
| **(試験モード)** 出題者鍵レジストリ (`examAuthorityKeys/registry.ts`) | 信頼 (問題パッケージ署名鍵。cp 署名鍵とは別系統。git 永続管理) |
| **(試験モード)** 試験監督 (proctor) | 信頼 (唯一の真の air gap。同一マシン・窓内の不正の最終防衛線。T0 に監督コードを口頭/板書で解禁。監督コードなしの試験では、配った場所の公開の時刻を守る人) |
| **(試験モード)** Moodle 提出 | 信頼 (本人性と提出時刻の上限を外側で担う。TypedCode は本人同定をしない) |

### 守れる性質
- 過去に発行された proof の **後追い改ざん検出** (本仕様の主目的)
- 改ざんされた proof は決定的検証ロジックで検出可能
- 編集セッション中のサーバ署名取得時刻による **時刻アンカリング**

### 守れない性質 (限界)
- リアルタイムに正規システムを使って自動入力ボット等で proof を **生成中に** 改ざんすること (下の表の 4 行目・評価シナリオの S1。本仕様の対象外、別途 Turnstile / 人間性検証 / タイピングパターン分析が補完する)
- 検証者が公開鍵を入手できない/Workers が永久停止した状況での本仕様内検証 (鍵バンドル運用で緩和)

### 相手がすることと、経路ごとの守り方

試験の経路は、Chrome と Safe Exam Browser (SEB。macOS。[ADR-0064](adr/0064-seb-mode-with-config-key-attestation.md)) の 2 つに分かれ、守り方が違う。根拠は [ADR-0068](adr/0068-threat-model-and-drop-posw.md) の決定 1。

「防ぐ」は、その行為ができないか、検証が必ず落ちることを指す。「残る」は、行為はできるが記録に残り、人が確かめられることを指す。どの行も、クライアントを改造していない場合の話で、改造した場合は 9 行目が上書きする。

| # | 相手がすること | Chrome の経路 | SEB の経路 | 保証しないこと |
|---|---|---|---|---|
| 1 | 出来上がった proof を書き換える | 防ぐ (ハッシュチェーン・最終 hash・内容の再生・署名) | 同じ | 署名の無い proof を、初めから全部作り直すこと |
| 2 | 後から履歴を作り、署名を付けずに出す | 残る (時刻の裏付けが `unanchored`。採点者は受理要件で落とせる) | 同じ | 署名の無い proof がいつ作られたか |
| 3 | 後から履歴を作り、時間を水増しして署名も取る | 残る (署名の時刻はサーバが付けるので、申告した時刻とずれる。疎な署名・後付けの所見) | 同じ | 実時間をかけて署名を取り続けた場合 (4 行目になる) |
| 4 | 用意した台本を、実時間で自動入力する | **検出できるとは限らない** (`isTrusted`・`webdriver`・打鍵の統計の所見だけ) | 抑える (SEB がほかのアプリを封じる) | OS や USB 機器からの入力。§8.2 の上限 |
| 5 | 外部の文字列を貼る・落とす | 残る (外部入力。検索・置換の欄を通した分は下の注) | 同じ | 貼った文字列の出どころ |
| 6 | 補完や拡張機能の AI に書かせる | 一部残る (複数行の挿入と、打鍵の裏付けの無い文字の割合) | 抑える (拡張機能が無い) | 短く分けた挿入を、AI によるものと断定すること |
| 7 | ほかの画面や窓を見る | 残る (フォーカス・画面共有・撮影) | 抑える (SEB が切り替えを封じる) | 撮影と撮影の間、共有していない画面 |
| 8 | 別の端末の AI や他人を見て、手で打つ | **検出できない** | **検出できない** | 監督が受け持つ |
| 9 | editor を改造する、記録を偽る | **検出できるとは限らない** (署名の時刻だけは偽れない) | **検出できるとは限らない** | 環境・フォーカス・撮影の記録が本物であること |
| 10 | SEB の指定があるのに、SEB の外で受ける | — | 残る (外で開いた記録。SEB の記録が無い。下の注) | 9 行目と組み合わせた場合。Config Key は `.seb` から計算できるので、`.seb` を持つ人は SEB の外でも正しいハッシュを作れる |

**注 (仕様ごとに違うもの)**: 5 行目のうち、置換の欄への貼り付けは、legacy 1.2.0 (切り替えより前のタブ) では貼った時点で外部入力として残る (置換を実行しなくても残る)。検索・置換の欄はタブで共有なので、別のタブで貼った文字列で置換したときは、置換したタブに、その編集より前に外部入力として残る (#1195)。置換でコードに入った編集のほうは、原因が記録に無く、ほかの編集と区別できない。検索の欄への貼り付けは記録しない。既定の typing-proof@2 のタブでは、検索と置換そのものが残り、外部から貼った文字列での置換が外部入力になる (§4.12 の「editor の記録」。#1143)。10 行目の、配布物の SEB の指定・SEB の記録・SEB の外で開いた記録は typing-proof@2 にだけある ([ADR-0069](adr/0069-typing-proof-v2-contents-and-rollout.md))。検証器の照合と受理要件 (`--require-seb`) はある (#1053。§6.4)。SEB の外で開いた記録 (`sebAbsent`) は editor が作り (#1054。§4.12 の「editor の SEB モード」)、SEB の中で受けた記録 (`sebAttestation`) は workers が署名して editor が記録する (#1052。§4.12 の「SEB の中で受けた記録の手順」)。

### 評価シナリオ

「実時間の自動入力」と「時間を水増しした事後生成」は、正しい結果も効く手段も違う。2 つを混ぜずに評価し、片方の結果をもう片方の根拠にしない (ADR-0068 の決定 2)。

| | S1: 実時間の自動入力 | S2: 時間を水増しした事後生成 |
|---|---|---|
| 内容 | 台本を人の速さに似せて、正規の editor に流す。署名は正しく取れる | 履歴を短い時間でまとめて作り、長い時間がかかったように時刻を書く |
| 正しい結果 | 整合性は `proven`、時刻は `anchored` になってよい。所見が出るかは手口による | 署名の時刻と申告のずれ、疎な署名、`unanchored` のどれかが出る |
| 検出できない条件 | ブラウザの外からの入力で、間隔にも揺らぎがある | 実時間をかけて署名を取った (S1 と同じになる) |
| 効く手段 | SEB・監督・入力の由来の記録 | 署名チェックポイント (§4.6)・受領の記録 (`typing-proof@2` だけ。§4.12) |

合成したデータやユニットテストの成功を、実際の AI 利用の検出率として書かない。検出率を言うには、条件と件数を書いた実測が要る ([analysis-eval-protocol.md](analysis-eval-protocol.md))。

---

## 3. システム構成

6 パッケージで構成される npm workspaces モノレポ。

| Package | 役割 |
|---------|------|
| `@typedcode/shared` | 型定義、ハッシュチェーン、PoSW、署名検証、共通ユーティリティ。ブラウザ/Node 両方で動く |
| `@typedcode/editor` | Monaco エディタ + 録画ロジック + エクスポート機能 (Vite, ブラウザ) |
| `@typedcode/author` | 作問画面 `/author` (Vite, ブラウザ)。教材フォルダの編集・一括検証・`.tcexam` / `.tcclass` の書き出し |
| `@typedcode/verify` | proof 検証 UI (Vite, ブラウザ) |
| `@typedcode/verify-cli` | proof 検証 CLI (Node ≥24) |
| `@typedcode/workers` | Cloudflare Workers (Turnstile + 署名チェックポイント + 検証 endpoint) |
| `@typedcode/e2e` | Playwright E2E (編集→export→verify-cli / verify Web の round-trip)。CI の deploy ゲート。配布物ではない |

### データの流れ (概要)
```
[editor] ─ recordEvent ─→ HashChain → PoSW → Checkpoint
              │
              ├──→ SignedCheckpointService ──→ POST /api/checkpoint/sign
              │                                       ↓
              │                            [Workers] ECDSA-P256 sign + KV firstSeenAt
              │                                       ↓
              │←──────── envelope (payload + signature + keyId) ───
              │
              ↓ exportProof()
       [proof.zip] = *_proof.json (タブ数) + screenshots + README (+ tab-switches.json)

[verify] ←─ load ─ [proof.zip]
       │
       ├ Phase 1: metadata (typingProofHash, fingerprint, event metadata)
       ├ Phase 2: hash chain integrity (sequence, timestamp, prevHash, hash recompute)
       ├ Phase 3: content replay
       ├ Phase 4: PoSW recompute (full mode only)
       ├ Phase 5: signed checkpoint signature & chain
       └ Phase 6: temporal anchoring analysis
```

---

## 4. 記録フェーズ

### 4.1. イベント (Event) の収集

エディタ上の操作はすべて「イベント」として記録される。30 種類のイベントタイプがある (うち `languageSet` は新形式の proof だけ。仕様ごとに許す型は `packages/shared/src/specs/eventTypes.ts` の定数 `LEGACY_1_2_0_EVENT_TYPES` / `TYPING_PROOF_V2_EVENT_TYPES`):

**カテゴリ別**:
- **コンテンツ変更**: `contentChange`, `contentSnapshot`, `externalInput`, `templateInjection`
- **カーソル/選択**: `cursorPositionChange`, `selectionChange`
- **キー入力**: `keyDown`, `keyUp`, `mousePositionChange`
- **ウィンドウ**: `focusChange`, `visibilityChange`, `windowResize`, `fullscreenChange` (試験モードのフルスクリーン状態。ADR-0008)
- **システム**: `editorInitialized`, `networkStatusChange`
- **試験**: `examOpened` (試験モードで封印問題を開封した瞬間 = T0 を記録。`#1` として記録される可読な監査印。権威ある束縛は root + `proof.exam`。ADR-0006)
- **環境/自動化**: `environmentProbe` (起動時ワンショット。typing-proof@2 のタブでは、再開・タブへの復帰でも確かめ直して記録する = §4.12。`navigator.webdriver` と自動化グローバル痕跡。ADR-0007 / ADR-0009 の automation 分析器が全件を見る。加えて **editor-assist 宣言** `editorAssist` = Monaco 支援機能 (補完/スニペット/括弧自動閉じ/inlineSuggest 等) の解決済み実効状態を `editor-assist/2` スキーマで宣言する。取得不可は null。`/1` との違いは、`suggestOnInvoke` (呼び出したときに候補を出すか)・`autoClosingComments`・`autoIndent` が加わったことと、`wordBasedSuggestions` に値が入ること (`/1` では常に null)。`/1` の `quickSuggestions` は、Monaco 0.57 の既定 (インライン補完を出している間だけ切る) を誤って `false` と書いた時期がある。ADR-0019・#1323)
- **認証**: `humanAttestation`, `preExportAttestation`, `termsAccepted`
- **振り返り**: `reflectionNote` (提出前セルフレビューで学生が任意に書く振り返り。チェーンに焼かれ改ざん検出つき。空文字は記録しない。ADR-0022)
- **実行**: `codeExecution` (ADR-0021: `phase:'start'` と `phase:'result'` の 2 イベント。result は outcome (success/failure/error/aborted/timeout。timeout は #290 / ADR-0041 で追加)・exitCode・elapsedMs を持ち「失敗→修正→成功」のデバッグサイクルを導出可能にする。旧 proof の data 無しは start 相当。自由利用で C の複数のソースをまとめた実行 (#713 / ADR-0066) は、入口のタブの proof にだけ記録し、start に sandbox に置いたファイルの全部 `sources` (入口が先頭) を持つ。各要素は名前 `path` と、そのファイルのタブの proof のチェーンの根 `chainRoot` (= その proof の `typingProofData.initialEventChainHash`。得られないときは省く) で、ZIP の中で根が一致する proof と対になるソース (#293 の照合) を引けば、export が重名に `_1` を付けても 1 つのプログラムだったファイルが決まる。加算的な欄で、単一ファイルの実行には無い。p5.js のスケッチ (#1295 / ADR-0706。`language` は `p5js`) は自分では終わらないので、`success` は無く、停止・再実行・閉じる・言語の変更は `aborted`、捕まえていない例外と Promise の拒否は `failure`、起動の失敗と出力の上限は `error`。フレームごとの記録は無く、動いている間にページを閉じると start だけが残る。形式は変わらない。C のコマンド行 (#1619 / ADR-1619) で動かした `./main` も同じ start / result で、作ったときの入口のソースのタブに記録し、作るのに使ったソースが 2 つ以上なら start に `sources` を持つ。`gcc` は、失敗・停止のときだけ start / result を持ち、使うソースが 2 つ以上なら start に `sources` を持つ。実行ボタンが打つ行 (#1628 / ADR-1628) も同じ), `terminalInput` (ターミナルに打った 1 行。実行中のプログラムへの入力と、C のコマンド行に打ったコマンドで、どちらも表示中のタブに記録する。実行ボタンが打った行は記録しない)
- **キャプチャ**: `screenshotCapture`, `screenShareStart`, `screenShareStop`, `screenShareOptOut`
- **セッション**: `sessionResumed`, `copyOperation` (エディタの中のコピーと切り取り。`data` はクリップボードに入った文字列で、改行だけは本文のものにそろえる。選択が無いときの行のコピーは末尾の改行まで、複数カーソルは改行でつないだもの。切り取りは、本文から消す `contentChange` より前に記録する。検索・置換の窓の入力欄とエディタの外でのコピー、空のコピーは記録しない。#1210。それより前の editor が書いた proof では `data` が空で、切り取りの記録が無い)
- **言語 (新形式だけ)**: `languageSet` (言語の決定・変更。#731、§4.11。legacy 1.2.0 の proof には現れず、仕様別の入口は持つ 1.2.0 の proof を構造不正にする)

各イベントは `EventHashData` 構造で表現される:
```typescript
interface EventHashData {
  sequence: number;        // 連続インデックス (0, 1, 2, ...)
  timestamp: number;       // performance.now() ベースの相対 ms
  type: EventType;         // 上記 30 種類
  inputType: InputType | null;  // contentChange 系の詳細 (insertText, deleteContentBackward など 26 種)
  data: string | object | null; // type 別の本体
  rangeOffset: number | null;
  rangeLength: number | null;
  range: TextRange | null;
  previousHash: string | null;  // 直前イベントのハッシュ (チェーンの肝)
  posw: PoSWData;          // Proof of Sequential Work (後述)
}
```

加えて `StoredEvent` には UI 表示用のメタ情報 (`description`, `selectedText` 等) が含まれるが、**ハッシュ計算には使わない**。

**`contentChange` の `inputType` の付け方 (editor 側、#720)**: Monaco の変更イベントは入力の出自を持たないので、editor の `OperationDetector` が範囲と文字列から推定する。composition 系 (`insertCompositionText` / `insertFromComposition` / `deleteCompositionText`) は、Monaco の `onDidCompositionStart` / `onDidCompositionEnd` の間 (と end の直後の 1 件) に、composition の領域 (開始時の選択範囲から、対応した編集ごとに伸縮する offset の範囲) と交差または接する編集にだけ付ける (`tracking/compositionCorrelation.ts` + `CompositionTracker.ts`)。改行を含む編集は composition 中でも通常の分類にし、真正な composition には長さの上限を置かない。文字種 (CJK を含むか) では推定しない: composition に対応しない複数文字・単一行の挿入は文字種によらず `insertReplacementText` になり、§7.1 の一括挿入の評価に掛かる (#720 以前は CJK を 1 文字でも含むと `insertFromComposition` になり、長い直接挿入が評価を素通りした)。検証側は `inputType` をそのまま読み、旧 proof の `insertFromComposition` を文字種で読み直さない。記録形式と `PROOF_FORMAT_VERSION` は変えていない。

残る限界 (#720): composition 中に領域へ接する位置に入る直接の編集は composition に帰属する。main world のスクリプトは composition の開始を偽装できる (1 文字ずつ打鍵を偽装するのと同格)。手製 proof は任意のラベルを書ける (ラベルは自己申告)。IME のユーザー辞書や音声入力 (composition として届く場合) による長文の確定は正規の composition として扱う。出自が分からない編集を独立した値として記録するかは #721 で決める。

### 4.2. 初期ハッシュ (ルート) の構築

セッション開始時に **fingerprint** からチェーンルートを生成する。

**Fingerprint** ([Fingerprint.ts]): ブラウザ環境を表すコンポーネント集約 (userAgent, screen, timezone, webgl の unmasked vendor / renderer, ...) を JSON 化して SHA-256 ハッシュ。集める 13 キーとそれぞれの理由は ADR-0044。canvas と fonts は 2026-11 から集めない (旧 proof には入っており、検証器は特定のキーを要求しないのでそのまま検証できる)。決定的にユーザ環境を表す 64-hex 文字列。

**初期チェーンハッシュ生成**:
```typescript
nonce = crypto.getRandomValues(32 bytes) → 64-hex
initialEventChainHash = SHA256(fingerprintHash + nonce)
```

このルートが events[0].previousHash に入る。**nonce は proof ファイルに保存される** (再検証で必要)。

**意義**:
- 同じ環境でも nonce が違えばルートが異なる → セッションごとに一意
- nonce + fingerprint の両方が proof に含まれ、検証時に「fingerprint → ルート」を再構成して照合 → **fingerprint 改ざん検出**
- 異なる proof からのイベント流用も nonce が違うので検出される

**試験モードのルート (ADR-0006 / ADR-0012)**: 試験モードでは root 式が変わり、問題パッケージと監督コードを焼き込む。**`rootBinding` で v1/v2 を分岐**する:
```typescript
packageHash = SHA256(deterministicStringify(signing core))  // signing core = manifest − {signature, publicKeyJwk}
// v1 (単一問題, ADR-0006):
initialEventChainHash = SHA256(fingerprintHash + nonce + packageHash + startToken)
// v2 (N問バンドル, ADR-0012 B-2): 末尾に per-problem の problemContentHash を連結
initialEventChainHash = SHA256(fingerprintHash + nonce + packageHash + startToken + problemContentHash)
```
`problemContentHash` 省略時 (v1) は v1 とバイト一致。**現行 editor は新規 exam セッションを v2 で焼く** (旧 proof は rootBinding 未設定 = v1 とみなす)。genesis は **監督コード入力の瞬間 (= T0)**。root が `startToken` を含むためコード入力まで計算できず、セッション初期化ではなくコード入力時にルートを確定する。検証器は **`proof.exam` の有無で root 式を分岐**し、`proof.exam.rootBinding` で v1/v2 を分岐する (casual proof は ADR-0017 のサーバアンカー式または従来式)。`PROOF_FORMAT_VERSION` は 1.2.0 (詳細は「試験モード」節と ADR-0017)。

### 4.3. ハッシュチェーン (Hash Chain)

各イベントの hash は以下で計算:

```typescript
eventData = {sequence, timestamp, type, inputType, data, rangeOffset,
             rangeLength, range, previousHash, posw}
eventString = deterministicStringify(eventData)  // キーを alphabetic sort
event.hash = SHA256(previousHash + eventString)
```

ポイント:
- `posw` フィールドも hash 入力に含まれる → PoSW の値が後から書き換わると hash 不一致になる
- `deterministicStringify` でオブジェクトキーをソート → JSON シリアライズの順序ゆらぎを排除
- previousHash で完全な連鎖を形成 → 任意 1 イベントの改ざんは以降のすべてのハッシュを破壊

### 4.4. Proof of Sequential Work (PoSW)

legacy 1.2.0 では、各イベントの記録に、追加で**連続 SHA-256 反復**を実行する。`typing-proof@2` は PoSW を持たない ([ADR-0068](adr/0068-threat-model-and-drop-posw.md))。反復数は proof の仕様で決まり、ファイルからは読まない:

| 仕様 | 反復数 | 定数 | 書き手 |
|---|---|---|---|
| `typing-proof@2` (§4.12) | 計算しない | なし | editor の新しいタブの既定 (試験を含む) |
| legacy 1.2.0 | **10,000** | `POSW_ITERATIONS` | #937 より前の editor のタブ (復元したタブは legacy のまま記録を続ける) と、dev で legacy に上書きした editor |

下の計算と保存の形は legacy 1.2.0 のもの。

**計算** (legacy 1.2.0。Web Worker で非同期実行):
```typescript
nonce = crypto.getRandomValues(16 bytes) → 32-hex
hash = SHA256(previousHash + eventDataString + nonce)
for (i = 1; i < 10000; i++) {
  hash = SHA256(hash)
}
intermediateHash = hash
```

**保存** (`event.posw`):
```typescript
{
  iterations: 10000,       // legacy 1.2.0 は必ず 10000 (POSW_ITERATIONS 固定)
  nonce: string,           // 32-hex
  intermediateHash: string,// 10000 回反復後のハッシュ
  computeTimeMs: number    // 参考値
}
```

**意義**:
- 1 本のチェーンを作り直すには、イベントの数だけ逐次のハッシュ計算が要る (一つのイベントの PoSW 内部は前ハッシュに依存して直列)
- PoSW は「時間の下限」でも作業時間・打鍵時刻の証明でもなく、「逐次コスト」を課すだけで、高性能な CPU ほど速く回せる。偽造側の下限は legacy の 10000 反復でも 10000 events で 1 分前後 (同期の native 実装で数 ms / event) と小さい。並列化できるのは別 proof 同士 (別チェーン) のみで、1 本のチェーン内は event 間も直列 (各 event の PoSW の種は直前 event の最終 hash)。時刻の保証は署名チェックポイント (§4.6) とサーバアンカーされた root が担う

**反復数の見直し** ([ADR-0045](adr/0045-lower-posw-iterations-for-recording-throughput.md)): CPU 4 倍相当の端末で記録側の処理が入力 (1 打鍵 = 5 イベント) に追いつかない実測から、最初の新形式 `typing-proof@1` では反復数を 1000 に下げた。その後 `typing-proof@2` で PoSW 自体を外し、`typing-proof@1` は読まなくなった (#1403)。legacy 1.2.0 は 10,000 のままで、legacy の proof は従来どおり 10000 で検証する。記録側の反復の実装 (await か同期か) は形式・安全性に影響しない。記録側の測り方は `npm run bench:posw -w @typedcode/e2e`

### 4.5. チェックポイント (Checkpoint)

以下のいずれかが先に成立した時点で自動作成される構造 (ハイブリッドトリガ)。

| 仕様 | 直前 cp からのイベント数 | 直前 cp からの経過時間 | 定数 |
|---|---|---|---|
| legacy 1.2.0 | **100 イベント** | **10 秒** | `DEFAULT_MAX_EVENTS_PER_CHECKPOINT`・`DEFAULT_MAX_CHECKPOINT_INTERVAL_MS` ([ADR-0001](adr/0001-hybrid-checkpoint-trigger.md)) |
| `typing-proof@2` | **200 イベント** | **20 秒** | `V2_CHECKPOINT_CADENCE` ([ADR-1330](adr/1330-widen-v2-checkpoint-interval.md)) |

間隔は書き手だけの値で、検証器は仮定しない ([ADR-0004](adr/0004-verifier-checkpoint-stance.md))。疎の判定の閾値 (§6.2 Layer 6) は仕様で変えない。

`typing-proof@2` では、これに加えて**最初のイベント** (index 0) にも作る (#1175)。記録の始めに署名を取り、最初の署名より前の幅 (§4.12。#1164) を縮めるため。legacy は作らない。

時間トリガは `recordEvent` の呼び出し時にのみ評価されるため、無入力中は新しい cp は作られない。署名 cp の受領の記録 (`checkpointReceived`。§4.12) は件数に数えるが、それ自身は cp の契機にならない。最終 cp は `exportProof` 時に強制発火する。

```typescript
interface CheckpointData {
  eventIndex: number;     // 0-indexed イベント位置
  hash: string;           // 対応 event の hash
  timestamp: number;      // 対応 event の timestamp
  contentHash: string;    // SHA256(event.data) — 該当イベントのデータ部のハッシュ。data の無いイベント (削除の contentChange は data: '') では空文字で、この cp は署名の対象外 (#571)
  signature?: SignedCheckpointEnvelope;  // サーバ署名 (後述、optional)
}
```

エクスポート時にも最終 event 位置のチェックポイントが追加で生成される。export 直前の `cleanupForExport` は同一 `eventIndex` の重複を除去するのみで、トリガ間隔に依存しない。

**意義**:
- 高速検証 (将来のサンプリング検証) の足場
- **本仕様では「checkpoint 単体での verifier 早期成功」は許可しない** (PR #60 のハードニング)。常に全 event のハッシュチェーンを再計算する
- 後述する署名済みチェックポイントの土台

### 4.6. 署名済みチェックポイント (Signed Checkpoint)

各チェックポイント作成直後に、editor は Cloudflare Workers へ署名要求を送る。この節の payload と envelope は legacy 1.2.0 (`version: 1`) のもので、過去の proof の検証に使う。**workers は legacy の署名を発行しない** (#938。legacy の token は 401 `TOKEN_INVALID`)。いま発行するのは `signed-checkpoint@2` (§4.12) だけで、editor は sign に `proofSpec: "typing-proof@2"` と `session-token@2` の token を同送する (#1175)。下の要求の形と処理の手順は、どちらの仕様にも共通。

**Editor 側ペイロード** (`SignedCheckpointInput`):
```typescript
{
  sessionId, tabId,                 // editor 側 ID (UUID)
  checkpointIndex,                  // セッション内連番 (0, 1, 2, ...)
  eventIndex,
  initialEventChainHash,            // proof ルート
  chainHash: event.hash,            // この checkpoint の event hash
  contentHash,
  previousSignedCheckpointHash,     // 直前 envelope の hash (null = 初回)
  totalEventsSincePrevious,
  clientTimestamp                   // editor 側 ISO 時刻
}
```

**Workers 側処理** (`/api/checkpoint/sign`):
1. スキーマ検証
2. **sessionStartToken 検証 (ADR-0027)**: 同送された token の ECDSA 署名を registry で検証し、`token.payload.sessionId === input.sessionId` を要求 (KV read より前。無認証リクエストに KV コストを払わない)
2a. **token の鍵の環境 (#321)**: token の鍵 (registry のエントリ) の `environment` が、この Worker の署名鍵 (`CHECKPOINT_SIGNING_KEY_ID` のエントリ) の `environment` と一致しなければ 401 `TOKEN_INVALID` (KV read より前。どちらかに環境が無ければ一致としない)。registry には production・staging・beta の鍵が並ぶので、これが無いと本番の Worker が staging や beta の Worker の発行した token で署名する。署名鍵が registry に無いときはここで判定せず、署名鍵のガード (500) が止める
2b. **token の最大有効期間 (#227)**: `now - token.payload.issuedAt > SESSION_TOKEN_MAX_AGE_MS` (30 日) なら 401 `TOKEN_EXPIRED` (KV read より前)。この検査は sign 経路だけで行い、検証器 (`verifySessionStartToken`) は age を見ない (採点時に過去の proof が落ちないように)。未来の `issuedAt` は弾かない
2c. **要求頻度の上限 (#1328)**: 検証済みの `sessionId` ごとに、Workers の Rate Limiting binding で数え、超えていれば 429 `RATE_LIMITED` (KV read より前。数は概算で、binding が無い・失敗したときは判定しない)
3. KV から `session:{sessionId}:{tabId}` を取得
3a. **record が無いとき (#1010)**: `checkpointIndex > 0` なのに record が無ければ、署名も保存もせず 409 `SESSION_RECORD_MISSING` (body に `serverTimestamp` = 今の時刻)。期限切れか、別コロへの伝播の遅れで起こる。editor は最後の署名の `serverTimestamp` との差が 1 時間以内なら再送し、超えていればそのタブの署名を止める
4. **firstSeenAt 確定**: 既存があればその値、なければ `now` で初回書込
5. 新規タブなら per-session タブ台帳 (`tabs:{sessionId}`。record の `session:` 名前空間とは別。#297) の上限チェック (`MAX_TABS_PER_SESSION` = 64、best-effort。不正形の台帳は read 失敗と同扱いで判定スキップ)。`sessionId` / `tabId` は `^[A-Za-z0-9._-]+$` (≤200) で、不正形の session record は 503 `SESSION_STATE_UNAVAILABLE`
6. checkpointIndex 単調性チェック (best-effort)
7. signedCount 上限チェック (50,000 / (sessionId, tabId) 単位。超過は 429 `SESSION_LIMIT_EXCEEDED`)。セッション全体の理論上限は `MAX_TABS_PER_SESSION` × `SESSION_MAX_CHECKPOINTS`
8. **serverTimestamp の単調クランプ (#226)**: `serverTimestamp = max(now, record.lastServerTimestamp + 1ms)`。verifier は連続する署名 cp の `serverTimestamp` に厳密増加を要求する (§6.2) ため、クロックスキューで壁時計が前回署名より戻っても同一 KV record (= 同一 (sessionId, tabId)) に続けて署名する限り値は逆行しない。クランプした値で署名し、`lastServerTimestamp` にも保存する (前回値が無い初回は `now` のまま)。発動時は Workers Logs に warn (sessionId は出さない)。KV は結果整合なので、別コロで record が stale に見える窓までは塞げない (検証器側の許容は別件)。冪等再送は前回 envelope をそのまま返すのでクランプの対象外
9. `input`・`serverTimestamp`・`firstSeenAt` から、signed-checkpoint@2 の payload (§4.12) を構築 (legacy は `{ ...input, serverTimestamp, firstSeenAt, poswIterations: 10000, version: 1 }` だった)
10. payload に ECDSA-P256 で署名 (signed-checkpoint@2 は §4.11 の正準化。legacy は `deterministicStringify(payload)` だった)
11. KV 更新 (TTL **30 日**。署名のたびに延びる)
12. envelope を返却

記録 (3〜11) の保存先は、Worker の設定 `CHECKPOINT_STORE` で KV (既定) か Durable Object を選ぶ ([ADR-1416](adr/1416-move-signing-state-to-durable-objects.md))。判定・署名・応答の形は同じで、Durable Object では台帳を使わずに記録の数でタブの上限を見る。

**Envelope 形式**:
```typescript
interface SignedCheckpointEnvelope {
  payload: SignedCheckpointPayload;  // 上記 v1
  signature: string;                  // hex (ECDSA-P256, raw r‖s = IEEE P1363, 64 bytes → 128 hex。ASN.1 DER ではない)
  keyId: string;                      // 例: "tcp-202608-xxxxxx"
  algorithm: 'ECDSA-P256';
  publicKeyJwk?: JsonWebKey;          // optional 同梱。registry 一致の cross-check 用であって信頼の源ではない
  publicKeyValidFrom?: string;
  publicKeyValidUntil?: string;
}
```

**Editor 側のタイムアウト (#324)**: sign の fetch は `WORKERS_FETCH_TIMEOUT_MS` で打ち切る。無応答でも single-flight の `flushing` が解除され、そのエントリは通常の失敗と同じ backoff で再送される (`clientTimestamp` は entry 固定なので ADR-0003 の冪等再送に乗る)。

**意義**:
- payload の `serverTimestamp` は **サーバが付与** するので、クライアント単独で偽造不可
- `firstSeenAt` は KV 初回書込時に確定し、**同じ (sessionId, tabId) に対して不変**。タブごとに別の値になりうるが、proof は 1 タブなので検証器は envelope 間の一致だけを見る → sessionId 流用 (他人の chain 末尾への append) を検出可能
- ECDSA-P256 署名により外部検証可能 (公開鍵は git で永続管理)

### 4.7. 試験モード: 封印問題パッケージとチェーン根束縛 (ADR-0006)

試験モードは **三者分業** で「紙の試験」に近づける: **TypedCode = 改ざん耐性のある答案 + 記録するペン / 試験監督 (proctor) = air gap の担い手 / Moodle = 本人性と提出時刻**。決めるのは「解答が、配布された“その問題”に、“試験開始 (T0) 以降”に紐づく」ことを **ライブサーバ依存ゼロ・匿名** で proof に焼き込むこと。事前 solve・別問題すり替え・過去回流用・提出後改ざんを構造的に閉じる (窓内・同一マシンの忠実な転写は proctor + 後段分析に委ねる)。

**(1) 封印問題パッケージ (`*.tcexam`, JSON)**: 出題者が問題平文を封印して Moodle で事前配布する。
```jsonc
{
  "formatVersion": 1, "examId": "...", "problemId": "p1", "variant": null,
  "kdf":    { "algorithm": "argon2id", "salt": "<hex16B>", "params": { "memKiB": 65536, "iterations": 3, "parallelism": 1 } },
  "cipher": { "algorithm": "AES-256-GCM", "iv": "<hex12B>", "ciphertext": "<base64>" },
  "releaseTime": "<ISO T0>", "deadline": "<ISO T1>", "allowed": { "languages": ["c", "python"] },
  "keyId": "exam-...", "algorithm": "ECDSA-P256", "publicKeyJwk": { /* 任意同梱 */ }, "signature": "<hex>"
}
```
- **署名 / packageHash の対象は同一の canonical core** = manifest から `{signature, publicKeyJwk}` を除いたもの (`deterministicStringify`)。任意同梱の publicKeyJwk・署名値そのものに packageHash が依存しない。
- KDF は **Argon2id** (純 JS の `@noble/hashes`、メモリハードで GPU 並列耐性)、暗号は **AES-256-GCM**。
- **`releaseTime` / `deadline` の意味 (ADR-0013)**: `releaseTime` は **パッケージ発行時刻 (issued-at) かつ出題者鍵有効性アンカー** (`checkExamKeyValidityAtRelease` が `releaseTime` 時点の鍵 validFrom/validUntil/revokedAt を判定する)。`deadline` は **advisory な提出窓の上限**で、`verifyExamBinding` の time-box は失格条件にしない。**実際の開始/締切の管理は Moodle が唯一の正**で、TypedCode 側は「いつ解いたか」(イベントのタイムスタンプ・署名 cp の serverTimestamp) を記録するに留まる。`/author` はスケジュールを尋ねず、`releaseTime`=生成時刻・`deadline`=オープン (遠い未来 `2999-12-31`) を入れる。manifest フォーマットは据え置き (ADR-0013)。

**(2) 監督コード (`startToken`)**: **8 文字 Crockford Base32 (`I L O U` 除外, 40 bit)**。CSPRNG 生成、T0 に監督が口頭/板書で解禁。入力は正準化 (大文字化 + 区切り除去) して KDF / root / `proof.exam` の全経路で一致させる。**コードの正しさは AES-GCM 認証タグで判定** (誤コード → 復号失敗)。平文 manifest に token のコミットメント (`H(token)`) は**置かない** (低エントロピーゆえ総当たりで漏れる)。封印は「T0 までの数分だけ確実に持つ消費期限つき」であり永続金庫ではない。

**監督コードなしの試験** (#1624、[ADR-1624](adr/1624-exam-without-a-proctor-code.md)): 監督コードは試験ごとに省ける (SEB の指定とは関係ない)。省いた試験も形式は同じ `exam-package@2` で、公開の固定値 `NO_PROCTOR_CODE_START_TOKEN` (`N0C0DE`) を監督コードにし、Argon2id の params を値域の下限 (`NO_PROCTOR_CODE_KDF_PARAMS` = 256 / 1 / 1) にして封印する (shared の `exam/examWithoutProctorCode.ts`)。
- 固定値は秘密ではないので、**`.tcexam` かリンクを受け取った人は誰でもすぐに問題を読める**。試験が始まるまで見えない場所 (Moodle の小テストの問題文など) に置くのは出題者の責任になる
- ゲートは、params が下限のファイルを読み込んだときだけ固定値で復号を試し、開ければ監督コードの欄を出さずに「開始」だけにする。開けなければ (下限の params で監督コードを付けた試験)、監督コードを求める。genesis は「開始」を押した瞬間で、root の式は変わらない
- 答案の `startToken` が固定値なら監督コードなしの試験で、T0 以降に始めたことを示さない (§6.4)。作問画面は、監督コードを使う試験にこの値を使わせない

**(3) 解錠とチェーン根束縛**: 受験者は事前に `.tcexam` をローカル取込し、T0 に監督コードを入力する (監督コードなしの試験では「開始」を押すだけ)。取込は `/exam` の入口、監督コードの入力は試験の作業スペースで行う (下の「作業スペース」)。
1. `examAuthorityKeys` で **package 署名を検証** (本物の問題)。
2. Argon2id で監督コードから鍵を導出し **AES-256-GCM 復号** (誤コードは GCM で失敗)。
3. **genesis = この瞬間**。root を v1=`SHA256(… + packageHash + startToken)` / v2=末尾に `+ problemContentHash` で確定 (現行 editor は v2、§4.2)。
4. `#0 = humanAttestation` を **best-effort** で記録 (Turnstile は T0 前に取得・不達でも合成して #0 を残す = サーバを critical path に置かない)。`#1 = examOpened` を記録。問題を表示。

**(4) `proof.exam` ブロック / 検証**: 復号後平文の SHA-256・packageHash・startToken 等を proof に保存し、grader が提出物 (+ 公開 package) だけで self-contained に検証する。形式は §5.3、検証フローは §6.4 を参照。

**(5) 出題者鍵レジストリ** (`examAuthorityKeys/registry.ts`): cp 署名鍵 (`checkpointKeys`) とは**別系統**だが同型 (append-only、`status: 'active'|'revoked'`、git 永続)。問題パッケージ署名の真正性を担う。生成は `generate-exam-authority-key.mjs`、パッケージ生成は `make-exam-package.mjs`。

**(6) サーバ非依存**: T0 に必要なのは監督コードのみ (監督コードなしの試験では何も要らない。100 名同時・不安定網でもサーバゼロ)。署名 cp や Turnstile は best-effort、**export 前認証も試験モードでは best-effort 化** (Workers 不達でも提出 ZIP を生成できる)。

**(7) 作業スペース (#889 / ADR-0063)**: `exam-package@2` の問題パッケージは、examId と variant の組ごとの作業スペースで開く。URL は `/w/exam/<encodeURIComponent(examId)>`、variant があれば `/w/exam/<examId>/<encodeURIComponent(variant)>`。mode は常に `exam` で、storage 名前空間 (§5.1) とともに、タブを作る前に URL だけから決まる。
- `/exam` の入口は、規約の後、空き容量の試験と画面共有の選択より前に、ファイルだけを選ばせる。形式と出題者の署名を確かめ、**封印されたままの**ファイルを移動先の名前空間の sessionStorage (`typedcode-pending-exam-package<名前空間>`) へ書いて、ページごと移る。署名を確かめられない・書けない・ID を URL にできないときは移らない
- **試験を開くリンク (#1603 / [ADR-1603](adr/1603-open-the-exam-from-a-link.md))**: `/exam#tcexam=<base64url(gzip(.tcexam の JSON))>` (SEB では `/seb/exam#…`。base64url は `=` を付けない) で開くと、ファイルを選んだときと同じ検査を通して、そのまま作業スペースへ移る。`#` から後ろの長さ (`MAX_EXAM_LINK_LENGTH`) と、展開した中身の大きさに上限がある (`packages/shared/src/exam/examLink.ts`)。監督コードなしの試験 (上の (2)) は、`cipher.ciphertext` の代わりに暗号化の前の文字列を `cipher.plaintext` に入れて運び、開く側がファイルの `kdf`・`iv` と固定値で封印し直して、同じ `.tcexam` に戻す (#1630。params が下限でないものは封印し直さずに断る。暗号文を運ぶ形も読める)。中身は起動のはじめにアドレス欄から外す。読めない・署名を確かめられないリンクは、理由を出してファイルを選ぶ段にする。リンクは作問画面が書き出しの後に作る (`exam-package@2` だけ)
- 作業スペースは規約 → 空き容量 → 画面共有 → 復旧 → ゲートの順に起動し、渡されたファイルを読み込んだゲートで監督コードを受けて (監督コードなしの試験では「開始」だけで) (3) の解錠を行う (署名もここで再度検証する)。ゲートで別の試験のファイルを選ぶと、その作業スペースへ移る。渡したファイルは、タブを開き終えるか前の記録を再開したら消す
- 監督コードと復号した問題は、URL にも受け渡しにも載らない (監督コードなしの試験のリンクは、中身を誰でも読める)
- 同じ examId・variant で packageHash の違うファイルを選んで前の記録を再開すると、内容が違うと知らせる。記録の束縛は変わらない
- `/exam` の名前空間に以前の版で始めた試験が残っていれば、`/exam` は従来どおり復旧を出す。legacy の `.tcexam` は作業スペースでは開かない (dev で legacy に上書きした editor が `/exam` で開く)

### 4.8. 授業モード: 平文問題配布 (ADR-0014)

授業モード (`/class`) は「**監督下だが封印しない**(問題は公開)」モード (ADR-0011 §3)。試験の暗号機構 (封印・監督コード・根束縛) は持たず、問題配布の真正性は **tier ① 自己申告** (ADR-0011 §4①) に拠る。

- **配布フォーマット (`*.tcclass`, JSON)**: `{ schema: 'tcclass/1', classId, allowed:{languages}, policy?, bundle }`。`bundle` は試験と**同一の `ExamBundle` (`tcexam-exam/1`)** を**平文**で内包する (暗号化・署名なし)。受講者は `/class` の非ブロッキングローダで読み込む (監督コード不要・スキップ可)。`parseClassPackage` は構造検証のみ。
- **タブ展開**: 各問を 1 タブで開く (1問1タブ)。class タブは **casual タブ** (`examContext` なし → 通常の genesis、**root 束縛なし**)。スターターコードは `templateInjectionEvent` で「与えられた雛形」として注入し、`templateName='tcclass/${classId}/${problemId}'` が **self-asserted problemId を proof に残す**。`mode:'class'` は自己申告で記録される。**新イベント型/proof フィールドは増えず `PROOF_FORMAT_VERSION` は据え置き** (完全後方互換)。
- **能力差** (`core/mode.ts`): casual に対し問題表示 (`problemPanel`) と**受動的 fullscreen 記録** (`fullscreenTracking` だが要求バナーは出さない = `fullscreenBanner:false`) を足す。タブは緩 (`tabLock:false`)、汎用 DL も残す。教室・多人数・不安定網ゆえ export は best-effort。
- **方針 (`policy`, #645)**: 教員が配布物で決める能力。`{ screenshots, fullscreenTracking, preExportBestEffort }` の 3 つで、**ある場合は全て boolean で必須**。欠け・型違い (`'false'`・`0`・`null` など)・`policy` 自体が object でないものは補完も変換もせず、`parseClassPackage` がファイルごと拒否する (知らないキーは落とす)。`policy` の無いファイル (#645 より前のもの) は従来どおり読め、読み込んだ場所の方針で開く (`/class` は教室で実施、`/assignment` と練習 (`/`) は持ち帰り、作業スペースの中ならその方針)。方針は作業スペース (下記) の URL が持ち、起動時に能力へ重ねる (`capabilitiesWithPolicy`: 3 つを上書きし、起動時の画面共有の勧誘は `screenshots` に従う)。#646 より前の版が `/class` `/assignment` で覚えた方針 (`typedcode-class-policy-<mode>`) は、従来の URL で開いたときに読むだけで、新しくは書かない。schema は `tcclass/1` のまま、proof の形式は変わらない。試験 (`.tcexam`) は方針を見ない。
- **作業スペース (#646 / ADR-0062)**: `.tcclass` は classId と方針の組ごとの作業スペースで開く。URL は `/w/class/<encodeURIComponent(classId)>/<方針>` で、`<方針>` は `classroom` (3 つとも true)・`take-home` (3 つとも false)、それ以外は `custom-<3 ビット>` (`screenshots`・`fullscreenTracking`・`preExportBestEffort` の順。`custom-111` と `custom-000` は不正)。入力の補助を切る配布物では、その後ろに `-assist-<3 ビット>` が付く (§4.8.2)。SEB で開く配布物では、最後に `-seb` が付く (§4.8.3)。mode・能力・storage 名前空間 (§5.1) は、タブを作る前に URL だけから決まる。
  - `mode` は方針から決まる: `screenshots` が true なら `class`、false なら `assignment`。新形式では root に束縛される (§4.11)。検証は `mode` を信頼の判定に使わない (ADR-0020)
  - 練習 (`/`)・`/class`・`/assignment`・別の作業スペースで読み込むと、移動先の名前空間の sessionStorage (`typedcode-pending-class-package<名前空間>`) へ配布物を書き、記録の計算を待ち、いまの作業を保存してからページごと移る。どれかに失敗すると移らない
  - 同じ classId・同じ方針の改訂版は同じ作業スペースで開く。既にあるファイル名のタブは作り直さず (コード・記録・初期コードはそのまま)、問題文と入出力例だけを差し替え、無いファイル名だけタブを足す
  - URL が壊れている (区切りの数・方針の名前・復号できない ID) ときはエディタを起動しない。URL で往復できない classId (`.`・`..`・対にならないサロゲート) の `.tcclass` は開けない
- **オーサリング**: `/author` は同じ問題から封印 (`.tcexam`) と未封印 (`.tcclass`) の両方を出せる (`buildClassPackage`、examId を classId に流用)。`.tcclass` は、試験の設定で「教室で実施」(= `/class` の能力値: 3 つとも `true`) か「持ち帰り」(= `/assignment` の能力値: 3 つとも `false`) を選んで方針を書く (試験定義の `classPolicy`。§4.10)。選ばないと書き出さない (既定は当てない)。
- **保証**: class proof の保証は低い (formative)。AI 写経は防げない (ADR-0011 の割り切り)。「上に偽れない (試験の保証は暗号束縛由来)・取り違えは Moodle が拾う」ので署名/封印は不要。

#### 4.8.1. 教材ファイル入りの配布物 `tcclass/2` (ADR-0715)

プログラムが読む入力ファイル (教材) を、問題ごとに配布物へ入れる形式。書き手 (`encodeClassPackage`)・読み手 (`readClassPackage`)・検査 (`checkClassMaterials`) は shared の `exam/classPackage.ts`、作問画面からの書き出しは #1256、editor での保存と実行は #1257、提出 ZIP の一覧と生成物・verify-cli と検証 Web での照合は #1258 で実装した (§5.1・§5.2.2)。

```jsonc
{
  "schema": "tcclass/2",
  "classId": "week-5", "allowed": { "languages": ["c"] }, "policy": { /* 任意 */ },
  "bundle": { /* tcclass/1 と同じ ExamBundle */ },
  "materials": [
    { "problemId": "sum", "path": "input.txt", "base64": "MTAKMjAKMzAK", "sha256": "<中身の SHA-256。小文字の hex 64 桁>" }
  ]
}
```

- **版の使い分け**: SEB の指定 (§4.8.3) があれば `tcclass/4`、無くて補助の指定 (§4.8.2) があれば `tcclass/3`。どちらも無ければ、教材が 1 件以上あるときだけ `tcclass/2`、教材も無ければ `tcclass/1` で書く (教材も指定も無い配布物のバイト列は変わらない)。`materials` の無い・空の `tcclass/2` と、`materials` のある `tcclass/1` は断る。教材より前 (#1257 より前) の editor は、`tcclass/2` を「形式が不正」として断る (教材を黙って捨てて開かない)
- **並び**: 書き手は、`bundle` の問題の順、同じ問題の中では `path` の UTF-16 コード単位の昇順に並べる。読み手は順を問わない
- **検査** (作問画面と editor が、shared の同じ関数を通る)。1 つでも当たれば配布物全体を断り、一部だけを読み込まない
  - `problemId` が `bundle` にある
  - `path` は NFC で書かれ、実行系の入力ファイルの規則 (`checkInputFiles`) に合う。空・絶対パス・空の区切り・`.` / `..`・`\`・制御文字・対にならないサロゲート・予約名 (`main.c`・`main.cpp`・`main.wasm`・`__typedcode_stdout.c`・`__typedcode_stdout.cpp`・`.typedcode-clang`) ・`output` とその中を使えない。同じ問題の中の重複 (大文字と小文字だけの違いを含む) と、ファイルとフォルダの衝突も断る
  - `base64` は標準のアルファベットで、`=` の詰めがあり、改行を含まない。復号して符号化し直すと同じ文字列になる。空のファイルは空文字列
  - `sha256` が復号した中身と一致する
  - 1 つの問題に 32 件まで、配布物全体の中身の合計は 5 MiB (5,242,880 バイト) まで。合計は復号する前に、文字数から求めて確かめる
- **断る理由**は、新しい版 (`tcclass/5` 以降)・構造の誤り・教材の誤り (どの教材の何か) に分けて画面に出す (`readClassPackage` の `newer-version` / `invalid-structure` / `invalid-materials`。editor の問題ローダは `#class-loader-error[data-reason]` と、教材の誤りの `li[data-code][data-problem][data-path]` に出す。教材の誤りの理由コードは `ClassMaterialIssueCode`: 入力ファイルの規則の理由に `unknown-problem`・`path-not-normalized`・`materials-too-large`・`invalid-base64`・`sha256-mismatch` を足したもの)
- **言語**: 実行に渡せるのは C / C++ だけ。作問画面は、言語 (`starter.language`、無ければ許可言語の先頭。中身が空の初期コードは配らないので、そのときも許可言語の先頭) が C / C++ でない問題に教材があれば書き出さない
- **作問画面** (#1256): 問題定義の `materials` (§4.10) の参照先をバイト列のまま読み、`path` は参照先の basename (NFC)。書き出しと同じ規則で、一括検証とターミナルの実行にも入力ファイルとして渡す (規則に合わない・欠けているときは走らせない)。問題のコピーは教材もバイト列のまま写す
- **試験は対象外**: `.tcexam` と `exam-package@2` は教材を持たない。作問画面は、教材のある問題を含む試験を `.tcexam` に書き出さない
- **保証**: 教材は `tcclass/1` と同じく署名されない。`sha256` は壊れていないことの確認で、配布元の証明ではない。教材のバイト列は、打鍵としても、イベントとしても記録しない

#### 4.8.2. 入力の補助を切る配布物 `tcclass/3` (ADR-1315)

教員は、補完・括弧の自動閉じ・自動インデントをそれぞれ切った `.tcclass` を配れる (#1315)。項目と意味は、試験の `input.assist` (§4.7、ADR-1017) と同じである。

```json
{
  "schema": "tcclass/3",
  "assist": { "completion": false, "brackets": true, "indent": true }
}
```

- ほかのキーは `tcclass/1` と同じ。教材があれば `materials` (§4.8.1) も持つ (無ければキーごと無い)
- `assist` は必須で、3 つとも boolean で必須。`false` = 使えない。欠け・型違いは断る (`invalid-structure`)。`tcclass/1`・`/2` にある `assist` も、落とさずに断る
- 指定の無い配布物は `tcclass/1` か `/2` のままで、バイト列は変わらない。#1315 より前の editor は、`tcclass/3` を「新しい版」として断る
- **効かせ方**: 作業スペースの URL と名前空間の `<方針>` に `-assist-<3 ビット>` を付け (`completion`・`brackets`・`indent` の順。`0` = 切る)、起動時に 1 回だけ決める。例は `take-home-assist-010`。どれも切らない指定は、付けない (指定が無いのと同じ作業スペース)。`-assist-111` は不正な URL
- 切った状態は、試験と同じく `environmentProbe` の `editorAssist` に残る。切っている間は、問題パネルに切ってある補助を出し続ける
- `.tcclass` には署名が無いので、書き換えは防げない。採点側は、原本の指定と証明の宣言を照合できる (§5.2.2)

#### 4.8.3. SEB で開く配布物 `tcclass/4` (ADR-1051)

教員は、Safe Exam Browser (SEB) で開く指定を持つ `.tcclass` を配れる (#1051)。形と規則は、試験の `exam-package@2` の `seb` (§4.12) と同じである。

```json
{
  "schema": "tcclass/4",
  "seb": { "configKeys": ["<Config Key。小文字の hex 64 桁>"] }
}
```

- ほかのキーは `tcclass/1` と同じ。補助の指定があれば `assist` (§4.8.2)、教材があれば `materials` (§4.8.1) も持つ (無ければキーごと無い)
- `seb` は必須で、`configKeys` は 1〜8 個、重複なし。合わなければ断る (`invalid-structure`)。`tcclass/1`〜`/3` にある `seb` も、落とさずに断る
- 指定の無い配布物は `tcclass/1`〜`/3` のままで、バイト列は変わらない。#1051 より前の editor は、`tcclass/4` を「新しい版」として断る
- **効かせ方**: 作業スペースの URL と名前空間の最後に `-seb` を付け (例: `classroom-seb`・`take-home-assist-010-seb`)、起動時に 1 回だけ決める。SEB の中か外かでの振る舞いは試験と同じ (§4.12 の「editor の SEB モード」)。URL に入れるのは指定の有無だけで、Config Key は入れない。Config Key だけを変えた改訂版は、同じ作業スペースで開く
- `.tcclass` には署名が無いので、指定を外して開くことは防げない。採点側は、原本の `configKeys` と答案の SEB の記録を照合できる (§5.2.2。参考の表示)

### 4.9. 問題の入出力例 (ADR-0048)

`ExamBundle` (`tcexam-exam/1`) の各問題 (`ExamBundleProblem`) は、任意で入出力例を持てる。`.tcexam` (封印) と `.tcclass` (平文) の両方に載る。

```jsonc
{
  "problemId": "p1", "statement": "...", "starter": { /* 任意 */ },
  "examples": [
    { "name": "例1", "stdin": "3 5\n", "stdout": "8\n" }
  ]
}
```

- **用途**: 受講者が自分で実行し、入力を打って出力を見比べるための例。editor は問題パネルの問題文の下に「動作確認の例」として表示し、入力のコピーボタンを付ける。**editor は判定しない** (✓/✗・差分・比較規則を持たない)。表示とコピーは proof に記録しない (ターミナルに打った・貼った入力は既存の `terminalInput` に載る)
- **構造検証** (`parseExamBundle`): `examples` は配列で、各要素は `name` (空でない文字列)・`stdin` (文字列)・`stdout` (文字列) を持つ。違反があればバンドル全体を不正 (`null`) にする。例の未知のキーは落とす
- **正準化とハッシュ** (`canonicalProblem` / `computeBundleProblemHash`): `examples` が 1 件以上のときだけ含め、各例を `{ name, stdin, stdout }` に作り直して `stdin` / `stdout` の改行を LF に正規化する。**`examples` を持たない問題のハッシュは変わらない**。持つ問題では、例を 1 文字変えると `problemContentHash` が変わる (封印・root 束縛の対象)
- **互換**: `examples` を持つ `.tcexam` は、この版以降の editor が前提。旧版の editor は `examples` を落としたハッシュを root に焼くので、検証側の `problemContentHash` と一致しない。`.tcclass` は root 束縛が無いので影響しない
- **非公開テスト**は配布物に入れない (解錠後の `.tcexam` も受講者が読める)。教員側で再実行して採点する段階 2 は別の形式で持つ。その形式は教材フォルダのケースファイル (§4.10) で、公開する例 (`public: true`) と同じファイルに置く

### 4.10. 教材フォルダ (ADR-0051)

`/author` は手元の教材フォルダを正本として開き、その中のファイルを直接読み書きする (File System Access API の `readwrite`。Chrome / Edge)。教材は 3 種の YAML の定義ファイルと、それが参照する通常のファイル (Markdown・ソースコード・Safe Exam Browser の設定ファイル) からなる。ファイル名は自由で、1 つのフォルダに複数の問題と試験を置ける。

```text
教材/
  最大値.problem.yaml   最大値.md   最大値-初期.c   最大値-解答.c   最大値-別解.c
  最大値-ヒント.md      最大値.cases.yaml
  過去問/探索.problem.yaml  ...
  中間試験.exam.yaml    中間試験.seb
```

**問題定義** (`*.problem.yaml`):

```yaml
format: tc-problem/1
id: 最大値                 # 配布物の problemId。作成時にファイル名の語幹で書き、改名で変えない
title: 数列の最大値        # 任意。作問画面の表示用 (配らない)
statement: 最大値.md       # 必須。問題文 (Markdown)
starter: 最大値-初期.c     # 任意。初期コード
hints: [最大値-ヒント.md]  # 任意。教員用 (配らない)
solutions: [最大値-解答.c, 最大値-別解.c]  # 任意。解答例 (配らない)。1 ファイル = 1 解答
cases: 最大値.cases.yaml   # 任意。テストケース
materials: [入力.txt]      # 任意。プログラムが読む教材 (配る)。授業の C / C++ の問題だけ (#1256)
```

**ケース** (`*.cases.yaml`):

```yaml
format: tc-cases/1
cases:
  - name: 正の数
    stdin: |
      3
      1 8 4
    stdout: |
      8
    public: true    # 任意 (既定 false)。true のケースは配布物の examples になる
  - name: 負の数だけ
    stdin: "3\n-5 -2 -8\n"
    stdout: "-2\n"
    match: exact    # 任意。trim (既定) / exact
```

- `name` は空でない文字列で、ファイル内で一意。`stdin` / `stdout` は文字列 (空文字可)。値は空白・空行・末尾の改行の個数まで、保存と読み込みで変えない。YAML の書き方 (ブロックスカラーの `|` / `|-` / `|+`、引用符) は値を保てればどれでもよい。アプリが書くときは `yaml` ライブラリに選ばせ、書いた後に読み直して値が変わるもの (全行が空白だけの値) だけ二重引用符で書く
- 型は読み替えない: 文字列の欄に数値 (`stdout: 8`) や、`public` に `yes` / `no` (YAML 1.2 では文字列) を書いたファイルは、誤りとして開かない。任意のキーの値が空 (`starter:` だけの行) は、そのキーが無いのと同じに扱う
- アプリのフォームで編集した `stdin` / `stdout` の改行は LF になる (ブラウザのテキストエリアが改行を LF にそろえるため)。編集していない値の CRLF は変えない。CRLF のまま書くときは、ケースファイルをテキストで編集する
- **比較** (教員用の一括検証だけが使う。editor の受講者側は判定しない = §4.9): 実際と期待の両方の CRLF を LF にしてから、`trim` は各行の末尾の空白 (スペース・タブ) と末尾の空行を取り除いて完全一致で比べ、`exact` はそのまま完全一致で比べる。行頭の空白・途中の空行の違いはどちらでも不一致
- **実行条件**: 対応言語は C / C++ / Python から始める。1 ケースの実行時間に上限を設けて打ち切り (値は `packages/code-runtime/src/executors/nonInteractive/runNonInteractive.ts` の `NON_INTERACTIVE_TIMEOUT_MS` が正本。プログラムが動き始めてから数え、ランタイムの読み込みとコンパイルは数えない。ターミナルからの対話の実行には掛けない)、`stdin` を一括で与えて EOF を送る。Python の最後の式の値 (対話の実行が出す `=> 値`) は出力に足さない。コンパイルが終わらない解答は自動では打ち切らず、利用者が中止する。検証は開いている文書の今の内容 (未保存を含む) を対象にし、ターミナルからの実行とは同時に走らせない。結果は proof にも教材フォルダにも記録しない

**試験定義** (`*.exam.yaml`):

```yaml
format: tc-exam/2
examId: midterm-2026   # .tcexam の examId / .tcclass の classId
kind: exam             # exam (.tcexam) / class (.tcclass)
languages: [c]         # 許可言語
problems:              # 採用する問題を出題順に並べる
  - 最大値.problem.yaml
  - 過去問/探索.problem.yaml
# ここから下は任意。キーが無い = 指定しない
input:
  externalText: deny                                      # allow / deny。試験だけ
  assist: { completion: false, brackets: true, indent: true }  # false = 切る。試験と授業
classPolicy: take-home                                    # classroom / take-home。授業だけ
variant: B                                                # 配布物の区分。試験だけ
proctorCode: false                                        # 監督コードを使わない。試験だけ。キーが無い・true = 使う
# seb: 中間試験.seb    # Safe Exam Browser の設定ファイル。試験と授業。書くと format は tc-exam/3
```

- **条件のキー** (#1445、[ADR-1445](adr/1445-exam-conditions-in-the-definition-file.md)): `input` は `exam-package@2` の `input` と `.tcclass` の `assist` (§4.8.2)、`variant` は `exam-package@2` の `variant`、`classPolicy` は `.tcclass` の `policy` になる。`seb` は下の「SEB の指定」。`assist` の中で省いた項目は `true` (使える)。`input: {}` は指定なしと同じ。`input` と `assist` の中の知らないキー・知らない値・型の違う値は誤りとして開かない
- **監督コード** (#1624、[ADR-1624](adr/1624-exam-without-a-proctor-code.md)): `proctorCode` は `false` のときだけ監督コードを省く (§4.7)。真偽値以外は誤りとして開かない。アプリは省くときだけ `false` を書き、使うときはキーごと消す。このキーは条件のキーに数えず、`format` を上げない。知らない前の版の作問画面は監督コードを求める試験を書き出すので、問題が漏れる側には倒れない
- **種類に合わないキー** (授業の `externalText`・`variant`・`proctorCode`、試験の `classPolicy`) は誤りにせず、ファイルに残したまま、書き出しには使わない。条件を持てない形式 (legacy の `.tcexam`) の試験でも使わない
- **`variant` の使える文字**は配布物と同じ (英数字と `-` `_` の 32 文字まで。正本は `packages/author/src/inputConditions.ts` の `parseVariant`)。使えない値を書いたファイルも読めるが、書き出しは止める。授業で `classPolicy` が無いときも書き出さない (既定は当てない)
- **版**: `tc-exam/1`・`tc-exam/2`・`tc-exam/3` を同じ規則で読む (`/1` や `/2` に、後の版のキーを手で書いても読む)。アプリは、書き戻す結果に `seb` があれば `format` を `tc-exam/3` に、条件のキーが 1 つでもあれば `tc-exam/2` 以上にする。上げるだけで、キーが無くなっても前の版へは戻さない。どちらも無い `/1` のファイルは `/1` のまま。キーを知らない前の版の作問画面は新しい版を開かないので、指定を黙って落とした配布物を作らない
- **SEB の指定** (#1605、[ADR-1605](adr/1605-exam-definition-points-at-the-seb-file.md)。授業は #1051、[ADR-1051](adr/1051-class-package-asks-for-seb.md)): `seb` は、受験者や学生が開く `.seb` ファイルへの参照。空文字は誤りとして開かない。書き出すたびに `.seb` を読み、Config Key (計算は §6.4) 1 つを、試験は `exam-package@2` の、授業は `tcclass/4` (§4.8.3) の `seb.configKeys` に入れる。キーが無ければ、試験は `seb: null`、授業は `seb` を持たない版で書く。ファイルが無い・読めない・暗号化されている・壊れている・大きすぎるときは、理由を出して書き出さない。`.seb` は配布物に入れない
- **`.seb` の設定の警告** (この表が正本。判定は `packages/author/src/seb/sebWarnings.ts`): 解答か提出に困ると実機で分かった設定だけを知らせる (試験と授業で同じ)。書き出しは止めない。ファイルに無いキーは、SEB (macOS 版) の既定値で考える

  | 警告 | 出る条件 | 困ること |
  |---|---|---|
  | `legacy-webview` | `browserWindowWebView` が 3 でない (キーが無いときも) | 旧式の WebView になり、C / C++ と Python が動かず、SEB の記録も残らない |
  | `content-filter` | `URLFilterEnableContentFilter` が true | 旧式の WebView に戻る |
  | `downloads` | `allowDownloads` か `allowDownUploads` が false | 答案の ZIP を保存できない |
  | `uploads` | `allowUploads` が true でない (キーが無いときも。既定は不許可) | 答案の添付も、問題のファイルの選択もできない |
  | `screen-capture` | `allowScreenCapture` か `browserMediaCaptureScreen` が true | macOS のアセスメントモードが使われない |
  | `start-url` | `startURL` が editor と同じ origin で、パスが `/seb` でも `/seb/…` でもない | C / C++ と Python が動かない |
  | `url-filter` | `URLFilterEnable` が true で、要るホストのどれかを許す規則が無い | 実行か人間確認が止まる |

  - `sendBrowserExamKey` は見ない。`startURL` が別の origin (Moodle など) のときも警告しない (試験はリンクから開く。§4.7)
  - `url-filter` が見るのは、editor のホスト・`challenges.cloudflare.com`・試験の `languages` の実行が使う配信元 (`packages/code-runtime/src/origins.ts`)。`URLFilterRules` のうち `active` が true で `action` が 1 (許可) の規則の `expression` を、`regex` が true なら `https://<ホスト>/` への正規表現、そうでなければ SEB の書式 (スキームは省ける。`*` はどの文字列にも合う。先頭が `.` でなければサブドメインも含む) として読む。ホスト単位で見て、ポート・パス・止める規則は見ない。API のホストは作問画面が知らないので、文言で案内する
- 署名鍵・監督コードは試験定義にも教材フォルダのどこにも書かない。鍵は書き出しのときに入力し、監督コードは書き出し後の控え (`proctorMemo`) で残す。書いてよいのは、監督コードを使うかどうか (`proctorCode`) だけ

**共通の規則**:

- `format` が知らない値 (新しい版) のファイルは開かず、上書き保存もしない。アプリが書き戻すときは変えたキーだけを更新し、コメントと未知のキーを残す (最上位の未知のキーのこと。試験定義の `input` の中の未知のキーは、上のとおり誤り)
- 参照パスは、それを書いた定義ファイルからの相対パスで、区切りは `/`。絶対パスと、開いたフォルダの外に出るパス (`..` で出る) は拒否する
- 保存の前に、読み込んだときの `lastModified` と今の値を比べ、変わっていれば上書きせずに知らせる
- 開いたフォルダのハンドルは、セッション DB とは別の IndexedDB に保存し、再訪時に権限を確かめて開き直す

**配布物 (`ExamBundleProblem`, §4.9) への写像**:

| 教材 | 配布物 | 備考 |
|---|---|---|
| 問題定義の `id` | `problemId` | 試験内で重複したら書き出さない |
| `statement` の内容 | `statement` | |
| `starter` の内容 | `starter` (`filename` = starter の basename、`language` = 拡張子から) | 試験内で `filename` が重複したら書き出さない (授業モードは filename で問題を引く) |
| `public: true` のケース | `examples` (`{ name, stdin, stdout }`) | |
| 試験定義の `seb` の Config Key (#1605) | `exam-package@2` の `seb.configKeys` | `.seb` そのものは配らない |
| `materials` の内容 (#1256) | `tcclass/2` の `materials` (`path` = basename、中身はバイト列のまま) | `.tcexam` には書き出さない (§4.8.1) |
| `title`・`hints`・`solutions`・非公開のケース・`match` | (配らない) | |

採用問題の参照ファイルが 1 つでも見つからなければ、問題とパスを示して書き出さない (黙って除外しない)。配布物の形・正準化・ハッシュは §4.9 のままで、教材フォルダの導入で変わらない。

### 4.11. 新形式に共通の式 (#810 段階 A、ADR-0053)

legacy 1.2.0 (§4.2〜§4.7) の後継になる新形式の、版によらない部分。[ADR-0053](adr/0053-versioned-verification-contracts.md) §3 のとおり、仕様の種類と版をドメイン分離された正準な起点と、そこからのハッシュチェーン・署名付きの証拠に結び付ける。いま書いて読む新形式は `typing-proof@2` (§4.12) だけで、この節の式と検査をそのまま使う。実装は `packages/shared/src/specs/typingProofV1/` の純関数 (名前の `V1` は、この式を決めた版。`@2` も同じ関数を呼ぶ)。

**`typing-proof@1` は読まない** (#1403、[ADR-0069](adr/0069-typing-proof-v2-contents-and-rollout.md) 決定 8)。PoSW を持つ最初の新形式で、beta 版にだけ載り、正式版には載せなかった。2026-12-26 に、残したい記録が無いことを確かめて、書き手・検証器・workers の発行を外した。

- `typing-proof@1` の proof と `exam-package@1` の問題パッケージは「対応していない版」になる (§6.5.1。改ざんとも、壊れたファイルとも扱わない)。`session-token@1` は 401、`proofSpec: "typing-proof@1"` の要求は 400 で断る
- 式の固定ベクタ (`fixtures/spec-vectors/typing-proof-1/`) と凍結 proof (`fixtures/frozen-proofs/typing-proof-1/`) は消さず、作り直さない。「対応していない版」と答えることの検査に使う
- 保存に残った `typing-proof@1` のタブを editor が開くと、続きは書かずに、コードを `unprovenContents` (§5.4.1) に残して知らせ、タブは新しい記録で空から始める

**legacy のタブ**: #937 以降の editor は legacy で新しく書かない。legacy の token を新しく取らず、legacy の `.tcexam` は「作問画面で書き出し直す」と表示して開かない。切り替えより前に作られて復元された legacy のタブは legacy のまま記録を続ける (#916 の決定 3)。workers が legacy の発行をやめた (#938) ので、そこから先の署名 cp は付かない (手持ちの token を送ると 401 になり、そのタブの署名を止める)。それまでに得た署名は残る。そのため移行中は、1 つの ZIP に違う仕様の proof が混ざりうる (どちらも同じ検証器が proof ごとに仕様を見分けて検証する)。legacy で書く editor は dev で上書きしたときだけ (本番では切り替えられない)。その legacy のタブも legacy の token を取らず、root は未アンカー・署名 cp 無しで記録する (#963)。legacy の入口の置き換えは #811。

legacy 1.2.0 との違い: root が区切り無しの文字列連結 (`fp ‖ nonce ‖ …`) でドメイン分離が無いこと、`typingProofHash` が素の `JSON.stringify` (キー順に依存し、`version`・`mode` を含まない) であること、token と署名 cp が `version: 1` と `poswIterations` を照合するだけであることを、下の式と §4.12 の式で置き換える。

#### 正準化 C

`C(value)` は RFC 8785 (JCS) と同じ出力の文字列: object のキーを UTF-16 コード単位の順に並べ、数は ECMAScript の Number の文字列化 (`1e21` → `1e+21`、`0.1 + 0.2` → `0.30000000000000004`、`-0` → `0`、`1e-7` → `1e-7`)、文字列は `JSON.stringify` のエスケープ。legacy の `deterministicStringify` と同じ出力になるが、整数の形のキー (`"2"`・`"10"`) だけは並びが違う (`deterministicStringify` は JS の列挙順 = 数の昇順、C は UTF-16 の順)。仕様の payload に整数の形のキーは無い。

許す値は plain object (prototype が `Object.prototype` か null)・配列・整形式の文字列・有限の number・boolean・null だけで、次は**拒否する** (黙って落とすと違う入力が同じ hash になる): `undefined` の値 (object の値・配列の要素)・配列の穴・`toJSON` を持つ object (`Date` を含む)・plain でない object (`Map`・class のインスタンスなど)・`NaN` / `±Infinity`・lone surrogate を含む文字列やキー・bigint・function・symbol (値・キー)・循環。JCS のライブラリは使わない。

#### ドメイン分離 hash

`H(tag, body) = SHA-256(UTF-8(C([tag, body])))` (小文字 hex)。タグが kind と版を運ぶので、別の用途・別の版の body を同じ hash に読み替えられない。タグの一覧は §4.12。

#### 共通の式と値

```text
finalContentHash = SHA-256(UTF-8(content))       // タグを付けない素の hex (legacy の computeHash と同じ)
fingerprintHash  = SHA-256(UTF-8(C(fingerprint.components)))  // タグを付けない素の hex (#914)
```

- **root の入力**: `mode` は `casual` / `class` / `assignment` / `exam`。`mode === "exam"` ⇔ `anchor.type === "exam"`。`fingerprintHash`・`nonce` (32 byte)・`serverNonce`・`packageHash`・`problemContentHash` は 64 桁の小文字 hex。`startToken` は監督コードの正準形 (`canonicalizeStartToken` の出力。Crockford Base32 の大文字 1〜64 文字)、`problemId` は 1〜200 文字。キー集合は root の入力・anchor の種類ごとに完全一致を要求する。exam の root は legacy の v1 / v2 の区別を持たず、`problemContentHash` は常に必須
- **E⁻**: event のうち hash の対象。legacy の `pickHashedEventFields` と同じ 9 項目 (`sequence`・`timestamp`・`type`・`inputType`・`data`・`rangeOffset`・`rangeLength`・`range`・`previousHash`) に、`@2` が `edit` を足す (§4.12)。`previousHash` は常に 64 桁の hex (event #0 は root)。`timestamp` は浮動小数の ms のまま (正準化で表記が決まる)
- **fingerprintHash**: `computeFingerprintHashV1(components)` = `SHA-256(UTF-8(C(components)))`。legacy (`verifyInitialHashRoot`) は `JSON.stringify` と `deterministicStringify` の 2 通りを受けるが、新形式は正準化 C の 1 通りだけ。`components` は object で、中身の項目は問わない (C が受けない値は拒否する)
- **最終 hash**: `metadata` は legacy の `typingProofData.metadata` と同じ 9 項目で、`bulkInsertEvents` も必須。mode・anchor・言語は入れない (root とチェーンが正本で、検証器が導いて proof の最上位の申告値と照合する。#914)

#### 言語の記録 (#731)

言語の決定と変更はイベント `languageSet` でチェーンに載せる: `{type:"languageSet", inputType:null, data:{language}, rangeOffset:null, rangeLength:null, range:null}`、`language` は `^[a-z][a-z0-9+#-]{0,31}$`。内容を持つ最初のイベント (`contentChange`・`contentSnapshot`・`externalInput`・`templateInjection`・`codeExecution`・`terminalInput`。定数 `CONTENT_EVENT_TYPES_V1`) より前に 1 件以上要り、言語を変えるたびに 1 件足す。言語の履歴は events 列から `deriveLanguageHistoryV1` が導く (`languageSet` の sequence と言語の列。形の違反は `language-set-malformed`、内容より前に無ければ `language-missing-before-content`)。検証器は、最上位の `language` が履歴の最後と一致すること (`declarations` の `language-mismatch`) と、試験の許可言語を履歴の全体で照合すること (§6.4 手順 5c) を見る (#914)。`languageSet` は `EventType` にあるが、許すイベント型は仕様ごとの定数 (`specs/eventTypes.ts`) で、legacy 1.2.0 の一覧 (`LEGACY_1_2_0_EVENT_TYPES`) には入れない (legacy の構造検査を緩めない)。

#### token・署名 cp

payload のキーは §4.12。ここは版によらない規則だけ。

- キー集合の完全一致を要求する (未知のキー・欠落は拒否)。照合の順は kind → specVersion → proofSpec → キー集合 → 各項目の形 (`sessionId` / `tabId` は `^[A-Za-z0-9._-]{1,200}$`、hash は 64 桁の hex、時刻は `Date.parse` で読める 40 文字以下)
- 署名は ECDSA-P256 / SHA-256 over `UTF-8(C(payload))`、envelope は legacy と同じ形 (`{payload, signature, keyId, algorithm:"ECDSA-P256"}`、署名は IEEE P1363 の r‖s の hex)。kind が違うので、cp の署名を token として (と逆に) 使えず、legacy の token / cp は新仕様の検査に通らない
- 署名 cp の時刻の照合 (post-hoc、#939): 検証器は legacy と同じ規則 (§6.2 Layer 6、#320) で、検査をすべて通った署名 cp の `serverTimestamp` とそれが指すイベントの `event.timestamp` を任意の 2 点で照合する (許容差 `max(60s, 1%)`)。token が検証済み (`sessionAnchor` が `pass`。root も検証済み) のときだけ、その `issuedAt` と最初のイベントの時刻を基点に含める。照合は legacy と同じ関数 (`computeTemporal`) で、結果は共通の結果の `detail.signedCheckpoints.temporal` (legacy の `SignedCheckpointsVerificationResult.temporal` と同じ形。署名 cp が無ければ null)。整合性と `valid` には混ぜず、三層保証の時刻アンカー層 (`postHocSuspected` なら `partial`) だけが読む

**workers の発行経路** (#915・#1142): `/api/session/start` は body の `proofSpec` で発行する仕様を選ぶ。`typing-proof@2` は `session-token@2` (shared の `issueSessionTokenV2`)、省略とそれ以外 (`legacy-typing-proof@1.2.0`・`typing-proof@1` を含む) は 400 (#938)。`/api/checkpoint/sign` は token の種類 (`sessionTokenSpecOf`: `kind:"session-token"` なら `specVersion` と `proofSpec` の組が `2`・`typing-proof@2`、`kind` が違って `version:1` なら legacy。発行できる仕様でなければ 401) で検証器 (`verifySessionTokenV2WithRegistry` は検証器の session token の検査と同じ順: registry で keyId → 署名と形 → `issuedAt` で鍵の有効期間) と署名 (`signCheckpointV2`) を選び、cp の種類をクライアントに選ばせない (送られた `proofSpec` が token と違えば 400、KV の record と違えば 409 の `SPEC_MISMATCH`)。環境・sessionId・30 日の期限の判定は、どの仕様の token にも同じに掛ける。legacy の発行は、editor の切り替え (#937) を含む最初の正式版の次の版で撤去した (#938。詳細は packages/workers/docs/api.md)。

#### 問題パッケージ

- 署名の対象は `UTF-8(C(core))` (ECDSA-P256)。core のキー集合は core・`kdf`・`kdf.params`・`cipher`・`allowed` のどれも完全一致 (core の項目は §4.12)
- KDF は Argon2id、暗号は AES-256-GCM に固定 (ファイルが方式を選ばない)。監督コードなしの試験 (§4.7) の params は、下の値域の下限に固定する。params の値域 (両端を含む整数): `memKiB` 256〜1,048,576、`iterations` 1〜16、`parallelism` 1〜4。既定 (65536 / 3 / 1) とテスト用の極小値 (256 / 1 / 1) の両方が入る。salt は 16 byte、IV は 12 byte の hex、`ciphertext` はパディング付きの base64、`allowed.languages` の各要素は言語の文字種
- ファイルは `{ ...core, signature }` (`core` は上の署名 core、`signature` は 64 byte の小文字 hex)。平文は `tcexam-exam/1` の N 問バンドルだけを封印し (legacy の単一問題の生 Markdown は受けない)、各問題の `problemContentHash` は `computeBundleProblemHash`。core の `problemId` はバンドルの固定ラベルで、実際の問題は proof の `exam.problemId` でバンドルを引いて問題の hash で守る (legacy の v2 と同じ)。shared の `buildExamPackageV2` (封印と署名) / `parseExamPackageV2` (untrusted な JSON を読む。署名は見ない) / `verifyExamPackageFileV2WithRegistry` / `decryptExamPackageV2` (監督コードで復号してバンドルを返す) が持つ。Argon2id と AES-256-GCM の処理は legacy の `.tcexam` と同じ関数 (`sealExamPlaintext` / `openExamCiphertext`)。

#### 書き手 (shared の TypingProof)

`TypingProof.initializeV2` (§4.12) で初期化すると、以後の記録と書き出しは新形式の式を使う (legacy の `initialize` / `initializeExam` / `initializeAnchored` は変えない。1 つのインスタンスで仕様を混ぜない)。

- fingerprintHash は書き手が `fingerprintComponents` を JSON に通した値 (書き出す値。`undefined` の項目は落ちる) から `computeFingerprintHashV1` で導く (呼び出し側は hash を渡さない。legacy の `JSON.stringify` の hash とは別の値)。状態の復元 (`fromSerializedState`) は、新形式の状態で導いた値と違う hash を拒否する (状態に保存した作成時の fingerprint があればその値に、無い旧い状態では渡された復元時の値に掛ける。#944)
- `nonce` は 32 byte の乱数。`anchor` の元は `none` / `session` (token の envelope と、root に焼く `serverNonce`) / `exam` (packageHash・examId・problemId・variant・startToken・problemContentHash)
- `recordLanguageSet(language)` で言語を記録する。内容を持つイベントを `languageSet` より前に記録しようとすると `recordEvent` が拒否する (fail-closed)
- 状態の保存 (`SerializedProofState` / `LightweightProofState`) は、記録の仕様 `spec` を持ち、仕様の違う状態は復元しない。初期化したときの fingerprint (`fingerprint: {hash, components}`) も仕様によらず保存し (legacy も。#944)、復元はそれを使って、復元時に集め直した fingerprint で置き換えない (root はその hash に束縛されるので、ブラウザの構成が変わった後に復元しても root と食い違わない)。項目の無い旧い状態だけ、従来どおり復元時の値で復元する

**未署名 cp の `contentHash`**: `SHA-256(UTF-8(C(event.data ?? null)))` (常に 64 桁の hex)。legacy は文字列なら `SHA-256(data)`、object なら素の `JSON.stringify`、data が無ければ空文字列で、新形式の署名 cp の payload (64 桁の hex を要求する) と合わないので、同じ意味 (cp を打った event の data) を正準化して固定した。

#### 保証の限界

- **未署名のチェーンは再計算できる**: root・event・最終 hash はどれも鍵を使わないので、仕様を知る者は任意の内容でチェーンを一から作り直せる。版の束縛 (タグ・`kind`・`specVersion`) が防ぐのは、既存の証拠を別の仕様・別の版に読み替えることで、**版の束縛だけで真正性は得られない**。時刻と真正性は署名 (token・署名 cp・問題パッケージ) と、それを検証する信頼する鍵が担う (ADR-0053 §3)
- legacy 1.2.0 の proof にこの仕様の保証は後付けできない (§6.5.2)

### 4.12. 新仕様 typing-proof@2 の式 (#1140、ADR-0068 / ADR-0069)

いま書いて読む新形式 (共通の式は §4.11)。[ADR-0068](adr/0068-threat-model-and-drop-posw.md) 決定 4 のとおり PoSW を持たず、[ADR-0069](adr/0069-typing-proof-v2-contents-and-rollout.md) のとおり編集の原因 `edit` と、検索・置換・SEB・撮影の失敗・署名 cp の受領のイベントを足す。

**いまあるのは、この節の式・payload・入力の検査 (`packages/shared/src/specs/typingProofV2/` の純関数)、`exam-package@2` のファイルの読み書き (`packages/shared/src/exam/examPackageV2.ts`。#1172)、検証器 (`specs/typingProofV2Verifier.ts`。#1141。登録済みで、公式の Web と CLI が `typing-proof@2` の proof を検証する = §6.5)、workers の token と署名 cp の発行 (#1142。下の「workers の発行経路」)、書き手 (shared の `TypingProof.initializeV2`。#1175。下の「書き手」)、editor の記録 (#1175・#1143・#1147)、/author の書き出しと editor の取込 (#1144)。** 新しいタブの既定は #1386 から `typing-proof@2` で、試験の既定も #1402 から `exam-package@2` (/author が書き出す) と `typing-proof@2` (editor が開いて記録する)。編集の原因・検索と置換・撮影の失敗・環境の確認と、そこから数えた答案の文字の由来は、公式の Web と CLI が表示する (#1145・#1146。§6.5.5)。署名 cp の受領から読める時刻の範囲も、どちらも表示する (#1147。§6.5.5)。SEB の記録と問題パッケージの Config Key の照合もある (#1053。§6.4)。editor は SEB を指定した `exam-package@2` を開き、SEB の外で開いたら `sebAbsent` を記録する (#1054。下の「editor の SEB モード」)。SEB の中で受けたら、workers が `seb-attestation@1` に署名し、editor がチェーンに記録する (#1052。下の「SEB の中で受けた記録の手順」)。

**式と検査は、固定ベクタ `packages/shared/src/__tests__/fixtures/spec-vectors/typing-proof-2/` (作り直さない) で凍結した** (2026-12-20)。式・キー集合・値の一覧 (`edit.kind` など) を変えるなら、新しい specVersion を割り当てる。`exam-package@2` の core は、入力条件の形が決まるのを待って、別の固定ベクタで凍結した (2026-12-26。#1402。下の「問題パッケージ (exam-package@2)」)。

下に書いていないものは §4.11 のとおり: 正準化 C、ドメイン分離 hash `H(tag, body)`、`finalContentHash`・`fingerprintHash` の式、`mode` の値と anchor の形、`metadata` の 9 項目、言語の記録 (`languageSet`)、署名の方式と envelope の形、cp の `contentHash`、保証の限界。

#### 識別子と組み合わせ

| 仕様 | `kind` | `specVersion` | 対象 |
|---|---|---|---|
| `typing-proof@2` | `typing-proof` | 2 | proof (root・イベントチェーン・最終 hash) |
| `exam-package@2` | `exam-package` | 2 | 問題パッケージ。署名の対象に `seb` と `input` を足す |
| `session-token@2` | `session-token` | 2 | セッション開始トークン |
| `signed-checkpoint@2` | `signed-checkpoint` | 2 | 署名チェックポイント |
| `seb-attestation@1` | `seb-attestation` | 1 | SEB の中で受験したことの署名付きの記録 |

| proof | 問題パッケージ | token | 署名 cp | SEB の記録 |
|---|---|---|---|---|
| `typing-proof@2` | `exam-package@2` | `session-token@2` | `signed-checkpoint@2` | `seb-attestation@1` |
| legacy 1.2.0 | `.tcexam` (`formatVersion` 1) | `version: 1` | `version: 1` | なし |

組めるのは同じ行の中だけで (`@2` の行は定数 `TYPING_PROOF_V2_COMPANION_SPECS`)、行をまたぐ組は、署名が正しくても拒否する。問題パッケージは root の `anchor.packageSpec` で、token・署名 cp・SEB の記録は payload の `specVersion` と `proofSpec` で見分ける。

#### タグ

| 用途 | タグ |
|---|---|
| root | `typedcode:typing-proof@2:root` |
| event の hash | `typedcode:typing-proof@2:event` |
| 最終 hash | `typedcode:typing-proof@2:final` |
| 署名 cp の連鎖 | `typedcode:signed-checkpoint@2:link` |
| 受け取った署名 cp の hash | `typedcode:signed-checkpoint@2:envelope` |
| 問題パッケージの packageHash | `typedcode:exam-package@2:core` |

#### 式

```text
root          = H(":root", {mode, fingerprintHash, nonce, anchor})
  anchor      = {type:"none"}
              | {type:"session", serverNonce}
              | {type:"exam", packageSpec:"exam-package@2", packageHash, startToken, problemId, problemContentHash}
h_i           = H(":event", E⁻)                  // PoSW は無い
finalHash     = H(":final", {initialEventChainHash, finalEventChainHash, finalContentHash, fingerprintHash, nonce, metadata})
linkHash      = H("typedcode:signed-checkpoint@2:link", payload)
envelopeHash  = H("typedcode:signed-checkpoint@2:envelope", {payload, signature, keyId, algorithm})
```

(`":root"` などはタグ `typedcode:typing-proof@2:root` の略。)

- **root の入力**: §4.11 と同じ検査で、exam の anchor は `packageSpec: "exam-package@2"` だけを受ける
- **E⁻**: §4.11 の 9 項目 (`sequence`・`timestamp`・`type`・`inputType`・`data`・`rangeOffset`・`rangeLength`・`range`・`previousHash`) に `edit` を足した 10 項目。欠けた項目は null とみなす (`contentChange` の `edit` だけは必須)
- **`posw` のキーを持つイベントは、値によらず拒否する** (null や空の object でも)。`description` のような hash の対象に無い項目は黙って落とすが、`posw` を落とすと、計算していない PoSW を持っているように見せられるため
- `edit` と、下の表にあるイベントの `data` は、event の hash を計算する入口で検査する。形の合わないイベントは hash を計算できないので、書き手は記録できず、検証器ではチェーンの失敗になる

#### 編集の原因 `edit`

`contentChange` では必須で、ほかの型では null。キー集合は完全一致を要求する。

| キー | 値 |
|---|---|
| `kind` | 下の表のどれか |
| `group` | 0 以上の整数。1 回の変更イベントに 1 つの番号を振り、複数カーソルや「すべて置換」の編集は同じ番号になる。IME の変換の途中のように 1 回の操作が複数の変更イベントに分かれるときは、別の番号になる |
| `replacementSource` | 置換の文字列の出どころ。`kind` が `replace` / `replaceAll` のとき `typed` / `pasted` / `internal` / `mixed` / `unknown` のどれかで、それ以外の `kind` では null |

| `kind` | 操作 |
|---|---|
| `type` | 打鍵 |
| `composition` | IME の変換と確定 |
| `paste` / `cut` | 貼り付け / 切り取り |
| `delete` | Backspace・Delete と、単語・行の端までの削除 |
| `drag` | エディタの中のドラッグでの移動・複製 |
| `drop` | エディタの外からのドロップ |
| `replace` / `replaceAll` | 検索・置換の窓の「置換」/「すべて置換」 |
| `suggest` / `snippet` / `inlineCompletion` | 補完 / スニペット / インライン補完の確定 |
| `codeAction` | クイックフィックスの適用。今の Monaco では名前の変更などと見分けられないので、editor は記録しない (クイックフィックスは `unknown` になる)。見分けられるようになったとき、版を上げずに使えるように値だけを置く |
| `command` | そのほかの編集コマンド (Tab・行の移動・コメント・整形など) |
| `undo` / `redo` | 取り消し / やり直し (元の操作の種類より先に見る) |
| `program` | プログラムからの編集 (`setValue`・`applyEdits`・改行コードの変更) |
| `unknown` | 上のどれとも決められない編集 (名前の変更と、今はクイックフィックスを含む) |

決められないときは `unknown` にし、文字列の形から推定した値を入れない。`edit` は editor の申告で、改造した editor は偽れる (ADR-0068 の表の 9 行目)。

#### イベントの `data`

許すイベント型は、legacy 1.2.0 の全型と `languageSet` (§4.11)、下の表の上の 6 つ (定数 `TYPING_PROOF_V2_EVENT_TYPES`)。6 つはどれもコードの編集ではなく、`inputType`・`rangeOffset`・`rangeLength`・`range`・`edit` は null でなければならない。`data` のキー集合は、7 つとも完全一致を要求する。表に無いイベントの `data` は、式では検査しない。

| イベント | `data` |
|---|---|
| `searchPerformed` | `query`・`querySource`・`regex`・`matchCase`・`wholeWord` |
| `replacePerformed` | `searchPerformed` の 5 つと、`replacement`・`replacementSource`・`preserveCase`・`group`・`matchCount` |
| `sebAttestation` | `seb-attestation@1` の envelope (`payload`・`signature`・`keyId`・`algorithm`)。SEB の中で受けた記録で、Config Key との照合は §6.4 |
| `sebAbsent` | 空の object。SEB の指定がある問題を、SEB の外で開いた記録 (editor は開くたびに記録する。下の「editor の SEB モード」) |
| `screenshotFailed` | `captureType`・`reason` |
| `checkpointReceived` | `checkpointIndex`・`envelopeHash` |
| `environmentProbe` | `webdriver`・`automationGlobals`・`editorAssist`・`trigger`・`status` |

- `query`・`replacement` は `{text, length}`。`text` は先頭の 1,000 文字まで、`length` は元の長さで、どちらも UTF-16 のコード単位で数える。1,000 文字目と次の文字がサロゲートの組なら、1 つ手前の 999 文字で切る (片方だけのサロゲートは正準化 C が拒否する)。検査は長さの組も見る: `length` が 1,000 以下なら `text` の長さと等しく、超えるなら `text` は 1,000 か 999 文字。切り詰めは `truncateRecordedTextV2` が行う
- `querySource`・`replacementSource` は `edit.replacementSource` と同じ 5 つの値で、null は許さない。`regex`・`matchCase`・`wholeWord`・`preserveCase` は真偽値
- `group` は、その置換による編集の `edit.group` と同じ番号 (0 以上の整数)。`matchCount` は一致の数で、1 以上の整数か、数えられなければ null。隣り合う一致は 1 つの編集にまとまるので、編集の数とは一致しないことがある
- `reason` は `frame-unavailable` / `encode-failed` / `share-ended` / `other` のどれかで、例外の文面は入れない。`captureType` は `screenshotCapture` と同じ撮影の契機で、1〜200 文字の文字列であることだけを見る (契機の種類が増えても版を上げない)
- `checkpointIndex` は 0 以上の整数、`envelopeHash` は受け取った署名 cp の、上の式の hash。payload だけなら発行の時刻を推し量って先に計算できるので、workers の秘密鍵が無いと作れない署名まで含める
- `environmentProbe` は 5 つのキーがどれも必須。`trigger` は `start` / `resume` / `visible` / `periodic`、`status` は `ok` / `failed`。`webdriver` は真偽値か null、`automationGlobals` は文字列の配列、`editorAssist` は object か null (中身の版は宣言自身の `schema` が持つ)

#### token・署名 cp・SEB の記録の payload

- `session-token@2`: `{kind:"session-token", specVersion:2, proofSpec:"typing-proof@2", sessionId, serverNonce, fingerprintHash, issuedAt, turnstileVerified, hostname, action}` (legacy の項目から `version` と `poswIterations` を除いた)
- `signed-checkpoint@2`: `{kind:"signed-checkpoint", specVersion:2, proofSpec:"typing-proof@2", sessionId, tabId, checkpointIndex, eventIndex, initialEventChainHash, chainHash, contentHash, previousSignedCheckpointHash, totalEventsSincePrevious, clientTimestamp, serverTimestamp, firstSeenAt}` (同上)
- `seb-attestation@1`: `{kind:"seb-attestation", specVersion:1, proofSpec:"typing-proof@2", sessionId, chainHash, url, nonce, configKeyHash, browserExamKeyHash, serverTimestamp, environment}`。`chainHash` は nonce を求めた時点のチェーンの先頭の hash (イベントの hash か root)。`chainHash`・`configKeyHash` は 64 桁の小文字 hex、`browserExamKeyHash` も同じで無ければ null、`url`・`nonce` は 1〜2,048 文字、`environment` は署名した鍵の環境の名前で、`^[a-z][a-z0-9-]{0,63}$` であることだけを見る (鍵の環境は後から増えるので、値の一覧には縛らない)
- キー集合の完全一致・照合の順・項目の形は §4.11
- 署名の対象は `UTF-8(C(payload))` (ECDSA-P256 / SHA-256)。`specVersion` と `proofSpec` が署名の対象に入るので、別の版の payload の識別子だけを `@2` に書き換えると、項目の検査か署名で落ちる
- 署名 cp の連鎖: `previousSignedCheckpointHash` は、前の cp の payload の `linkHash` (最初の cp は null)

**workers の発行経路**は、`session-token@2` と `signed-checkpoint@2` が §4.11、`seb-attestation@1` が次の節。

#### SEB の中で受けた記録の手順 (#1052)

SEB の JS API は、Config Key そのものではなく `SHA-256(ページの URL + Config Key)` だけを返す (式は §6.4)。workers が出した使い捨ての値 (nonce) をページの URL に入れて読むことで、その値が「nonce の発行の後に、その URL について」計算されたものだと後から言えるようにする ([ADR-0064](adr/0064-seb-mode-with-config-key-attestation.md) 決定 3)。

1. editor が、タブのチェーンの先頭の hash (確定した最後のイベントの hash。イベントが無ければ root) を `POST /api/seb/nonce` に送り、nonce を受け取る
2. editor が、nonce を今のページの URL のクエリ `sebNonce` に入れる (`history.pushState`。再読み込みはしない)。ほかのクエリは 1 文字も変えない
3. editor が `SafeExamBrowser.security.updateKeys` を呼び、`security.configKey` が URL を変える前の値から変わるのを最大 2 秒待つ。macOS の SEB 3.7.2 は callback を呼ばないので、終わりは値の変化で知る。変わらなければその回はやめる (前の URL の値を送ると、正しい受験が「合わない」になる)
4. editor が、fragment を除いた URL と読んだ値を `POST /api/seb/attest` に送る。workers が次の検査をして、`seb-attestation@1` に署名する
5. editor が URL から nonce を外し (成否によらない)、返った envelope を `sebAttestation` としてそのタブのチェーンに記録する。途中でチェーンが伸びてもよい (検証器が求めるのは、`chainHash` が記録より前にあること)

**nonce の形** (`packages/shared/src/specs/typingProofV2/sebNonce.ts`): `base64url(UTF-8(C(payload))) + "." + base64url(署名)`。URL で書き換わらない文字だけでできている。payload は `{kind:"seb-nonce", specVersion:1, proofSpec:"typing-proof@2", sessionId, chainHash, issuedAt, random, keyId}` で、`random` は 16 byte の乱数の小文字 hex、署名は cp と同じ鍵・同じ方式。workers は発行した nonce を覚えない (KV にも Durable Object にも触れない)。長さは 1,024 文字までで、記録の `url` の上限 2,048 文字のうち 1,000 文字は、ページの URL に残る。

**`/api/seb/attest` の検査**: 本文の形 → `session-token@2` (形・署名・鍵の環境・30 日の期限。§4.11 と同じ。ほかの種類の token は拒む) → 要求の頻度 → nonce (形・今の署名鍵のものか・署名・期限) → nonce と token の `sessionId` が一致 → URL の origin が CORS の許可リストにあり、資格情報 (`user:pass@`) を含まない → クエリの `sebNonce` がちょうど 1 つで、送られた nonce と同じ。記録の `sessionId` は token の、`chainHash` は nonce の、`environment` は署名した鍵の registry のエントリの値で、`serverTimestamp` は workers の時計。**期限は発行から 2 分** (`SEB_NONCE_TTL_MS`)。発行の時刻が 5 秒より先の未来なら拒む。

**記録する時**: SEB を指定した試験・授業・課題を SEB の中で開いたとき (`inside`)、起動のたびに、そのときあるタブごとに 1 回。授業・課題 (§4.8.3) では、起動の後に作ったタブと、開き直した「削除したファイル」にも 1 回ずつ。URL はページに 1 つなので、タブを 1 つずつ順に進める。届かない・5xx・429 のときは間隔を延ばして取り直し、送り直しても通らない拒否ならその起動ではやめる。**受験・解錠・入力・書き出しは待たせず、画面にも出さない** (ADR-0006。記録が付かなければ、採点側で `seb-not-recorded` になる)。nonce を URL に残したまま読み込み直したときは、起動のはじめに外す。

**この記録で言えないこと**:

- **SEB で受けたことの証明ではない**。Config Key は .seb ファイルから計算できるので、それを知る人は、SEB の外でも、出された nonce の URL から正しい `configKeyHash` を作って署名させられる。workers は期待する Config Key を知らず、照合もしない (照合は採点側。§6.4)
- **期限の中の使い回しは防がない**。workers は使った nonce を覚えないので、同じ nonce で 2 分の間に何度でも署名を求められる。ただし、記録は nonce を求めた時点の `sessionId` と `chainHash` に縛られ、別の答案のチェーンには使えない (検証器が `chainHash` の位置を見る)
- 言えるのは「その時刻に、そのチェーンの続きを持つ editor の URL について、この値が届いた」ことまで。値を読んだページで答案が書かれたかは分からない

#### 書き手 (shared の TypingProof。#1175)

`TypingProof.initializeV2({mode, fingerprintComponents, anchor})` で初期化すると、以後の記録と書き出しはこの仕様の式を使う。下に書いていないことは §4.11 の「書き手」と同じ (fingerprintHash の導き方・`nonce`・`languageSet` より前の内容の拒否・状態に保存する作成時の fingerprint)。仕様ごとの違いは `typingProof/writerSpecs.ts` の 1 か所にまとめてある。

- **PoSW を計算しない**: Worker を受け取らず、起動もしない。イベントは `posw` のキーを持たない
- **`contentChange` は `edit` が要る**: `RecordEventInput.edit` が無い・形が合わない・`contentChange` でないイベントに付いている、のどれでも記録を拒み、チェーンも処理待ちも変えない。`edit` 以外に形を決めたイベント (`environmentProbe` など) の `data` も同じ入口で検査する。legacy の記録に `edit` を渡しても入口で落とすので、記録・保存・書き出しの形は変わらない
- **`nextEditGroup()`** が `edit.group` の番号を配る。呼ぶたびに次の番号を返し、0 から始める。復元した記録では、残っているイベントと記録待ちの最大の番号の次から続ける
- cp の `contentHash` は §4.11 と同じ式。署名 cp は `attachSignedCheckpointV2`、書き出しは `exportProofV2(content)` (§5.3)
- 状態の保存は `spec: "typing-proof@2"` と `typingProofV2` (mode と anchor の元)。別の仕様の状態は復元しない

**editor の記録** (#1175・#1143・#1147)。ここに書いた記録は `@2` のタブだけで、legacy のタブの記録は変わらない (例外は、下の「置換の欄への貼り付け」の、別のタブで貼った文字列での置換)。

- **編集の原因**: Monaco の 1 回の変更イベントにつき 1 つの番号を取り、その変更の `contentChange` すべてに同じ `group` を付ける。`kind` は、Monaco が変更イベントに載せる原因 (`detailedReasons`。公開の型に無い) と、undo / redo の印・composition への帰属から決める (`tracking/editReason.ts`)。Monaco の変更イベントを通らない内部の貼り付けの通知 (`insertFromInternalPaste`) は `unknown`
- **検索**: 検索語を使ったとき (次・前の一致へ移る、置換を実行する、欄を離れる、窓を閉じる) に `searchPerformed` を記録する。直前の記録と同じ条件なら、繰り返しても 1 件。空の検索語は記録しない
- **置換**: 置換がコードを変えたときだけ、その編集より前に、同じ `group` で `replacePerformed` を記録する。`matchCount` は、1 件の置換なら 1、「すべて置換」なら窓が数えた一致の数で、Monaco が数える上限 (19,999 件) に届いていれば null
- **文字列の出どころ**: 欄ごとに、打鍵・貼り付け・ドロップ・コードの選択からの自動入力を追う。貼ったもの・落としたものは、セッションの中の文字列なら `internal`、そうでなければ `pasted`。外部の文字列が混ざれば `mixed`、追った操作で説明できない値は `unknown`。欄の文字列を、セッションの中で書いた文字列としては扱わない
- **置換の欄への貼り付け**: 貼った時点では外部入力にしない (実行した置換の `edit.replacementSource` が外部入力になる)。検索の窓を読めないときは、今までどおり貼った時点で `externalInput` を記録する。legacy のタブは、貼った時点で `externalInput` を記録する。欄はタブで共有なので、そのタブにまだ記録していない外部の文字列 (出どころが `pasted` か `mixed`) で置換したときは、その編集より前に、欄の文字列を `externalInput` / `insertFromPaste` として 1 回だけ記録する (#1195)
- **撮影の失敗**: 共有中の撮影が失敗したら `screenshotFailed` を記録し、次の撮影は続ける。撮影中に来た要求が次の 1 回に合流するのは、失敗に数えない。撮れた画像を保存できなかったときは `other`
- **環境**: `environmentProbe` を、記録の開始 (`start`)・前の記録の再開 (`resume`)・タブへの復帰 (`visible`) で、そのつど確かめて記録する。後から作ったタブにも、起動のときの値を写さず、確かめ直した値を `start` で記録する。確かめる処理が失敗したら `status: "failed"` にし、取れなかった値だけを空 (null か空の配列) にする。定期の確認 (`periodic`) はまだ無い (#1025)
- 最初のイベントの cp は、タブが一覧に入ったところで署名に出す (§4.5)。取れなければ今までの再送に乗り、記録も画面も止めない。
- **署名 cp の受領** (#1147): 受け取った署名を cp に付け、その状態の保存が済んだら `checkpointReceived` を記録する。受領は無くても検証は落ちず、時刻の下界が 1 つ減るだけなので、正直な記録が落ちたり時刻の証拠が弱まったりする時は記録しない:
  - 同じ `checkpointIndex` の記録は 1 件だけ (応答が失われた再送・再読み込みの後も)。受領は cp の契機にならない (§4.5)
  - 応答が届いた時点で署名の待ち行列に続きがあれば記録しない。通信が戻ってまとめて署名されたときは、最後の 1 件だけになる
  - export が作った最後の cp の受領は記録しない (提出した後に、署名で覆われない末尾ができる)
  - 保存できなければ記録しない。先に記録すると、読み直した後に受領だけが残り、取り直した署名と食い違いうる。復元の後に受け取った envelope が記録と食い違えば、cp に付けずに捨てて再送する
  - 最後の cp から 20 秒 (§4.5 の間隔) を過ぎて届いた受領は、最新の 1 件だけをメモリに持ち、次の cp を作った直後に記録する。長い無操作の後の受領だけが末尾に付くと、署名で挟まれていない区間の上限 (§6.2 Layer 6) を超えるため。次の cp が export のものか、次の cp の前に記録が終わったら記録しない
  - 記録待ちのイベントがあるか、時計が最後のイベントの時刻を過ぎていなければ、同じく次の cp まで待つ。受領が末尾の時刻を先へ繰り上げ、記録の時刻が時計からさらに離れるため

#### 問題パッケージ (exam-package@2)

legacy の `.tcexam` (§4.7) の後継で、SEB の指定 `seb` と入力条件 `input` を持つ (ADR-0069 決定 7、[ADR-1017](adr/1017-signed-exam-input-conditions.md))。**固定ベクタ `packages/shared/src/__tests__/fixtures/spec-vectors/exam-package-2/` (作り直さない) で凍結した** (2026-12-26。#1402)。core の項目や値の範囲を変えるなら、新しい specVersion を割り当てる。

- 署名 core: `{kind:"exam-package", specVersion:2, examId, problemId, variant, kdf, cipher, releaseTime, deadline, allowed, seb, input, keyId, algorithm}`。`seb` と `input` 以外の項目の形は §4.11
- `seb` は null (SEB を求めない) か `{configKeys: string[]}`。キー集合は完全一致。`configKeys` は受験に使ってよい SEB の設定の Config Key の一覧で、1〜8 個、どれも 64 桁の小文字 hex。空の一覧と、同じ値の重複は拒否する
- `input` は null (何も指定しない) か `{externalText, assist}` (#1321)。どの階層もキー集合は完全一致で、両方が null の組は拒否する (「何も指定しない」の書き方を `input: null` の 1 つにするため)
  - `externalText`: null (指定なし)・`"allow"`・`"deny"`。外部からの貼り付けとドロップの可否
  - `assist`: null (指定なし) か `{completion, brackets, indent}` (3 つとも boolean)。`true` は今と同じ、`false` は切る。今より強い補助を表す値は無い
- `packageHash = H("typedcode:exam-package@2:core", core)`、署名の対象は `UTF-8(C(core))` (ECDSA-P256)。`seb` を null と一覧のあいだで書き換えても、Config Key を 1 文字変えても、`input` のどの値を書き換えても、署名の検証が落ちる
- ファイル・封印する平文・`problemContentHash` は §4.11
- **`seb` と `input` は暗号化しない側にあるので、監督コードを入れる前 (解錠の前) に読める**。Config Key は .seb ファイルから誰でも計算できる値で、秘密ではない。読み取り (`parseExamPackageV2`) は署名を見ないので、どちらも使う前に `verifyExamPackageFileV2WithRegistry` で出題者の署名を確かめる
- **版の違うファイルは「壊れたファイル」と分ける**: 読み手は、違う版のファイル (`exam-package@1` を含む) を `code: "spec-version-mismatch"` で拒否し、ファイルが名乗る版を `unsupportedVersion` (1 以上の整数) に載せる。`specVersion` が無い・整数でないなど、版の形をしていないファイルは壊れているので、`code` は同じでも `unsupportedVersion` は付かない。案内を分けるときは `code` ではなく `unsupportedVersion` の有無を見る
- **/author の書き出しと editor の取込 (#1144)**: /author の既定の出力で (#1402)、`seb`・`input`・`variant` は試験定義に書かれたとおりに入れる (#1605・#1321・§4.10。キーが無ければどれも null。`seb` は、指した `.seb` の Config Key 1 つ)。`exam-package@2` を開いた試験のタブは `typing-proof@2` で記録し、root の anchor の `packageSpec` は `exam-package@2` になる。知らない版 (3 以上) は「対応するより新しい形式」、読むのをやめた `exam-package@1` は「対応していない古い形式」と案内し、壊れたファイルと分ける (#1403)。`seb` が null でないファイルも開く (#1054。次の「editor の SEB モード」)
- **editor の SEB モード** (#1054、[ADR-0064](adr/0064-seb-mode-with-config-key-attestation.md) 決定 4・5): 試験の作業スペースで開く `exam-package@2` の `seb` が null でないときと、`-seb` の付いた授業・課題の作業スペース (§4.8.3) で、SEB の中か外かで振る舞いを変える。
  - **SEB の中か**: UA の `SEB/<版>` と、SEB の JS API (`window.SafeExamBrowser`) の両方があるとき (`app/browserSupport.ts` の `isInsideSafeExamBrowser`。エンジンは見ない)。どちらも偽装できるので、SEB で受けたことの保証にはしない (設定の値の照合は、署名つきの記録 `sebAttestation` = #1052 と §6.4 が受け持つ)
  - **決める時**: 起動時に 1 回だけ決め、起動後に変えない (授業の方針と同じ。#646)。授業・課題では URL だけを見る。試験で見るのは、入口から届いたファイル (解錠の前)、無ければ前に開いたファイル (再開) で、どちらもゲートが開けるものだけを数える。作業スペースの URL を直に開いたゲートで指定の違うファイルを選んだら、解錠の前に読み込み直して決め直す
  - **SEB の中 (SEB モード)**: `sebAttestation` を付ける (上の「SEB の中で受けた記録の手順」)。撮影・画面共有・フルスクリーンを求めず、記録もしない (能力で落とす。フォーカスと可視性の記録は残る)。別のページへ移る導線 (検証アプリ・GitHub・作者へのリンク、文の中のリンク) を出さない (SEB には戻るボタンが無い。SEB 用の入口 `/seb/…` でも同じ)
  - **SEB の外**: 締め出さない (ADR-0008 の「止めない」)。常時の警告を出し、能力は指定が無いときと同じ。`sebAbsent` を、上の「記録する時」と同じ機会に記録する。§6.4 は 1 件でもあれば `seb-opened-outside` にするので、重ねても判定は変わらない
  - 記録するのは SEB の記録を持つ仕様 (`typing-proof@2`) のタブだけ。`seb` を持てる `exam-package@2` のタブは常に `typing-proof@2` なので、legacy のタブが SEB を指定した試験を開くことは無い

#### editor の入力条件 (#1322・#1323、[ADR-1017](adr/1017-signed-exam-input-conditions.md))

- **決める時**: 試験のタブを開くとき (解錠か再開) に 1 回だけ決め、後から変えない。解錠では、出題者の署名を確かめたファイルの `input`。再開では、保存したファイルのうち、root の anchor の `packageHash` と一致するものの `input`
- **`externalText: "deny"`**: 外部からの貼り付け (キー・メニュー・コマンドパレット) と、文字列・ファイルのドロップを受け付けず、理由を画面に出す。置換の欄へ入れる時点でも拒む。検索の欄、答案どうしのコピーと貼り付け、日本語入力は対象外。**拒んだことも、拒んだ文字列も記録しない**
- **`null` と `"allow"`**: 受け付けて、外部入力として記録する (今までと同じ)
- **`assist`** (#1323): `false` の項目を切る。`completion` は候補・引数のヒント・インライン補完 (Ctrl+Space とコマンドパレットから呼び出しても出さない)、`brackets` は括弧・引用符・コメントの自動閉じと選択範囲の囲み、`indent` は改行したときの字下げ。受験者は戻せない。`null` と `true` の項目は今までと同じに働く。実際の状態は `environmentProbe` の `editorAssist` に残る
- **見せ方**: 指定した条件を、監督コードを入れる前の画面と、試験中の問題パネルに 1 行ずつ出す。指定が無ければ何も出さない
- **解錠の前の確認** (#1325、[ADR-1024](adr/1024-check-exam-environment-before-unlock.md)): 監督コードを入れる前の画面で、SEB の外で開いたか・自動操作の兆候があるか・確かめられたかを見て、伝えることがあるときだけ直し方と再確認を出す。解錠は止めない。結果は記録せず、証明に残るのは始めた後の `environmentProbe` と `sebAbsent` だけ
- **試験中の案内** (#1326、[ADR-1027](adr/1027-respond-to-exam-deviations-without-pausing.md)): SEB の外で受けている・禁止なのに外からの文字列が答案に入った・1 分に 3 回以上拒まれた、のどれかが続く間、画面の端に「もう一度確かめる」と「監督者に見せる内容」を持つ帯を出す。編集・実行・保存・提出は止めない。拒んだ回数は端末の中だけで数え、記録も送信もしない
- **確かめられない** (再開したが、保存したファイルを読めない・`packageHash` が合わない): 指定が無いときと同じに続け、確かめられないことを画面に出し続ける。編集・保存・提出は止めない
- 改造した editor には効かない。採点側の照合は §6.4

#### チェーンの中の記録と外の証拠の突き合わせ (#1141)

式と `data` の検査だけでは見られず、proof 全体を読む検証器が確かめること (`specs/typingProofV2Records.ts` の `checkChainRecords`)。食い違いは `chain` の検査の失敗にし、証拠の不足は失敗にせず `detail` (§6.5.3) に件数とイベントの番号で載せる。**証拠が欠けていることは、不正の証拠ではない。**

| 見つけたこと | 扱い |
|---|---|
| `checkpointReceived` が、同じ `checkpointIndex` の署名 cp の指すイベント (`payload.eventIndex`) 以前にある | 失敗 (`checkpoint-receipt-order`) |
| `checkpointReceived` の `envelopeHash` が、同じ `checkpointIndex` の署名 cp の `envelopeHash` と違う | 失敗 (`checkpoint-receipt-mismatch`) |
| `sebAttestation` を署名した鍵が registry に無い、鍵の有効期間が `serverTimestamp` を含まない、失効している | 失敗 (`seb-attestation-key-untrusted`) |
| `sebAttestation` の署名が合わない | 失敗 (`seb-attestation-invalid`) |
| `sebAttestation` の payload の `environment` が、署名した鍵 (`keyId` で引いた registry の鍵) の `environment` と違う | 失敗 (`seb-attestation-environment-mismatch`) |
| `sebAttestation` の `chainHash` が、この proof の、記録より前のイベントの hash でも root でもない | 失敗 (`seb-attestation-chain-mismatch`) |
| 置換の編集 (`kind` が `replace` / `replaceAll`) に、同じ `group` の `replacePerformed` が無い | 失敗にせず、`detail.replacements.unrecorded` に `group` と編集の番号を載せる |
| `checkpointReceived` の指す署名 cp が proof に無い | 失敗にせず、時刻の下界に数えない (`detail.checkpointReceipts.missingCheckpointEventIndexes`) |
| 受領した署名 cp・SEB の記録の鍵が、信頼しない環境のもの (#987) | 失敗にせず、数えない (どちらも `untrustedEnvironmentEventIndexes`) |

- **順序**: チェーンの連結 (hash と `data` の形) がすべて通った後で突き合わせる。連結が落ちたら記録の中身も信用できないので突き合わせず、3 つの `detail` は null にする。受領 → SEB の順に見て、最初に見つけた食い違いを `chain` の `code` にする
- **受領は順序を hash より先に見る**: envelope は自分の指すイベントの hash に依存するので、順序が逆の記録は hash も合わず、先に hash を見ると理由が分からない
- **署名 cp の検査が落ちた proof では、受領を突き合わせない** (比べる相手を信用できない。`detail.checkpointReceipts` は null)。失敗は `signedCheckpoints` の検査が伝える
- **SEB の鍵は署名 cp と同じ registry で引く**: 鍵 → 署名 → 有効期間 → `environment` → `chainHash` の順に見て、すべて通った後で環境を見る (署名 cp と同じ順序。#987)。環境の無い registry のエントリとは `environment` を比べず、信頼しない環境として数えない。`trust.keys` の役割は `seb-attestation`
- **受領が示すのは時刻の下界**: 記録より前に、その署名の `serverTimestamp` が来ている。数えた受領は `detail.checkpointReceipts.lowerBounds` に `{eventIndex, checkpointIndex, serverTimestamp}` で並べる
- **下界と上界を合わせた区間** (#1147): 署名 cp が指すイベントまでは、その署名の発行より前に記録されている (上界)。shared の純関数 `checkpointIssueIntervals` は、イベント全体を「どの発行より後で、どの発行より前か」の区間に分ける。上界に使うのは、受領のある署名 cp と最後の署名 cp だけ (通信が戻ったときにまとめて署名された途中の cp は、数秒の間に並んだ発行を指すだけなので使わない)。オフラインで書いた区間は「A の発行より後、B の発行より前」の 1 区間になる。空白が通信の途絶か無操作かの区別は、ここからは出ない。表示は §6.5.5
- `sebAttestation` の `sessionId` と token・署名 cp の sessionId の突き合わせはしない。問題パッケージの `seb` の指定と記録の照合は、検査の合否に入れず、結果から別に求める (#1053。§6.4 の「SEB の記録の照合」)

**最初の署名より前の幅 (#1164)**: `typing-proof@2` では、署名で挟まれていないイベントの時刻の幅 (`maxUnanchoredEventSpanMs`。§6.2 Layer 6) に、最初の署名 cp より前のイベントの幅 (最初のイベントから測る) も入れる。上限は同じ `MAX_UNANCHORED_EVENT_SPAN_MS` で、超えれば `sparse`、時刻は `partial` になる。長い履歴を作り置いて最後だけに署名したものが `anchored` にならないようにするため。正直な側でも、始めの 50 秒を超えて署名を取れなければ `sparse` になる (途中の通信断と同じ扱いで、整合性は落とさない)。legacy 1.2.0 の判定は変えない。

**凍結 proof** は `packages/shared/src/__tests__/fixtures/frozen-proofs/typing-proof-2/` (作り直さない)。試験の答案と問題パッケージは `fixtures/frozen-proofs/exam-package-2/` (作り直さない。#1402)。

---

## 5. 保存形式

### 5.1. ローカルストレージ (実行中)
- **sessionStorage `typedcode-tabs`**: タブ状態 (lightweight V2 フォーマット、events は IndexedDB から取得)。ここに無い、今のセッションの開いているタブは、復元のときに IndexedDB の行から末尾に足す (#1270)
- **IndexedDB `typedcode-session`**: イベント本体、screenshots、tabSwitches、session メタデータ
- **localStorage**: proof データ (events・チェーン) は置かない。置くのは利用規約同意 (`typedcode-terms-accepted`)、テーマ / 言語 (`typedcode-theme` / `typedcode-locale`)、問題キャッシュ (`typedcode-exam-packages[-<mode>]` / `typedcode-class-problems[-<mode>]` / 教材の対応 `typedcode-class-problem-materials[-<mode>]`。問題は T0 後公開値)。いずれも証明の入力ではない
- **保存しないもの (#705)**: 自由利用の C / C++ の実行に渡す入力ファイルと、実行が作業フォルダに書いた生成物 (書き換えた入力を含む。#1306) は、ページのメモリにだけ置く。生成物は次の実行に渡し、上書きと削除も反映する。入力の上限 (個数・大きさ) に収まらない分は一覧に残して渡さない。上の 3 つにも、エクスポート ZIP (§5.2)・proof・救出ファイル (§5.4) にも入れず、追加・内容・生成をイベントとして記録しない。リロードで消える。授業・課題・試験には無い
- **授業・課題の教材 (ADR-0715。#1257 で実装)**: `tcclass/2` の教材 (§4.8.1) の中身は、セッション DB とは別の IndexedDB `typedcode-class-materials<接尾辞>` に、SHA-256 を主キーにして置く。問題と教材の対応 (`path`・大きさ・SHA-256) は、問題キャッシュのうち問題 ID で引くキー `typedcode-class-problem-materials<接尾辞>` (localStorage) に持つ。問題文のキャッシュ (`typedcode-class-problems…`) はタブのファイル名で引くが、教材はタブを改名しても同じ問題のものを渡すので、タブは ID で問題に結び付け、同じキーに持つ。教材の保存に失敗したら、作業スペースへ移らずにいまのページに残る (同じ作業スペースでの改訂版は、問題を開かない)。作業スペースへ移るときは、中身を先に移動先の IndexedDB へ書き、sessionStorage には対応だけを渡す (5 MiB の教材は Base64 で約 6.7 MiB になり、sessionStorage に入らない)。再読み込みで残り、設定メニューのリセットで消える。救出ファイルには入れない
  - 実行には、そのタブの問題の教材の写しを毎回渡す (C / C++ だけ。教材の無い問題と、ほかの言語には、入力も `output/` も渡さない)。プログラムが書き換えても、次の実行は配布時の中身を読み、前の実行の生成物も無い (自由利用と違う。#1306)。中身を読めない・SHA-256 が合わないときは実行せず、理由と配布物の読み込み直しを知らせる (run を始めないので、実行のイベントも残らない)
  - エクスプローラー (`#explorer`) には、開いているタブの問題ごとに、教材 (読み取り専用。ダウンロードは SHA-256 を確かめてから) と生成物を出す。教材がどの問題にも無ければ、ソースだけを並べる
  - 改訂版を読み込むと、読み込んだ問題の教材を差し替える。前の版の中身は、リセットまで DB に残る
  - 生成物は、タブごとに最後に終わった実行のものだけをメモリに持つ。次の実行の開始・再読み込み・ファイルの削除・その問題の教材の差し替えで消える

**名前空間 (ADR-0011 / ADR-0062 / ADR-0063)**: 上の名前には、開いた場所ごとの接尾辞が付く。共通なのは利用規約同意・テーマ・表示言語だけ。

| 開いた場所 | 接尾辞 | 例 (IndexedDB) |
|---|---|---|
| 練習 (`/`・`/casual`) | なし | `typedcode-session` |
| `/class`・`/assignment`・`/exam` | `-<mode>` | `typedcode-session-class` |
| 授業・課題の配布物の作業スペース `/w/class/<classId>/<方針>` (補助を切る配布物は `<方針>-assist-<3 ビット>` = §4.8.2。SEB で開く配布物は最後に `-seb` = §4.8.3) | `-w:class:<encodeURIComponent(classId)>:<方針>` | `typedcode-session-w:class:week-1:classroom` |
| 試験の作業スペース `/w/exam/<examId>[/<variant>]` | `-w:exam:<encodeURIComponent(examId)>[:<encodeURIComponent(variant)>]` | `typedcode-session-w:exam:final-2026:B` |

SEB 用の入口 (`/seb/<上の URL>`。#1049 / ADR-0064) は、`/seb` を外した URL と同じ名前空間を使う。

入口の名前は #646 より前から変わらず、作業スペースへ移っても以前のセッションをコピーも削除もしない。多重起動の検出も同じ単位で行う。

ローカル保存は **生存中のみ意味があり、検証可能性とは独立**。エクスポート時に proof.json へ凝縮される。

**復元の fingerprint (#944)**: タブの proof の状態 (sessionStorage の V1 / V2、IndexedDB の tabs 行) は、proof を初期化したときの fingerprint (`fingerprint: {hash, components}`) を持つ。root はこの hash に束縛されるので、復元はこの値を使い、復元時に集め直した fingerprint (タイムゾーン・画面・UA などが変われば違う値) で置き換えない。項目の無い旧い状態 (#944 より前に保存したもの) は作成時の値を持たないので、従来どおり復元時の値で復元する (その間に構成が変わっていれば、復元後の proof は root と食い違う)。

**閉じたタブ (#317 / #1311)**: ここでの「閉じたタブ」は、エクスプローラーの「削除したファイル」(#1513) に並ぶもの (削除したファイルと、テンプレートの取り込み・「新規」で外れたファイル) を指す。タブを閉じるだけでは入らず、ファイルは一覧と提出に残る ([ADR-1311](adr/1311-closing-a-tab-keeps-the-file.md))。exam 以外 (casual / class / assignment) では、利用者の明示の操作 (復旧ダイアログの「完全に削除する」と、設定メニューのリセット) なしにコードとイベントを IndexedDB から消さない。保持期間は無期限で、自動では消さない。

| 操作 | IndexedDB に起きること |
|---|---|
| タブを閉じる (最後の 1 本を含む。#1311) | tabs 行に `closed: true` を付ける (sessionStorage の控えにも同じ印)。イベント・位置・スクリーンショットは変わらず、記録・書き出し・救出の対象のまま。開くと印を外す。次の起動でも閉じたファイルとして戻る |
| エクスプローラーからファイルを削除する (最後の 1 個を含む) | tabs 行に `archived: true` と `archivedAt` (epoch ms) を付けて残す。events・位置 (`tabProgress`) も残す。書き込みは 1 つの transaction (メモリ上の確定したチェーンのうち未保存のイベントの add・tabs 行の put・位置の put)。失敗・中断なら何も変わらず、削除する前の行と events が残り、次の起動で開いているタブとして戻る (#1270)。スクリーンショットは消さない |
| テンプレートを取り込む | 取り込む前の全タブを上と同じく閉じたタブにする |
| 復旧ダイアログで「新規」→「前のファイルを残す」(既定) | 前のセッションの開いているタブを 1 つの transaction で閉じたタブにする。events・スクリーンショットは残す |
| 復旧ダイアログで「新規」→「完全に削除する」 | 全ストアを消す (`clearSession`。従来の「新規」と同じ) |
| エクスプローラーの「削除したファイル」から開き直す | tabs 行の `archived` / `archivedAt` を外し、`sessionId` を今のセッションにして書き直す。前のセッションのタブも開ける。チェーンは events 末尾の hash から続く (#322)。署名 checkpoint は proof が既に結びついたセッション (署名済み cp か root の token の sessionId) で続ける (1 つの proof に sessionId を混ぜない) |
| 設定メニューのリセット | 現在のモードの DB ごと消す (閉じたタブを含む) |

閉じたタブは復元の対象 (`loadTabs`) と復旧ダイアログの件数 (`hasExistingSession`) から外れる (#145 の「閉じたタブが蘇る」を起こさない)。列を足しただけなので DB の版は上げない (旧い行には欄が無く、`undefined` を false と読む)。exam ではタブロックで、タブを閉じることも削除することもできない (「新規」は全ストアを消す)。容量の監視と、容量が逼迫したときの削除は扱わない。

### 5.2. エクスポート ZIP

```
<base>_TC<ts>.zip            // タブが 1 つのとき。2 つ以上なら ALL_TC<ts>.zip (export は全タブの 1 系統。#779)
├── <source>.{c,py,...}      // ソースコード本体 (フラット。同名は <name>_N.<ext>。番号の付け方は §5.2.1)
├── <base>_proof.json        // タブごとの proof (下記 §5.3。同名は <base>_proof_N.json)
├── <base>_problem.md        // 授業・課題で問題を読み込んだタブだけ。問題文 (チェーン外の平文。番号は proof と同じ <base>_problem_N.md)
├── README.md                // 人間可読の説明 (en)
├── README.ja.md             // 同 (ja)
├── tab-switches.json        // 切替が 1 件以上あるときのみ
├── attachments.json         // 授業・課題で教材のある問題のタブがあるときのみ。教材と生成物の一覧 (§5.2.2)
├── outputs/<source>/…       // 同上。そのタブの最後の実行の生成物 (§5.2.2)
└── screenshots/             // ZIP の proof のどれかが撮影を記録している場合のみ
    ├── screenshot_000000_<ts>.jpg
    ├── ...
    └── manifest.json
```

- export は常に開いている全タブを書き出す (editor の左のダウンロードボタンと、問題パネルの「ログをダウンロード」はどちらも同じ全タブの ZIP。#779)。タブが N 個なら `*_proof.json` も N 個になる。各タブは独立した proof で、**タブ間をつなぐハッシュ鎖は無い**
- `tab-switches.json` はチェーン外の平文サイドファイルで、ハッシュに入らず、どの検証器 (verify / verify-cli) も読まない (監査用の人間向け情報)
- `tab-switches.json` は今のセッションの切替の履歴で、追記順に並ぶ (#401)。IndexedDB の `tabSwitches` は sessionId で引き、リロード (sessionStorage の控え) でもブラウザのタブを閉じて再開 (IndexedDB) でも同じ履歴に戻る。控えが別のセッションのもの (ファイルを全部削除してからリロードすると、ファイルが無いので新しいセッションになる) なら持ち越さない。同じセッションの中の操作 (タブを閉じる・ファイルの削除・テンプレートの取り込み) では履歴を空にしないので、閉じたタブへの切替も残る (#891)
- `<base>_problem.md` (#778) は、授業・課題 (`/class` / `/assignment`) で `.tcclass` から問題を読み込んだタブだけに入る。中身は配布ファイルのその問題の `statement` をそのまま UTF-8 で書いたもの。名前は proof と同じ base・同じ番号 (`<base>_proof_N.json` なら `<base>_problem_N.md`。shared の `planExportFilenames`)。問題文は editor の `ClassProblemStore` (filename キー) から引くので、読み込んだ後に改名したタブには入らない。`tab-switches.json` と同じくチェーン外の平文で、proof JSON にもハッシュにも入らず、どの検証器も読まない (ソースの候補からも外す。§5.2.1)。試験 (`/exam`) と練習には入れない。ZIP の README の一覧には「証明の対象外」として載る
- `screenshots/` に入るのは、その ZIP の proof のどれかが `screenshotCapture` に記録した `imageHash` を持つ画像だけで、`manifest.json` の entry も同じ範囲 (#1181)。どの proof にも撮影の記録が無ければ、画像も `manifest.json` も入らない。撮影はそのときある全部のファイル (タブを閉じたものも) に記録され、画像はセッションで 1 つの置き場 (IndexedDB) に入るので、削除したファイルだけが記録した画像は入れない (入れると裏付けの無い画像になり、検証器が tampered にする)。端末に残した画像は消さず、「閉じたタブ」から開き直せば次の export から入る。画像は撮影の記録の `storageKey` (端末の画像の主キー) で引き、`imageHash` が記録と一致するものだけを入れるので、前のセッションで閉じて開き直したタブの以前の画像も入る (#1215)。画像と `manifest.json` は 1 回の読み取りから作り、撮影の時刻 (`createdAt`) の順に並べる。画面が変わらず同じハッシュの撮影が複数あれば、proof が記録した撮影は全部入る。ファイル名が重なるときは 2 つ目から末尾に `_2`, `_3`, … を付ける
- 画像と proof のイベントの対応は `imageHash` だけで引く (entry の `imageHash` と、`screenshotCapture` の `data.imageHash`)。1 枚の画像は開いているタブそれぞれの proof に別の番号のイベントとして記録されるので、entry の `eventSequence` は対応を表せない。この項目とファイル名の番号はいつも 0 で、どの検証器も使わない (#1236)

#### 5.2.1. 提出物の対応規則と比較 (#293)

proof を検証しても、同梱ソースが `proof.content` と同じである保証にはならない。ZIP からソースを取り出して採点する運用で「検証したもの」と「採点するもの」がずれないよう、検証器 (verify-cli / verify Web) は同梱ソースを `proof.content` と照合する。実装は shared の `matchSubmissionSources` (`fileProcessing/submissionSources.ts`) の 1 つで、CLI と Web が同じ結論を出す。

**読むファイル (#1182)**: verify-cli と verify Web (ZIP・フォルダ・フォルダ内の ZIP) は、同じ判定で選ぶ (shared の `submissionEntryFilter` / `isAppleDoubleFile`)。名前の先頭がドットでないファイルは、これまでどおり読む。先頭がドットの名前は、editor のタブ (`.draft.c`) と、OS や道具の管理ファイル (`.DS_Store`) の両方がありうるので、次の 2 つだけを読む。それ以外は、答案にも失敗にも数えない。

- proof の名前 (`<base>_proof.json` / `<base>_proof_N.json`)
- 同じフォルダにある proof の対になりうるソースの名前 (`.draft_proof.json` があるときの `.draft.c`・`.draft_1.c`・`.draft.h` など、base から下の対応規則で作れる名前)

macOS が足すファイルは読まない。`__MACOSX/` の中の先頭がドットの名前と、`._` で始まり中身が AppleDouble (先頭の 4 バイトが `00 05 16 07`) のファイルがそれに当たる。`._main_proof.json` のような名前は editor のタブ `._main.c` からも作られるので、名前だけでは除かず、中身を見て決める。

**ソースの候補**: 読むファイルのうち、ディレクトリ・`screenshots/` と `outputs/` (授業の生成物。§5.2.2、#1258) の配下 (どの深さのフォルダでも)・`.json` (proof・`tab-switches.json`・`attachments.json` など)・README (`README.md` / `README.ja.md`)・問題文 (`<base>_problem.md` / `<base>_problem_N.md`。§5.2、#778)・バイナリを除いたもの (`isSubmissionSourceEntry`)。editor のソースは常に言語の拡張子 (C のヘッダは `.h`) で終わり `.md` にならないので、問題文の名前とソースの名前は衝突しない。問題文の形に当たらない `.md` (`notes.md` など) は候補のままで、どの proof の期待名にも当たらなければ孤立ソースになる。

**対応規則**: proof 1 件につき、期待されるソース名を 1 つだけ作る。名前の推測 (ベース名の一致など) は使わない。

1. proof の自己申告 `filename` と `language` から、editor の export と同じ手順 (`exportNaming.ts`) でソース名を作る。まず `filename` を、ZIP の中のフォルダや親フォルダを指さない名前に直す (`exportTabName`。#1220)。`/` と `\` を `_` に置き換え、その結果が `..` で始まれば、先頭に続くドットを 1 つの `_` に置き換える (`a/main` → `a_main`、`../main` → `__main`)。これに当たらない名前は変えない。下の拡張子・base・番号は、どれも直した名前で数える。proof の `filename` は、直す前のタブ名のまま。直した名前が `.<ext>` で終わっていなければ `.<ext>` を足す。`<ext>` は言語から決まる表 (`LANGUAGE_FILE_EXTENSIONS`。未知の言語は `txt`) で、editor もこの表を使う。例外は C のヘッダで、言語 `c` の `filename` が `.h` で終わる (拡張子の前に 1 文字以上ある) ときは何も足さない (`add.h` のまま。`isCHeaderFilename`。#713 / ADR-0066)
2. 拡張子を補った名前が同じタブが複数あるときは、2 つ目以降の拡張子の前に番号 (`_1` / `_2`…) を付ける。全タブの拡張子を補った名前を先に予約し、予約済みでも使用済みでもない最小の番号を使う (`main.c` が 2 つと `main_1.c` なら、ソースは `main.c` / `main_2.c` / `main_1.c`。#1180)
   - 番号を付ける順は、タブの順ではなく proof の名前の順 (base の UTF-16 コード単位の昇順、同じ base の中では `_proof` / `_proof_1` / `_proof_2`…)。検証側はタブの順を知らず、元の名前が違っても拡張子を補うと同じになる組 (`main.c` の Python と `main.c.py` など) でも、書く側と同じ番号を付けられるようにするため
   - proof の番号は、拡張子を除いた名前 (base) ごとに、タブの順に数える。数え方がソースと違うので、`main.c` + `main.py` は、ソースが `main.c` / `main.py`、proof が `main_proof.json` / `main_proof_1.json` になる
3. 期待名のソースが無ければ `missing-source`、あれば `proof.content` と比較する

`proof.filename` は自己申告だが、照合は「その名前のソースが `proof.content` と一致するか」なので、名前を偽っても検証済みでない内容を通せない。内容が一致する別名のソースを探して割り当てることはしない (本物を `valid_1.js`、偽物を期待名 `valid.js` に置かれると、本物と対にして偽物を孤立ソース扱いにしてしまうため)。読めない proof (欠番)・番号が飛ぶ proof は、期待名を一意に決められないので `ambiguous` にする。

**#1180 より前の editor が書いた ZIP**: 以前は、拡張子を補った名前ごとに数えるだけで番号を付けたので、番号が別のタブの実名と重なると (`main.c` が 2 つと `main_1.c`)、ZIP の中で片方のソースがもう片方を上書きした。番号が重なる組は、上の規則の名前のソースが ZIP に全部そろっているときだけ上の規則で読み、1 つでも無ければ以前の付け方の名前で読む。以前の付け方で同じ名前になる proof は、どちらのソースが残ったのか分からないので、どれも `ambiguous` にする (失われた内容は推測しない)。番号が重ならない組では、どちらの付け方でも同じ名前になる。

**#1220 より前の editor が書いた ZIP**: 以前はタブ名を直さなかったので、タブ `a\main` のファイルは `a\main.c` と `a\main_proof.json` という名前で入っている。直すと変わる名前のタブの proof が 1 つでもこの付け方なら、そのフォルダの proof は全部、タブ名を直さずに期待名を作る。付け方は proof の名前で見分け、どちらの付け方でも同じ名前になるとき (`main.a\b` はどちらも `main_proof.json`) と、付け替えられた名前のときは、タブ名のままのソースが ZIP にあるかで決める。`/` を含む名前のファイルは ZIP の中でフォルダに分かれているので、以前と同じく `missing-source` と孤立ソースになることがある。

**比較**: `proof.content` を UTF-8 に符号化したバイト列と、ZIP から取り出した**生のバイト列**の厳密一致。改行 (CRLF / LF)・BOM・末尾の空白・Unicode 正規化は**正規化しない**。正規化すると「検証した内容」と「採点する内容」の差が隠れる。editor は同じ `content` から両方を書くので、正直な ZIP が食い違うことはない。

**結論の重さ**: `mismatch` / `ambiguous` は失敗 (verify-cli は exit 1、Web はタブを error)。`missing-source` と、どの proof の期待名にも当たらない孤立ソースは警告 (exit code に影響しない)。proof 自体は改ざんされていないので、三層保証の整合性 (integrity) は落とさない。proof に `filename` / `content` が無いとき (`uncheckable`) は、ZIP にソースがあれば失敗、無ければ警告。JSON 単体の入力は同梱ソースが無いので未検査 (`Submission: not checked`)。

採点に使うのは、`match` したソースか `proof.content` のどちらかで、`mismatch` したソースは使わない。

#### 5.2.2. 教材の一覧と生成物 (ADR-0715)

教材のある問題 (§4.8.1) のタブが 1 つでもあるとき、授業・課題の ZIP に足すもの。書き手 (`planClassAttachments`)・読み手 (`parseClassAttachments`)・照合 (`checkClassAttachments`) は shared の `exam/classAttachments.ts` にあり、editor の書き出しと、verify-cli の `--class-package`・検証 Web の「配布物を読み込む」が通る (#1258)。教材の無い ZIP の並びは変わらない。

```
├── attachments.json                // 教材の一覧と、生成物の一覧
└── outputs/
    └── sum.c/                      // フォルダの名前は、そのタブのソースの名前 (§5.2.1)
        ├── result.txt              // 作業フォルダの直下に書いた result.txt
        └── output/result.txt       // output/result.txt
```

```jsonc
{
  "schema": "tcclass-attachments/2",
  "tabs": [
    {
      "proof": "sum_proof.json", "source": "sum.c",
      "classId": "week-5", "problemId": "sum",
      "materials": [{ "path": "input.txt", "size": 9, "sha256": "…" }],
      "outputs": { "status": "included", "sourceSha256": "…", "files": [{ "path": "output/result.txt", "size": 7 }] }
    }
  ]
}
```

- 一覧に載るのは、教材のある問題のタブだけ。教材のバイト列は入れない (原本は教員の手元の `.tcclass`)
- `outputs.status` は `none` (実行していない・生成物が無い・再読み込みで消えた)・`included`・`omitted` (容量の上限で入れなかった)。`included` と `omitted` は、生成物の一覧 (`files`。`path` は作業フォルダからのパス) と `sourceSha256` を持つ。`sourceSha256` は、その実行を始めたときのソースの SHA-256 (UTF-8)
- 読み手は、前の版 `tcclass-attachments/1` (#1306 より前の書き手) も読む。`/1` の生成物は `output/` の中だけで、`path` は `output/` からのパス、ZIP の中は `outputs/<source>/<path>`。照合の結果では、どちらの版でも作業フォルダからのパスにそろえる (`/1` の `path` に `output/` を付ける)
- 生成物は ZIP 1 つで合計 5 MiB まで (ちょうどは入る)。タブの順に数え、そのタブの分を足すと超えるなら、そのタブの分はまとめて入れずに `omitted` とする (後ろのタブの分は、入り切れば入れる)。editor は入れなかったタブのソースの名前を、書き出しの後の通知 (`#block-notification[data-notice="class-outputs-omitted"]`) に出す。一覧や生成物の都合で書き出しを止めない
- タブの問題は、教材を渡すのと同じ引き方で決める (タブの ID で結び付けた問題、無ければファイル名で引いた問題)
- `attachments.json` と `outputs/` はチェーン外の自己申告で、proof JSON にもハッシュにも入らない。ZIP の README には「証明の対象外」として載せる。検証器は `outputs/` の中を (どの深さのフォルダでも、`screenshots/` と同じく) ソースの候補にせず、孤立ソースと警告しない (shared の `isSubmissionSourceEntry`。CLI と Web が通る)。proof の候補にもしない (shared の `readSubmissionProofs`。プログラムは proof の写しや `*_proof.json` という名前のファイルも書きうるので、proof にも読めない proof にも数えない)。verify-cli と検証 Web (ZIP・フォルダ) がこれを通る。verify-cli は `--class-package` を渡したときだけ、照合の節に生成物の一覧を出す (#1258 より前の検証器は、テキストの生成物を孤立ソースと警告する。成否は変わらない)

**照合**: 採点側が `.tcclass` の原本を渡すと、proof ごとに次のコードを 1 つ返す (shared の 1 つの関数。CLI は `--class-package <file>`、Web は `.tcclass` を渡す)。上から順に見て、最初に当たったものになる。

| コード | 条件 |
|---|---|
| `unidentified` | 一覧にも、proof の雛形の記録 (`templateInjection` の `templateName`) にも、問題 ID が無い |
| `problem-mismatch` | 一覧の `classId` / `problemId` が、雛形の記録と食い違う。または、その組が原本に無い |
| `not-applicable` | 原本のその問題に教材が無く、一覧にも無い |
| `unlisted` | 原本のその問題に教材があるのに、一覧にこの proof が無い (一覧が無い・読めないときを含む) |
| `mismatch` | 教材の名前・大きさ・SHA-256 のどれかが原本と違う。足りないもの・余分なもの・中身の違うものを添える |
| `match` | 教材がすべて原本と一致する |

生成物の `sourceSha256` が proof の `content` の SHA-256 と違えば、「提出したソースとは別の版の生成物」と添える。どの結果も参考の表示で、`valid` も CLI の終了コードも変えない。`match` は、どの教材で実行したかの証明ではない。

照合の細部 (#1258 で決めた):

- **一覧の引き方**: proof と同じフォルダの `attachments.json` を、proof の名前 (フォルダを除いたもの) で引く。`outputs/` と `screenshots/` の中の同じ名前のファイルは一覧ではない (プログラムが `output/attachments.json` を書きうる)。JSON 単体の入力には一覧が無い
- **一覧の読み方**: 形の違うタブ・教材が 1 つでもあれば、その一覧全体を読めないものとする (一部のタブだけを信じない)。同じ proof を挙げるタブが 2 つ、同じタブに同じ名前の教材が 2 つある一覧も読めない。知らないキーは無視する
- **雛形の記録**: `templateName` は `tcclass/<classId>/<problemId>` (editor が配布物の雛形をタブに入れたときに記録する。shared の `classTemplateName`)。雛形の無い問題の proof には記録が無いので、一覧を消すと `unlisted` ではなく `unidentified` になる
- 原本のその問題に教材が無いのに一覧が教材を挙げるときは `mismatch` (余分なもの) になる
- verify-cli は proof ごとに合否の後へ `--- Class materials (advisory) ---` の節を出し、`--result-json` の要素に `classMaterials` (コード・一覧との関係 `listing`・問題・内訳・生成物) を足す。`--class-package` を渡さなければ、出力も JSON の形も変えない。原本が読めない (`readClassPackage` が拒む) ときは、全体を失敗にする (`--exam-package` と同じ)
- **入力の補助 (`assist`。#1315 / ADR-1315)**: 結果には、`tcclass/3` の指定と、proof にある補助の宣言 (`environmentProbe` の `editorAssist`) の照合も付く。教材のコードとは独立で、`problem-mismatch` (別の配布物の答案) のときだけ付かない。問題を決められない proof (`unidentified`) にも付く (指定は配布物に 1 つで、問題によらない)。規則は shared の `checkTypingAssist`

  | `assist.code` | 条件 |
  |---|---|
  | `assist-not-specified` | 原本に指定が無い |
  | `assist-allowed` | 指定はあるが、切る項目が無い |
  | `assist-differs` | 切る項目が使えたと宣言しているものが 1 つでもある (`differences` に、イベントの番号と項目)。ほかの宣言が読めなくてもこれが先 |
  | `assist-declaration-missing` | 宣言が無いか、読めない宣言・切る項目の値が無い宣言がある (legacy・`editor-assist/1` を含む) |
  | `assist-as-specified` | すべての宣言で、切る項目が切れている |

  使えるとした項目は比べない (学生が使わなくてよいもので、証明からは違反にならない)。`valid`・受理・終了コードは変えない
- **SEB の記録 (`seb`。#1639)**: 結果には、`tcclass/4` の `seb.configKeys` と、proof の SEB の記録 (`sebAttestation` / `sebAbsent`。§4.12) の照合も付く。規則は shared の `summarizeClassSebEvidence` (`sebEvidence.ts`)。照合の式と、数える記録、照合した結果の code (`seb-match`・`seb-opened-outside`・`seb-config-key-mismatch`・`seb-not-recorded`) は、試験 (§6.4 の「SEB の記録の照合」) と同じ関数を通る。照合の対象にならないときは、上から順に見た理由の code だけを返し、「合わない」とは言わない

  | `seb.code` (対象外) | 条件 |
  |---|---|
  | `seb-not-specified` | 原本が SEB を指定していない (`tcclass/4` でない) |
  | `seb-unsupported-spec` | proof の仕様が SEB を記録しない (`typing-proof@2` でない) |
  | `seb-other-package` | 別の配布物の答案。教材のコードが `problem-mismatch` か、`unidentified` で、署名を確かめた記録の URL が別の `classId` の作業スペース (`/w/class/<classId>/…`) のもの |

  問題を決められない proof (`unidentified`。雛形も教材も無い問題と、学生が足したタブ) も照合する (指定は配布物に 1 つで、問題によらない)。Config Key を変えた改訂版は、同じ `classId` なので別の配布物とは見なさない (合わなければ `seb-config-key-mismatch`)。整合性が通らなかった proof と、検査していない proof には付かない。`valid`・受理・終了コードは変えない。原本に署名も束縛も無いので、`--require-seb` の材料にはしない。`seb-match` も一致以外も、言えることの限界は §6.4 と同じ
- 検証 Web は、結果のカード「授業の配布物との照合」で原本を受け取り、同じ提出物 (ZIP・JSON 単体・フォルダ) の proof すべてを 1 回で照合する。カードを出すのは、`mode` (自己申告) が `class` / `assignment` の proof か、一覧のある提出物の proof だけ (`mode` は照合には使わない)。フォルダに読めていないファイルがある間は、照合できない旨を出す。原本が読めなければエラーを出し、前の結果を残す

### 5.3. `proof.json` (単一ファイル形式)

```typescript
interface ExportedProof {
  version: string;                  // 実型は string。歴代の値: 1.0.0 / 1.1.0 (exam root 式, ADR-0006) /
                                    // 1.2.0 (session アンカー, ADR-0017)。legacy で記録したタブは 1.2.0 を刻む
                                    // (editor の既定は下の typing-proof@2 の形で、`version` を持たない)
  typingProofHash: string;          // proofData 全体の SHA-256
  typingProofData: {
    finalContentHash: string;       // SHA256(最終コンテンツ)
    initialHashNonce: string;       // 64-hex
    initialEventChainHash: string;  // = events[0].previousHash
    finalEventChainHash: string;    // = 最終 event の hash
    deviceId: string;               // = fingerprintHash
    metadata: ProofMetadata;        // 集計値 (検証時に再計算照合)
  };
  proof: {
    totalEvents: number;
    finalHash: string;              // = finalEventChainHash
    startTime: number;
    endTime: number;
    signature: string;              // 鍵を使わない SHA-256 (totalEvents/finalHash/startTime/endTime の JSON)。署名ではなく、どこでも検証されない。旧形式の名前を互換のため残している
    events: StoredEvent[];          // 全イベント列
  };
  fingerprint: {
    hash: string;
    components: FingerprintComponents;
  };
  metadata: {
    userAgent: string;
    timestamp: string;
    isPureTyping: boolean;
  };
  checkpoints?: CheckpointData[];   // 各 signature? 付き
  exam?: ExamProofBlock;            // 試験モード時のみ (ADR-0006)
  sessionStartToken?: SessionStartToken;  // ADR-0017。casual/class で session/start 成功時のみ。serverNonce が root に焼かれる。検証器は registry-only で ECDSA 検証し root を再計算する
  rootAnchored?: boolean;           // 自己申告 (token 同梱=true、オフライン劣化=false。exam は付けない)。ハッシュ非対象で、検証器は信用せず自前で再導出する
  mode?: 'casual' | 'class' | 'assignment' | 'exam';  // ProofExporter が付与する自己申告ラベル。信頼判定に使わない (ADR-0011/0020)。表示前に normalizeProofMode を通す
  // 以下は ZIP に書き出す JSON にだけ ProofExporter が足す (TypingProof.exportProof の戻りには無い)
  filename?: string;                // タブ名
  content?: string;                 // 最終ソース (finalContentHash と照合される)
  language?: string;                // 表示前に normalizeProofLanguage で allowlist 化 (#248)
}

// 試験モード proof のみ持つ。grader が self-contained に束縛を検証するための値 (ADR-0006)
interface ExamProofBlock {
  examProofVersion: 1;
  examId: string; problemId: string; variant: string | null;
  packageHash: string;          // SHA256(deterministicStringify(signing core))
  problemContentHash: string;   // 復号後**平文**問題の SHA-256 (事前公開しない)
  startToken: string;           // 監督コード (正準形)。T0 後は公開値なので保存して self-contained 化
  rootBinding: 'v1' | 'v2';     // v1=単一(ADR-0006), v2=N問バンドルで problemContentHash も root に連結(ADR-0012)。現行 editor は v2。未設定は v1 とみなす
}
```

**typing-proof@2 の `proof.json`** (#1141、§4.11・§4.12。書き手は `TypingProof.exportProofV2` = #1175。`filename` は呼び出し側が足す):

```typescript
interface ExportedProofV2 {
  kind: 'typing-proof'; specVersion: 2;            // version は持たない (識別子はタグで root と最終 hash に束縛される)
  mode: 'casual' | 'class' | 'assignment' | 'exam';  // 必須。root の入力 (書き換えると root が合わない)
  language: string;                                // 必須。チェーンの languageSet から導いた履歴の最後と一致を要求
  typingProofHash: string;                         // = computeFinalHashV2(typingProofData)
  typingProofData: {                               // = 最終 hash の入力そのもの (キー集合は完全一致)
    initialEventChainHash: string; finalEventChainHash: string; finalContentHash: string;
    fingerprintHash: string; nonce: string; metadata: ProofMetadata;  // metadata は 9 項目とも必須
  };
  proof: { totalEvents: number; finalHash: string; startTime: number; endTime: number; events: StoredEvent[] };
                                                   // events は posw を持たず、edit を持つ (下)。legacy の proof.signature は持たない
  fingerprint: { hash: string; components: FingerprintComponents };   // 必須。hash = SHA-256(UTF-8(C(components))) = typingProofData.fingerprintHash
  metadata?: { userAgent: string; timestamp: string; isPureTyping: boolean };  // hash の対象外
  checkpoints?: CheckpointDataV2[];                // signature は signed-checkpoint@2 の envelope
  sessionStartToken?: SignedEnvelopeV1<SessionTokenPayloadV2>;  // あれば root の anchor = {type:'session', serverNonce}
  exam?: {                                         // あれば root の anchor = exam。rootBinding / examProofVersion は持たない
    packageSpec: 'exam-package@2'; examId: string; problemId: string; variant: string | null;
    packageHash: string; problemContentHash: string; startToken: string;
  };
  filename?: string;
  content: string;                                 // 必須 (finalContentHash と照合し、イベントの再生とも照合する)
}
```

- root は書かない。検証器が `mode`・`typingProofData.fingerprintHash` / `nonce`・`exam` / `sessionStartToken.payload.serverNonce` から root を再計算し、`initialEventChainHash` と最初のイベントの `previousHash` に照合する
- `contentChange` の `edit` は `{kind, group, replacementSource}`、ほかの型は null。`posw` のキーがあるイベントは hash を計算できないので、`chain` の `hash-mismatch` で落ちる
- 構造の検査 (`isTypingProofV2Structure`) は、最上位・`typingProofData`・`proof`・`exam` のキー集合を完全一致で見る (未知のキーを許さない。任意は `filename`・`metadata`・`checkpoints`・`sessionStartToken`・`exam` だけで、`fingerprint` は必須)。`exam` と `sessionStartToken` の同居は構造不正 (legacy のように token を黙って無視しない)。イベント型は `TYPING_PROOF_V2_EVENT_TYPES` に限る
- hash は正準化 C で求めるので、legacy と違って整形・キー順の入れ替えでは壊れない (値を変えれば壊れる)

`typingProofHash` の対象は `typingProofData` のみ (legacy 1.2.0)。ここで追記したフィールド (`sessionStartToken` / `rootAnchored` / `mode` / `filename` / `content` / `language`) のうち `sessionStartToken` 以外はハッシュ対象外の自己申告で、改ざん検出は `content` なら `finalContentHash` 照合、`sessionStartToken` なら ECDSA 検証 + root 再計算が担う。

**`proof.json` は整形せずに渡す** (#417)。`typingProofHash` (`typingProofData` 全体) とチェックポイントの `contentHash` は `JSON.stringify` した文字列の SHA-256 で、オブジェクトのキー順に依存する (`deterministicStringify` ではない)。`jq -S` などでキー順を変える・再シリアライズする・値を整形し直すと、正直な proof でも `Typing proof hash does not match metadata` で不一致になり、改ざんと区別できない。採点者には export した proof.json を無加工のまま (ZIP ならそのまま) 渡す。ハッシュ形式を `deterministicStringify` に揃える案は、旧 proof を救えず形式が 2 系統になるため採らない (`PROOF_FORMAT_VERSION` は据え置き)。

また構造検証 (`verifyEventArrayStructure`, §7 Layer 1 の手前) は、events の各イベント内 (`data` / `posw` / `range` などの入れ子、配列の中を含む) に own property の `__proto__` があれば invalid にする。`deterministicStringify` は `__proto__` キーを prototype 差し替えとして扱い own property として残さないため、足してもハッシュが変わらない (malleability) ので、ハッシュに入る前に弾く。`constructor` / `prototype` はハッシュに入るので対象外。

`startToken` を保存しても、束縛の価値 (「T0 前に知り得ない」) は損なわれない (公開は T0 後)。保存により grader はコードを out-of-band に受け取る運用が不要になり、コード紛失で root 検証不能になるリスクも消える。

### 5.4. 救出ファイル (`typedcode-rescue/2`)

保存先・認証・PoSW が壊れていても、学習者がその時点のコードを持ち出すための出力 (#544、[ADR-0042](adr/0042-rescue-code-before-proof.md))。**証明ではない**: 検証器にかけるものではなく、提出の正本は §5.2 の export のまま。editor の救出ボタン (`#rescue-download-btn` / `#problem-rescue-btn`) が出す。

```
RESCUE_TC<ts>.zip                 // <ts> は §5.2 と同じ YYMMDDHHmm
├── src/<source>                  // エディタの内容 (名前は §5.2 と同じ規則。同名は <name>_N.<ext>)
├── logs/<source>.events.json     // メモリ上のチェーンのイベント (検証していない記録。PoSW 待ちは含まない)
├── unproven/<n>/<source>         // 復元時に証明と食い違って保全した元のコード (§5.4.1。n は保全した順の 1 始まり。無ければ出ない)
└── rescue-manifest.json
```

```typescript
interface RescueManifest {
  schema: 'typedcode-rescue/2';   // /1 (#544) に tabs[].unprovenContents を足した形 (#413)
  notAProof: true;                // 証明ではない。*_proof.json は作らない
  notice: string;                 // 受け取った人への注意書き (en + ja)
  createdAt: string;              // ISO 8601
  mode: string;                   // casual / class / assignment / exam
  lastSave: { idbOk: boolean; sessionStorageOk: boolean; error: string | null } | null;  // 直近の保存の結果 (#543)
  tabs: {
    id: string; filename: string; language: string;
    source: string | null;        // src/ のパス。内容が読めなければ null
    eventsLog: string | null;     // logs/ のパス。読めなければ null
    unprovenContents: {           // 保全した元のコード (古い順。無ければ []、読めなければ null。#413)
      path: string;               // unproven/<n>/<source>
      originalLength: number;     // 元のコードの文字数
      chainContentLength: number; // 証明に載っている内容の文字数
    }[] | null;
    chainEventCount: number | null;     // チェーンに載っているイベント数
    persistedEventCount: number | null; // IndexedDB への保存を確かめた数 (未確定なら null)
    pendingEventCount: number | null;   // PoSW 待ちの数
    error: string | null;         // そのタブの読み出しが throw したときの理由
  }[];
}
```

- 救出は待機・Turnstile・IndexedDB への flush・PoSW の排出待ち・署名・スクリーンショットを一切通さない。読むのはエディタの内容とメモリ上のチェーンだけ
- 1 タブの読み出しが throw しても他のタブは出す。イベントだけ読めないタブもソースは出す
- ZIP が作れなければ `RESCUE_TC<ts>.json` (`{ manifest, files: { path, content }[] }`)、それも保存できなければ `src/` のソースを `RESCUE_TC<ts>_<source>` として、保全した元のコードを `RESCUE_TC<ts>_unproven_<n>_<source>` として 1 つずつ出す

#### 5.4.1. 復元時に証明と食い違った元のコード (#413、ADR-0042 段階 2)

PoSW の処理待ちが残ったまま閉じる (またはリロードする) と、処理待ちの打鍵はチェーンに載らないのに、保存済みの content には残る。処理待ちは復元しない (`TypingProof.restoreState`) ので、そのまま続けると content replay (§6.2 Layer 4) が合わず proof が invalid になる。復元はこう扱う (`ui/tabs/restoredContent.ts` の `reconcileRestoredContent` と `TabManager.restoreContent`)。

- エディタのバッファはチェーンの replay 版にする (proof は valid のまま。proof 形式・検証器・分析器は変えない)。replay が途中で失敗する (再構成できない破損) ときは content を変えない
- 元の content は session DB (IndexedDB) の `unprovenContents` ストアに**追記のみ**で残す。行は `{ id (autoIncrement), tabId, sessionId, filename, language, content, chainContentLength, chainEventCount, detectedAt }` (`StoredUnprovenContentData`)。tabs の `saveTab` (put) とは別のストアなので、その後の保存・リロードで上書きされない。`clearSession` (復旧ダイアログの「新規セッション」) と `deleteTab` (タブを閉じる) も触らず、消えるのはモードのリセットで DB ごと消すときだけ (保持期間と容量は #317)。DB のバージョンは 2 → 3 (ストアを足すだけで、既存のストアと行は変えない)
- 同じタブで食い違いが 2 回以上起きたら追記する (最初の元のコードを残す)。同じ内容が既にあれば重ねない
- 復元のたびに保全済みの元のコードを読み戻し、タブのメモリ上の状態に載せる。救出 (§5.4) はそのメモリを読む (IndexedDB に依存しない)
- 食い違ったときは通知 (`data-dialog="unproven-content"`) を出す。差分の大きさは「元 X 文字 → 証明 Y 文字」で示す (処理待ちが途中の編集や削除だと、差分は末尾に限らず、元のほうが短いこともある)。通知から、差分 (Monaco の diff editor。左 = 証明の版、右 = 元のコード、読み取り専用) と元のコードのダウンロード (`UNPROVEN_<source>`) を開ける。元のコードをバッファへ自動で戻すことはしない (戻すと証明と食い違う)

#### 5.4.2. 保存済みのイベント列の飛び (#878、ADR-0058)

保存の失敗・古い版が残した DB などで、IndexedDB の events に sequence の飛び (`events[i].sequence !== events[i-1].sequence + 1`) が残っていると、飛びをまたいだ記録のまま export した proof は検証に通らない。復元 (sessionStorage からの読み直し・IndexedDB からの再開・閉じたタブの開き直し) はこう扱う (`ui/tabs/restoredChain.ts` の `trimRestoredChain` と `TabManager.restoreContent`)。

- 記録は最初の飛びの手前で切り詰める。チェックポイントは、残したイベントを指すもの (`eventIndex < 残したイベント数`) だけを残す (署名済みを含む。切り詰めた先を指すものを残すと verifier が拒否する)。飛びが無くても、イベントの外を指すチェックポイントは外す
- バッファは切り詰めた記録の replay 版にし、保存されていた content (飛びより後のコードを含む) を §5.4.1 と同じ `unprovenContents` に `reason: 'sequence-gap'` で残す。飛びより後のイベントは同じ行の `truncatedEvents` に写し、**同じ transaction で** events ストアと `tabProgress` から消す (`SessionStorageService.preserveTruncatedEvents`)。失敗すれば何も変えない。DB のバージョンは変えない (行に任意の欄を足すだけ)
- 外したイベントは証明に戻さない (proof にも救出のメモリにも載せない)。以降の入力は、切り詰めた記録の続きとして同じタブに記録する
- 通知は §5.4.1 と同じ `unproven-content` で、行の `data-reason="sequence-gap"` と理由ごとの説明で知らせる
- 切り詰めた先の署名済みチェックポイントを外すので、そのタブの以後のチェックポイントはサーバの `checkpointIndex` と食い違って署名されない (時刻アンカーが付かない。proof は検証を通る)。署名の再開は別 Issue

---

## 6. 検証フェーズ

### 6.1. 3 検証モード

| Mode | 目的 | PoSW 反復再計算 | 検証時間 (1000 events) |
|------|------|------------------|------------------------|
| `fast` | 改ざん検出のみ | スキップ | ~50ms |
| `audit` | 部分的 PoSW 検証 (未実装、現状 full と同等) | (将来) 決定的サンプリング | 中 |
| `full` | 完全検証 | 全 event を再計算 | verify-cli (Node): ~15〜30 秒 / verify web (Worker): ~25 秒 |

`full` の時間は PoSW 反復が支配的 (legacy 1.2.0 は 1 event あたり 10000 回の SHA-256 で 15〜30 ms 程度。上の表の値は legacy のもの)。検証側の反復は `@noble/hashes` の同期 SHA-256 (`iterateSha256HexSync`) で全環境共通に計算する (#267)。以前は 1 反復ごとに `await crypto.subtle.digest` を挟んでおり、Promise のオーバーヘッドで Node では 10〜20 倍遅かった (1000 events で 2 分超)。web の値は headless Chromium で純 JS SHA-256 を計測した概算 (#267 トリアージ時点) で、ブラウザでは WebCrypto の await が軽いため改善幅は約 2 倍にとどまる。どちらも絶対値はマシン負荷で大きく揺れるので目安として扱う。

モード非依存で常に実行されるのは: メタデータ照合、ハッシュチェーン再計算、内容再生、署名チェックポイント検証。**`fast` で省略するのは PoSW 反復 (legacy の 1 event あたり 10000 回の SHA-256) のみ**。PoSW を持たない typing-proof@2 では省略するものが無く、どのモードでも同じ検査をして同じ結果になる (§6.5.3)。

### 6.2. 検証 6 レイヤ

この節は legacy 1.2.0 の検証器 (`verifyProofFile`) のレイヤ。typing-proof@2 の proof は仕様別の検証器 (§6.5) が同じ観点を §4.11・§4.12 の式で検査し、PoSW を持たず、token と署名 cp は `session-token@2` / `signed-checkpoint@2` を要求する。仕様と token / cp の種類が食い違えば、fast でも full でも拒否する。

```
[1] verifyTypingProofHash + verifyInitialHashRoot + verifyProofMetadata
[2] verifyChain (skipPosw 任意)
[3] verifyFinalChainHash
[4] verifyContentReplay
[5] verifyCheckpoints (unsigned)
[6] verifyProofSignedCheckpoints
```

**Layer 1: メタデータ整合性**
- `typingProofHash === SHA256(typingProofData)` を再計算照合
- `finalContentHash === SHA256(content)` を再計算照合
- fingerprint components から hash を再計算 → 申告 hash と一致
- `initialEventChainHash` の照合。root 式は proof の種別で分岐 (`verifyInitialHashRoot`):
  - **exam** (`proof.exam` あり): 試験モードの root 式 (v1 = `SHA256(fp ‖ nonce ‖ packageHash ‖ startToken)`、v2 = 末尾に `‖ problemContentHash`。`proof.exam.rootBinding` で分岐。§4.2)。proof 自己完結・package 不要
  - **anchored casual/class** (`proof.sessionStartToken` あり, ADR-0017): `SHA256(fp ‖ nonce ‖ serverNonce)`。加えてトークンの ECDSA を **registry で検証** (registry-only = C1。未登録 keyId は信頼しない)、鍵の有効期間/失効を `issuedAt` を anchor に判定、`token.fingerprintHash === proof.fingerprint.hash` (端末束縛)。成立で `rootAnchored=true`
    - **信頼しない環境の鍵の token (#321)**: 署名・鍵の有効期間・端末束縛がすべて通っても、token の鍵の `environment` が検証器の信頼する環境 (既定は `production` と `development`。§8.4) に無ければ `rootAnchored=false` とし、`untrustedTokenKey` (`FullVerificationResult.rootAnchorUntrustedKey`: `keyId` と `environment`) を返す。失敗ではないので `rootAnchorFailure` は付けず、`valid` / `integrityValid` / `metadataValid` は落とさない (token の無い proof と同じ扱い。`requireRootAnchor` なら `root-anchor-missing` の違反)。署名が壊れた token は環境によらず下の失敗
    - **token を検証できないとき (#329)**: 未登録 keyId・署名不正・端末束縛の不一致は、それだけでは改ざんとしない。root を token の `serverNonce` 込みの式で照合し、**合えば root は有効** (`metadataValid` は落ちない = 整合性 `proven` のまま) で `rootAnchored=false`、理由を `rootAnchorFailure` (`code`: `token-unknown-key` / `token-invalid` / `token-fingerprint-mismatch`、`reason`、`keyId`) で返す。総合の `valid` は false (exit 1)、`errorMessage` は `reason`。未登録 keyId のときだけ「検証器の registry が古い可能性」を出す (registry は append-only なので、実際に起きるのは古い検証器で新しい鍵の token を見る場合)。**合わなければ従来どおり root 不一致 = 改ざん** (`serverNonce` の書き換えはここで落ちる)。token を剥がしても、token の無い proof は `serverNonce` を含まない従来式で照合されるので root は合わない
  - **従来 casual/class**: `SHA256(fp ‖ nonce)`。`rootAnchored=false`
- `metadata` (pasteEvents, dropEvents, insertEvents, ...) を全イベント走査で再カウントして照合。`isPureTyping` は `evaluatePureTyping` (`typingProof/structuralEdit.ts`) が再計算する (advisory。`valid` を変えない。§7.1)

**Layer 2: ハッシュチェーン整合性**
- 各 event について:
  - `event.sequence === i` (連番)
  - `event.timestamp >= lastTimestamp` (単調)
  - `event.previousHash === 計算上の hash` (連鎖)
  - `event.posw.iterations === 10000` (PoSW 反復数申告)
  - `event.posw.intermediateHash === 10000 回反復後の hash` ← **fast モードではスキップ**
  - `event.hash === SHA256(previousHash + deterministicStringify(eventData_with_posw))`

**Layer 3: 最終ハッシュ照合**
- `proof.finalHash === 計算済み最終 chain hash` (二重申告のクロスチェック)
- `typingProofData.finalEventChainHash === 計算済み最終 chain hash`

**Layer 4: 内容再生**
- `contentSnapshot` / `templateInjection` / `contentChange` のみ抽出して順次適用
- 各 contentChange は range/offset に基づきテキスト挿入/削除を再現
- `inputType === 'insertFromInternalPaste'` かつ `rangeOffset == null` の `contentChange` は replay でスキップする (`verifyContentReplay`)。editor が出す内部ペーストの監査マーカーで、データを文書へ適用しない。実挿入を伴う内部ペーストは `rangeOffset` を持ち、通常どおり適用される
- 最終再生コンテンツが `proof.content` と完全一致

**Layer 5: チェックポイント整合性 (未署名分)**
- 各 checkpoint について:
  - `events[checkpoint.eventIndex].hash === checkpoint.hash`
  - `events[checkpoint.eventIndex].timestamp === checkpoint.timestamp`
  - `SHA256(event.data) === checkpoint.contentHash`
  - `eventIndex` 連番 (チェックポイント配列内で重複/逆順なし)

**Layer 6: 署名済みチェックポイント検証**
署名 envelope がある checkpoint のみが対象 (anchored)。一つでもあれば「temporal anchoring 利用」と判定。
- 各 envelope について:
  - payload version === 1
  - payload.poswIterations === 10000
  - payload.initialEventChainHash === proof root
  - payload.chainHash === events[eventIndex].hash
  - payload.contentHash === enclosing checkpoint の contentHash
  - keyId 解決: **信頼アンカーは registry のみ**。未登録 keyId は (envelope に publicKeyJwk が
    同梱されていても) fail。registry にある場合のみ同梱 JWK の一致を必須にする (すり替え検出)。
    署名は常に registry の公開鍵で検証する (攻撃者の自己署名 envelope を valid にしない)
  - `crypto.subtle.verify` で署名検証
  - 鍵 validFrom > serverTimestamp なら fail (未来鍵)
  - 鍵 revoked かつ serverTimestamp >= revokedAt なら fail。前なら warning 付き通過
  - 鍵 validUntil < serverTimestamp なら fail
  - registry entry の `validFrom` / `validUntil` / `revokedAt` が **parse 不能なら fail** (#233)。
    日時は手書き運用 (§9.4) なので typo が起こりうる。かつては parse 不能だと有効性検査ごと
    スキップされ、失効済みの鍵が黙って信頼されていた。fail-closed の粒度は **entry 単位**
    (registry 全体を無効化しない)。判定は `checkpointKeys/keyValidity.ts` に一本化されており、
    署名 cp / sessionStartToken / 出題者鍵 (`releaseTime` anchor) の 3 消費者が同じ実装を使う
  - **鍵の環境 (#321)**: 上の検査を全 envelope が通った後で、どれかの鍵の `environment` が検証器の信頼する環境
    (§8.4) に無ければ、署名 cp を時刻証拠に数えない: `anchored=false`・`valid=false`・`coverage` は署名 cp が
    0 件のときと同じ・`temporal` / `density` は null、`untrustedKeys` (`keyId` と `environment`) を付ける。
    改ざんではないので `reason` は付けず、総合の `valid` も落とさない (`requireSignedCheckpoints` なら違反)。
    環境の無い registry のエントリ (型を通らない JSON の registry) は信頼しない (fail-closed)
- envelope 配列全体:
  - 全 envelope で `sessionId` 一致
  - 全 envelope で `firstSeenAt` 一致 ← sessionId 流用防御
  - `checkpointIndex` 厳密増加
  - `eventIndex` 厳密増加
  - `serverTimestamp` 厳密増加
  - `previousSignedCheckpointHash` が直前 envelope の payload hash と一致 (連鎖)
- temporal 分析 (warning レベル。#320 / ADR-0016 の改訂節):
  - 記号: 署名 cp j について `e_j = events[eventIndex].timestamp` (ハッシュ対象の単調時計の相対 ms)、`s_j = serverTimestamp`。
  - 照合する点は検査を通った署名 cp と、root が検証済み (`rootAnchored`) なら token の基点 `(e = events[0].timestamp, s = issuedAt)`。
    未検証の token の `issuedAt` は書き換えられるので使わない。parse できない `issuedAt` も使わない。
  - 任意の 2 点 k < j で `(e_j − e_k) − (s_j − s_k) > max(60s, 1% × (s_j − s_k))` なら **post-hoc batch signing 疑い** フラグ
    (`POST_HOC_TOLERANCE_MS` / `POST_HOC_TOLERANCE_RATIO`)。隣接ペアごとではなく累積で照合するので、水増しできるのは
    セッション全体で許容差 1 回分。照合する点のイベント時刻が有限の数でなければフラグを立てる (fail-closed)。
  - 計量: `serverSpanMs` (サーバ時刻の幅)、`eventSpanMs` (最初から最後の署名 cp のイベント時刻の幅)、`maxEventLeadMs`
    (全ペア・基点込みの `Δe − Δs` の最大、負なら 0)。`clientSpanMs` (`clientTimestamp` の幅) と `ratio = serverSpan / clientSpan`
    は表示用の参考値で、判定に使わない (`clientTimestamp` は申告値)。
- アンカー密度分析 (ADR-0016、warning レベル / 任意で strict-fail):
  - `coverageRatio` (= 最終署名 cp の eventIndex / 全 event 数) は **末尾 1 点でも 1.0** になり薄いアンカーを見逃すため、
    署名 cp が指す **eventIndex / serverTimestamp のギャップ**を別途見る。
  - `maxGapEvents` = 連続署名 cp 間の eventIndex 最大ギャップ (先頭=event0 境界 / 末尾=最終 event 境界 を含む)。
    末尾 1 点なら先頭ギャップ大、先頭 1 点なら末尾ギャップ大で、どちらの偏りも捕捉する。
  - `maxGapServerMs` = 連続署名 cp 間 serverTimestamp の最大ギャップ (先頭は firstSeenAt 起点)。表示用の生の値で、判定には使わない
    (正直な無操作でも大きくなる。#320)。
  - `maxUnexplainedGapServerMs` = 連続署名 cp 間の `(s_j − s_{j−1}) − (e_j − e_{j−1})` の最大 (= イベント時刻で説明できない
    サーバ時刻の空白。先頭は firstSeenAt → 初アンカーの生の差)。考え込んで無操作の区間は `Δe ≈ Δs` なので数えない (#320)。
  - `maxUnanchoredEventSpanMs` = 連続署名 cp k, k+1 の間にある (cp を持たない) イベント x の `e_x − e_k` の最大
    (= 署名で挟まれていないイベントの時刻の幅)。最初の署名 cp より前・最後の署名 cp より後は数えない (typing-proof@2 だけは
    最初の署名 cp より前も、最初のイベント e_0 からの幅 `e_x − e_0` で数える。#1164、§4.12)。正直な editor は
    最後の cp から 10s (typing-proof@2 は 20s) で次のイベントに cp を作るので、その時間に収まる (#320)。
  - `firstAnchorLatencyEvents` = 最初の署名 cp までの未アンカー event 数。計測のみで判定には使わない (先頭ギャップとして
    `maxGapEvents` に必ず含まれるので、独立の条件にしても判定は変わらない。#603)。
  - `firstAnchorLatencyServerMs` = firstSeenAt → 初アンカーの ms。現アーキでは構造的に ~0 (session/start アンカー = ADR-0017 で意味化)。計測のみで gate には使わない。
  - **疎判定 `sparse`**: `maxGapEvents > 500` または `maxUnexplainedGapServerMs > 50s` または `maxUnanchoredEventSpanMs > 50s`
    (= legacy の cp の間隔の 5 倍、typing-proof@2 の間隔の 2.5 倍 (§4.5)。保守的な置きで実ログ調整待ち)。
    署名 cp の間のイベント時刻が有限の数でなければ `sparse` に倒す (fail-closed)。
  - 署名 cp レイヤは密度を**計量するだけ**で、`sparse` でも `signedCheckpoints.valid` は true のまま。不受理にするのは
    受理ポリシーの `requireAnchorDensity` (違反 `anchor-density-sparse`。§6.3.1、#296) で、整合性 (`integrityValid`) は落とさない。
    `signedCount === 0` (未アンカー) は対象外 = `density=null` で、ADR-0004「未アンカーは valid のまま」を維持
    (署名 cp の存在を求めるのは `requireSignedCheckpoints`)。
- 未署名の末尾 (#295、表示と三層保証の入力。`valid` には効かない):
  - `coverage.unsignedTailEvents` = 最後の署名 cp より後のイベント数 (`events.length - 1 - lastSignedEventIndex`、0 未満は 0)。
    署名 cp が無ければ `events.length`。この区間はどのサーバ署名にも覆われず、時刻の上界を持たない (オフラインで書き足せる)。
  - `coverage.terminalAnchored` = 署名 cp があり、最後の署名 cp の eventIndex が最終イベント (`events.length - 1`) を指すか。
  - 短いセッションでは先頭 1 点だけの署名でも `sparse` にならないので、密度とは別に見る。三層保証の時刻アンカーは
    `terminalAnchored` が false なら `anchored` を名乗らない (§6.3)。verify-cli は Anchoring 行に `last signed event #N` と、
    末尾が残るとき `! K trailing events are not covered by a signed checkpoint (unsigned tail)` を出し、verify (Web) は
    時刻アンカーカードの coverage 行と警告行に同じ情報を出す。

### 6.3. 検証成功判定

- `verifyProofFile` 全レイヤを `&&` で組み合わせる
- 署名済み checkpoint は `anchored=true` のとき必須レイヤ。`anchored=false` (旧 proof など) では他レイヤで成立すれば valid
- **三層保証の時刻アンカー (ADR-0020、表示語彙であって `valid` を置き換えない)**: `temporal: anchored` は
  root サーバアンカー ∧ 署名 cp が valid・密 (`sparse` でない)・post-hoc 疑いなし ∧ **最後の署名 cp が最終イベントを指す**
  (`coverage.terminalAnchored`。未署名の末尾がない) ∧ **token と署名 cp の sessionId が一致** (`sessionTokenMismatch` でない) のときだけ。
  最終状態への署名は「その時点の内容が存在した時刻の上界」をサーバ時刻で与えるもので、各イベントの実時刻を直接証明するわけではない。
  サーバ時刻証拠が一部だけ (疎 / post-hoc / 未署名の末尾 / root か cp の片方のみ) なら `partial`、無ければ `unanchored`
  (invalid な cp 連鎖と sessionId が食い違う cp は時刻証拠に数えない)。sessionId 不一致は改ざんではないので整合性は落とさない (#295)。
  空セッション (events 0 件) は署名 cp を持てず `anchored` にならず、署名 cp の無い旧形式は root アンカーだけなら `partial`
  試験は、問題パッケージとの束縛を確かめられたときだけ独立の値 `exam-t0` になる (#131)。**監督コードなしの試験 (§4.7) は、束縛が通っても
  `exam-t0` にせず**、試験でない記録と同じ規則で決める (#1624)。試験の root はサーバでアンカーしないので、署名 cp があっても `partial` まで
- **アンカー密度 (ADR-0016)** は既定 warning。`requireAnchorDensity` (verify-cli の `--require-anchor-density` 等) を渡したときのみ、受理ポリシーの違反 `anchor-density-sparse` として `valid` を落とす (exam/採点で opt-in。signed checkpoint レイヤの fail には合流させない。§6.3.1)
- **root サーバアンカー (ADR-0017)**: `sessionStartToken` があるとき token↔署名 cp の `sessionId` 一致も要求する (アンカーとチェーンの結びつき)。token はあるが検証できない (`rootAnchorFailure`、#329) は既定で fail (`valid: false`) だが整合性は落とさない (未知 keyId の署名 cp と同じ扱い。temporal は有効な署名 cp があれば `partial`、無ければ `unanchored`)。`rootAnchored=false` (token 無し = オフライン劣化 / 旧 proof) は既定 warning。`requireRootAnchor` (verify-cli の `--require-root-anchor`) を渡したときのみ、受理ポリシーの違反 `root-anchor-missing` として fail させる (exam の免除は `examBindingVerified` = 束縛検証合格が条件。自己申告の exam ブロックだけでは免除しない #131。high-stakes 採点で opt-in)
- **版の扱い (#223 / #995)**: 公式の verify-cli と verify (Web) は、すべての proof を §6.5 の `verifyProofBySpec` で検証する。検証規則を持つ版・仕様 (§6.5.1 の表) への完全一致だけを受け、それ以外は検査を 1 つも実施せずに拒否する。`version` は `typingProofHash` の入力ではないので、対応していない版を 1.2.0 の規則で読んで「通った」とは言わない
  - 対応していない版 (`1.0.0`・`1.1.0`・`2.0.0` など) と、版が無い・不正な形 (`'abc'` / `'1'` / `'1.2.0-beta'`) は `valid: false`。三層保証の整合性は `failed` ではなく `not-evaluated` (検査していない。ADR-0020 の語彙への追加)、時刻アンカーは `unanchored`
  - **表示層 (Web / CLI で同じ結論)**: 「対応していない版」と出し、改ざんとは書かない。verify-cli は exit 1 で、`Error:` に版の理由、`--result-json` に `failedCheck: "version"` と `support` (`status`・`code`・正規化した `declared`) を出す。verify (Web) は `component: 'version'` の error 1 件で `failed` にする。どちらも、検査ごとの行・カードは失敗ではなく「未評価」と出す
  - 版は対応しているのに構造が合わない 1.2.0 の proof (`malformed` の `structure-invalid`) も `not-evaluated` だが、版のせいではないので `failedCheck` と Web の `component` は `metadata` にする (`unsupportedLayer`)
  - 表示してよい自己申告の版は、数字に正規化した値 (`support.declared`) だけで、不正形式の値は stdout / DOM / JSON に補間しない。固定は `webCliParity.test.ts`
  - 版の判定は §6.5.1 の registry だけが行う。下限と major の比較で受理していた `verifyProofFile` の入口の従来のゲート (と結果の `versionStatus`) は撤去した (#1034)。`verifyProofFile` は legacy 1.2.0 の検証器の中身で `proof.version` を見ず、shared の公開入口からも外した
- レイヤ間優先順位: metadata → chain → finalHash → checkpoint → content → signedCheckpoint
- いずれかが false なら、エラー位置 (event index) とメッセージを返す

#### 6.3.1. 受理ポリシー (#296, ADR-0043)

整合性 (改ざんされていないか) とは別に、採点者が opt-in で足す受理要件。判定は shared の `evaluateAcceptancePolicy` (純関数) 1 か所で、仕様別の入口 `verifyProofBySpec` が `policy` から受け、各仕様の検証器 (legacy 1.2.0 は内部の `verifyProofFile`) が評価する。

| 要件 (`AcceptancePolicy`) | verify-cli | 違反 code | 違反の条件 |
|---|---|---|---|
| `requireRootAnchor` | `--require-root-anchor` | `root-anchor-missing` | `rootAnchored` でない (exam は、入口が問題パッケージで束縛を検証して合格したとき (`examBindingVerified`) だけ免除。呼び出し側が申告する口は無い。#131 / #1034) |
| `requireAnchorDensity` | `--require-anchor-density` | `anchor-density-sparse` | `density.sparse` (署名 cp 0 件は `density=null` で対象外) |
| `requireSignedCheckpoints` | `--require-signed-checkpoints` | `signed-checkpoints-missing` | `coverage.signedCount === 0` |
| `requireTerminalAnchor` | `--require-final-anchor` | `terminal-anchor-missing` | `!coverage.terminalAnchored && coverage.unsignedTailEvents > 0`。違反に `unsignedTailEvents` を添える (署名 cp 0 件は全イベントを未署名の末尾として数える。イベント 0 件の proof は対象外) |

- `integrityValid` = ポリシーを何も足さないときの結論 (version・メタデータ・チェーン・token の検証失敗 #329・署名 cp の失敗・token と cp の sessionId 不一致のどれも無い)。ADR-0020 の `assurance.integrity` や Tier A バンドルの `integrityValid` とは別の値
- `policy = { applied, evaluated, violations }`。`applied` は 4 要件とも boolean で残す。**`integrityValid` が false なら評価しない** (`evaluated: false`、`violations` は空)。改ざん proof の値で要件を語らず、違反と改ざんを混ぜない
- `valid = integrityValid && violations.length === 0`。`errorMessage` は整合性の理由を優先し、整合性が通っていれば最初の違反の文言 (並びは `anchor-density-sparse` → `root-anchor-missing` → `signed-checkpoints-missing` → `terminal-anchor-missing`)
- verify (Web) はポリシーを適用しない (署名 cp の有無・最終署名・未署名の末尾を表示するだけ)。CLI の違反は同じ shared の `coverage` から来る (`webCliParity.test.ts` が固定)
- 提出期間 (time-box) と LMS の受領時刻は入れない (ADR-0013 の advisory のまま)
- **検証器の外で合流する要件**: 監視証拠の `--require-screenshots` / `--require-screen-share` (ADR-0061) と、SEB の `--require-seb` (#1053。§6.4)・入力条件の `--require-input-conditions` (#1324。§6.4) は、`AcceptancePolicy` に入れず、verify-cli が上の結果の `policy.violations` に足す。SDK (`@typedcode/verifier`) の `policy` では指定できない。評価しない条件 (整合性が落ちたとき) は同じ

### 6.4. 試験束縛検証 (grader, ADR-0006)

試験モード proof には上記 6 レイヤに加え `verifyExamBinding` がある。**完全オフライン**で動く。root 束縛 (上記 Layer 1 の exam 分岐) は proof 自己完結なので package 不要だが、**真正性 (本物の問題か) と内容束縛は問題パッケージ (`.tcexam`) を grader に渡したときのみ**検証できる。

0. **バージョンゲート (#223)**: `proof.exam.examProofVersion` が `EXAM_PROOF_VERSION` と異なれば、暗号検査に入る前に束縛失敗 (欠落は 1 とみなす = 旧 proof 互換)。package 側の `formatVersion` は `parseExamPackageManifest` / `parseExamPackageManifestResult` が `EXAM_PACKAGE_FORMAT_VERSION` と照合し、正規に署名されていても異なる値は拒否する (理由つきの `parseExamPackageManifestResult` は `unsupportedFormatVersion` と `malformed` を区別し、`newer` で新旧を示す。表示層はこちらを使う。editor の取込ゲート・verify の問題パッケージ読込・verify-cli の `--exam-package` はいずれも拒否理由を出し分け、「より新しい形式 (最新のアプリを使う)」「もう対応しない形式 (出題者に新しいパッケージを依頼)」「形式不正」を取り違えさせない)
1. package 署名を `examAuthorityKeys` で検証 → 本物の問題。**信頼は registry 登録鍵に限る** (未登録 keyId は同梱公開鍵があっても untrusted = 自己署名を排除)。鍵の有効期間/失効も `releaseTime` を anchor に判定 (validFrom 前・validUntil 後・失効後 release は reject、失効前 release は warning 付き trust)。anchor が出題者自己申告な点の限界は [ADR-0006 セキュリティ硬化](adr/0006-exam-mode-sealed-problem-binding.md) 参照
2. `packageHash` 再計算 = `proof.exam.packageHash` → この問題に束縛
3. root 再計算 (`fingerprintHash, nonce, packageHash, proof.exam.startToken`) = `initialEventChainHash` → **T0 以降に開始** (token は proof 同梱なので out-of-band 不要)。`startToken` が監督コードなしの試験の固定値なら、T0 以降に開始したことは**言えない** (下の「監督コードなしの試験」)
4. `startToken` で package を復号 → 平文 `problemContentHash` = `proof.exam.problemContentHash` → 答案はこの問題のもの
5. **識別子の照合** (#273): `proof.exam` の `examId` / `variant` (v1 は `problemId` も) は proof 側の自己申告で、packageHash・root・内容ハッシュのどれにも含まれない。署名済み manifest と一致しなければ束縛失敗 (`identifiersMatch=false`、`reason` と `mismatchedIdentifiers` に不一致の識別子名)。`variant` は `null` と未指定を同一視し、それ以外は厳密一致。**v2 の `problemId` は manifest と照合しない** (`manifest.problemId` はバンドルの固定ラベルで、実際の問題は手順 4 の bundle 検索 + per-problem hash が保護する)。合格時のみ `verifiedIds` (検証済みの識別子) を返し、Web / CLI の表示・機械可読出力はこれを使う。package 未提供・束縛失敗のときの識別子は自己申告であり、CLI は `(self-reported)`、Web は「自己申告・未検証」と明示する

   **5b. スターターの照合** (#718): proof のイベント列にある `templateInjection` の `data.content` (再生で文書を置き換える値) を、手順 4 で引いた問題の封印 starter (`starter?.content ?? ''` = S) と比べる。自己申告の `templateName` / `templateHash` / `contentHash` / `contentLength` は使わない。結果は `starter: { status, reason?, eventIndex? }` で、`mismatch` は束縛失敗 (`valid=false`)。改造クライアントが完成コードを「雛形」として注入し、正規の署名・full 検証・受理ポリシーを通す経路を塞ぐ (署名 API が現実の打鍵を証明するわけではない点は変わらない)

   | 場面 | status |
   |---|---|
   | S 非空・注入がすべて content === S (正規 editor は `#2` に 1 回。複数・編集後の同値再注入も文書を封印内容に戻すだけなので可) | `matched` |
   | S 非空・注入なし (文書に入ったのは打鍵だけ) | `matched` |
   | S 空 (スターターなし)・注入なし | `matched` |
   | S 空・注入あり / content !== S の注入 (別内容・別問題の starter・後置注入) / data が `{content: string}` でない | `mismatch` (最初の該当 event の index) |
   | v1 (legacy 平文。starter を機械的に取り出せない) | `not-evaluated` (`valid` に影響させない。保証を増やさない) |

   手順 1〜5 のどれかで失敗したときは `starter` を載せない (照合済みと表示しない)。`contentSnapshot` の全文置換は照合に入れない (乖離した snapshot は既に `isPureTyping=false` になり、黙って通らない。§5)。`templateInjection` の量の開示 (#416) と `isPureTyping` の定義は変えない

   **5c. 許可言語の照合** (#727): proof の自己申告 `language` (提出時のタブの言語) を、署名済み manifest の `allowed.languages` と比べる。v2 は手順 4 で引いた問題が starter を持てば、その `starter.language` も許可集合に入れる (`/author` は starter の言語を拡張子から決め、許可言語と突き合わせないので、入れないと正規の package の starter の言語で落ちる)。比較は完全一致で、大文字小文字や空白を正規化しない (manifest は署名対象で、editor はその文字列をそのまま言語 id と `proof.language` にする)。結果は `language: { status, reason? }` に載せ、判定は shared の `exam/examLanguage.ts` (editor の言語の選択・変更・実行・HTML プレビュー開始の各境界も同じ関数を呼ぶ)。

   | 場面 | status |
   |---|---|
   | `language` が許可集合に入る | `allowed` |
   | 入らない / 文字列でない・欠落 (fail-closed) | `not-allowed` (束縛失敗。`valid=false`) |
   | `allowed.languages` が空 (制限なし。editor も制限しない) | `not-evaluated` (`valid` に影響させない) |

   手順 1〜5 のどれかで失敗したときは `language` を載せない。starter と言語の両方が落ちたときの `reason` は starter のもの。`proof.language` は提出時の言語の申告で、試験中に実行した言語の全履歴を保証しない (チェーンの整合性とは別の「試験条件の違反」として束縛結果にだけ出す)。legacy 1.2.0 の proof の `language` はハッシュにも署名にも入らない申告値なので、verify-cli (`Languages:` 行の注記) と verify Web (行のラベル) は、この照合が申告値に対するものだと PASS / FAIL とも表示する (#911)。言語の決定・変更の履歴を束縛して照合するのは新仕様で、editor の既定は #937 からこちら (#731・#810)。**typing-proof@2 の proof** (#914) は、チェーンの `languageSet` から導いた言語の履歴の**全体** (と申告の `language`) を許可集合と照合し、1 件でも外れたら `problemBinding` が `exam-language-not-allowed` で落ちる (途中で許可外の言語に切り替えて戻した proof も落ちる)。履歴を導けない proof は、許可言語の制限があれば入らない側に倒す。許可集合 (starter の言語を含む) と完全一致の比較は legacy と同じ
6. **time-box** (advisory): `releaseTime ≤ 提出時刻 ≤ deadline`。実際の提出時刻は外部 (Moodle)。verify-cli は `--submitted-at` で渡せ、未指定なら window 表示のみ (`withinWindow=null`)。**`withinWindow=false` は `verifyExamBinding` の `valid` には合流しない** — 提出窓の管理は Moodle が唯一の正で、遅延提出は失格条件ではない ([ADR-0013](adr/0013-exam-schedule-advisory-keep-manifest-format.md) / §4.7)

配線: **verify-cli** は `--exam-package <file.tcexam>` で渡す (任意、未指定なら root 束縛のみ表示し「package 未提供」を明示)。**verify(web)** は試験束縛カードで root 束縛を常時表示し、「問題パッケージを読み込む」で `.tcexam` を取り込み当該タブを再検証して完全束縛を表示する。package 指定で束縛が失敗すれば全体を invalid とする。**package を渡したのに `exam` ブロックが無い proof も invalid** (#218) — 一斉採点で casual proof が混ざると束縛が一切検証されないまま通過するため、ゲートのサイレント無効化を許さない (ZIP では per-proof に失敗させる)。

**typing-proof@2 の問題束縛** (#914・#1141、`specs/typingProofProblemBinding.ts`): 問題パッケージは exam-package@2 のファイル (§4.12) で、手順は上の v2 と同じ順 (パッケージを読む → 出題者鍵を `releaseTime` で判定 → 署名 → `computeExamPackageHashV2` = `exam.packageHash` → `examId` / `variant` の照合 → 監督コードで復号 → `exam.problemId` でバンドルを引いて `computeBundleProblemHash` = `exam.problemContentHash` → starter の照合 (5b) → 許可言語 (5c、履歴の全体))。root の照合 (手順 3) は検証器の `root` の検査が受け持つ (root に packageHash・startToken・problemId・problemContentHash が入る)。版のゲート (手順 0) は無く、パッケージの識別子 (`kind`・`specVersion`) は署名 core の検査で縛る。time-box は advisory のまま (結論に合流させない)。 `.tcexam` を渡せば `exam-package-malformed` で落ちる。`seb` の指定は署名と `packageHash` に入るので書き換えれば落ちる。SEB の記録との照合は、この束縛の合否には入れない (次の段落)。

**監督コードなしの試験** (#1624、[ADR-1624](adr/1624-exam-without-a-proctor-code.md)): `exam.startToken` が固定値 (§4.7) の proof には、limitation `exam-start-not-bound` を付ける。`startToken` だけで決まり、パッケージの有無・束縛の合否によらない。legacy の試験の proof でも同じ値なら付ける。束縛の検査と `valid`・`integrity` は変えない。verify (Web) と verify-cli はこの limitation を見て、三層保証の時刻アンカーを `exam-t0` にせず (§6.3)、監督コードなしの試験であることと、いつ始めたかはこの記録から分からないので配った側の記録 (Moodle の受験開始など) で確かめることを出す。`--result-json` に専用の項目は無い (`temporal` が `exam-t0` にならない)。

**SEB の記録の照合** (#1053、[ADR-0064](adr/0064-seb-mode-with-config-key-attestation.md) 決定 3 の 5): `typing-proof@2` の proof に残った SEB の記録 (`sebAttestation` / `sebAbsent`。§4.12) を、問題パッケージの `seb.configKeys` と照合する。shared の純関数 `summarizeSebEvidence` (`sebEvidence.ts`) 1 か所で、verify-cli と verify (Web) が同じものを使う。材料は検証を通った値だけで、記録は署名・鍵・`chainHash` の検査を通って数えたもの (`detail.sebAttestations.verifiedEventIndexes`)、Config Key は束縛の検査をすべて通ったパッケージのもの (`detail.examBinding.seb`)。信頼しない環境の鍵の記録は数えない (#987)。授業・課題の配布物 (`tcclass/4`) の指定との照合は §5.2.2 (#1639)。

式は SEB の `SafeExamBrowser.security.configKey` と同じ (実機で確かめた。ADR-0064)。`configKeys` のどれか 1 つで等しければ、その記録は合う:

```
configKeyHash == lowercase_hex(SHA-256(UTF-8(url から #fragment を除いたもの + configKey)))
```

Config Key は `.seb` の設定から次の規則で計算する (#1599。`packages/author/src/seb/`。SEB の macOS 版の `SEBCryptor.m` に合わせ、実機の値で確かめた)。設定を空白の無い JSON に似た文字列にし、その UTF-8 の SHA-256 を小文字の hex にする。

- どの深さの dict からも `originatorVersion` を除き、値が空の dict になるキーも除く (除いた結果で空になるものも含む)。配列の中の空の dict は `{}`、空の配列は `[]` のまま残す
- dict のキーは大文字小文字を畳んだ符号順、同じなら元の符号順。配列の順は変えない
- **キーも文字列もエスケープしない** (`"` と `\` も生のまま)。だから JSON としては読めないことがある
- `<data>` は改行の無い Base64、`<integer>` は 10 進 (符号つき 64 bit)、`<real>` は C の `%.15g` の `e` を `E` にしたもの (0 は `0`)
- `<string>` の中の改行は、ファイルに書かれたまま (CRLF を LF に直さない。macOS の読み方と同じ)
- `<date>`・64 bit に入らない整数・有限でない実数は、書き方が決まらないので計算しない

照合した結果の code は次の 4 つで、上から順に当てはまったもの 1 つになる。

| code | 条件 |
|---|---|
| `seb-opened-outside` | SEB の外で開いた記録 (`sebAbsent`) が 1 件でもある |
| `seb-config-key-mismatch` | 数えた `sebAttestation` のうち 1 件でも、どの Config Key とも合わない |
| `seb-not-recorded` | 数えた `sebAttestation` が 1 件も無い |
| `seb-match` | 数えた `sebAttestation` がすべて合う |

照合の対象にならないときは、記録について何も言わず、理由の code だけを返す。これも上から順に見る。

| code | 条件 |
|---|---|
| `seb-unsupported-spec` | proof の仕様が SEB を記録しない (`typing-proof@2` でない) |
| `seb-package-not-provided` | 問題パッケージを渡されていない |
| `seb-binding-not-verified` | 渡されたパッケージへの束縛を確かめられていない (検査に落ちた、proof に `exam` が無い) |
| `seb-not-specified` | パッケージが SEB を指定していない (`seb: null`) |

- **整合性が通らなかった proof と、検査していない proof では照合しない** (結果そのものが無い)。記録の中身を信用できないため
- **受理要件 `requireSeb`** (verify-cli の `--require-seb`): 既定は off で、付けなければ出力も終了コードも変わらない。付けたら、`seb-match` 以外は対象外も含めてすべて違反になり、上の code がそのまま違反 code になる。`valid` だけを落とし、`integrityValid` は落とさない (ADR-0043)。パッケージを渡して束縛に落ちた proof は、問題束縛の失敗で exit 1 になる (受理ポリシーは評価しないので `violations` は空。理由は `--result-json` の `seb.code` に残る)
- **verify (Web)** は、照合したときだけ試験束縛のカードに結果を 1 行出す。受理の判定は持たず、`valid`・タブの状態・信頼の表示にも効かない。対象外のときは何も出さない
- **結果に入れるのは code とイベントの番号だけ**。記録の `url` とハッシュは受験者が書ける値なので返さない
- **`seb-match` は、SEB で受けたことの証明ではない**。Config Key は .seb ファイルから計算できるので、.seb を持つ人は SEB の外でも合うハッシュを作れる (§2 の 10 行目)。反対に `seb-config-key-mismatch`・`seb-not-recorded`・`seb-opened-outside` も、不正の認定ではない (前の SEB を終えずに別の .seb を開いた、サーバに届かなかった、でも起きる)

**入力条件の照合** (#1324、[ADR-1017](adr/1017-signed-exam-input-conditions.md) 決定 5): 問題パッケージの `input` (§4.12 の「editor の入力条件」) と、`typing-proof@2` の proof の記録を照合する。shared の純関数 `summarizeInputConditions` (`inputConditions.ts`) 1 か所で、verify-cli と verify (Web) が同じものを使う。材料は、整合性を通った proof のイベントと、束縛の検査をすべて通ったパッケージの値 (`detail.examBinding.input`) だけ。

照合できないときは、理由の code だけを返す。上から順に見る。

| code | 条件 |
|---|---|
| `input-unsupported-spec` | proof の仕様が、照合に要る記録を持たない (`typing-proof@2` でない) |
| `input-package-not-provided` | 問題パッケージを渡されていない |
| `input-binding-not-verified` | 渡されたパッケージへの束縛を確かめられていない |

照合したら、貼り付けとドロップ・入力の補助のそれぞれに 1 つずつ code を返す。

| 対象 | code | 条件 | 要件を立てたとき |
|---|---|---|---|
| 貼り付けとドロップ | `external-input-not-specified` | `externalText` が null (`input` が null のときも) | 受理 |
| | `external-input-allowed` | `"allow"` | 受理 |
| | `external-input-recorded` | `"deny"` で、外部入力の記録がある | 違反 |
| | `external-input-none` | `"deny"` で、外部入力の記録が無い | 受理 |
| 入力の補助 | `assist-not-specified` | `assist` が null (`input` が null のときも) | 受理 |
| | `assist-allowed` | 3 項目とも `true` | 受理 |
| | `assist-differs` | `false` の項目が、有効と読める宣言が 1 つでもある | 違反 |
| | `assist-declaration-missing` | 上に当たらず、宣言が無いか、`false` の項目の値を読めない宣言がある | 違反 |
| | `assist-as-specified` | `false` の項目が、すべての宣言で切れている | 受理 |

- **外部入力に数えるもの**: `externalInput`、内部の貼り付けの記録と結び付かない `edit.kind` の `paste`・`drop`、`replacementSource` が `pasted`・`mixed` の置換。同じ操作が 2 件に残るときは 1 件に数える。`insertReplacementText` というだけの編集 (音声入力・単語予測) は数えない
- **元のコピーを確かめられない内部の貼り付け**は外部入力に数えず、`unconfirmedInternalPastes` に別に載せる。別のタブからコピーすると、正直な記録でもこの形になる
- **補助の宣言**は、すべての `environmentProbe` の `editorAssist` を見る (開始・再開・復帰)。editor の自己申告で、入力の速さや形からは推測しない
- **整合性が通らなかった proof と、検査していない proof では照合しない** (結果そのものが無い)
- **受理要件 `requireInputConditions`** (verify-cli の `--require-input-conditions`): 既定は off で、結論も終了コードも変わらない (照合の結果は参考として出す)。付けたら、表の「違反」と、照合できない 3 つの code がそのまま違反 code になる。`valid` だけを落とし、`integrityValid` は落とさない (ADR-0043)。SEB の要件と違い、「指定なし」は違反にしない (破る条件が無い)。パッケージを渡して束縛に落ちた proof の扱いは SEB の要件と同じ
- **verify (Web)** は試験束縛のカードに結果を出すだけで、受理の判定は持たない。渡されたパッケージへの束縛を確かめられないときは「照合していない」と出し、ほかの照合できない理由では何も出さない
- **違反は不正の認定ではない**。保存したパッケージを読めずに再開したときや、補助を切れなかったときは、正直な受験者の記録でも違反になる

### 6.5. 仕様別の検証と共通の結果 (#809, ADR-0053)

shared の `verifyProofBySpec` (`packages/shared/src/specs/`) は、proof の版から検証器を 1 つだけ選び、結果を共通の形で返す入口 ([ADR-0053](adr/0053-versioned-verification-contracts.md))。**公式の verify-cli と verify (Web) は、legacy 1.2.0 も新仕様もすべてこの入口で検証する** (#933 / #934 / #995。§6.5.5。呼び出しは `@typedcode/verifier` を通る = #1123)。legacy 1.2.0 の判定と出力は、`verifyProofFile` を直接呼んでいたときと変わらない (`specLegacyProjection.test.ts` が 2 つの経路を突き合わせる)。結果の型名は内部用で、公開する名前は #811 で確定する。

#### 6.5.1. 識別と対応表

識別は静的な registry への**完全一致だけ**で行う。大小比較や「同じ major だから」で対応済みにしない。`unsupported` / `malformed` では検証器を呼ばず (未知の版を 1.2.0 の規則で読まない)、検証に失敗しても別の版で試し直さない。

| 入力 | `support.status` (`code`) | 検証器 |
|---|---|---|
| object でない | `malformed` (`not-an-object`) | なし |
| `kind: 'typing-proof'`・`specVersion: 2` で、typing-proof@2 の構造 (§5.3 の `isTypingProofV2Structure`) | `supported` (`spec: 'typing-proof@2'`) | `verifyTypingProofV2` (`specs/typingProofV2Verifier.ts`。#1141) |
| `kind: 'typing-proof'`・`specVersion: 2` だが構造が不正 (キー集合の過不足・`version` との同居・`mode` が値域外・`exam` と `sessionStartToken` の同居・`TYPING_PROOF_V2_EVENT_TYPES` 外のイベント型など) | `malformed` (`structure-invalid`) | なし (legacy の検証器に落とさない) |
| それ以外の `kind` か `specVersion` のキーを持つ (新形式の識別子。`version` と同居していても legacy に落とさない) | 形が正しければ `unsupported` (`kind-not-registered`。`typing-proof` の `specVersion: 3` や、読むのをやめた `specVersion: 1` (#1403) など)、不正 (片方が無い・`kind` が `^[a-z][a-z0-9-]{0,63}$` でない・`specVersion` が 1 以上の整数でない) なら `malformed` (`kind-malformed`) | なし |
| `version` が無い / `MAJOR.MINOR.PATCH` でない (`parseVersionStrict`) | `malformed` (`version-missing` / `version-malformed`) | なし |
| `version === '1.2.0'` で、legacy の検証器に渡せる構造 | `supported` (`spec: 'legacy-typing-proof@1.2.0'`) | `verifyProofFile` (+ exam なら `verifyExamBinding`) |
| `version === '1.2.0'` だが構造が不正 (`typingProofHash`・`typingProofData` と `metadata`・`content`・`proof.events` (`verifyEventArrayStructure`) の欠落や型違い、`LEGACY_1_2_0_EVENT_TYPES` 外のイベント型 (`languageSet` を含む。#914)、`checkpoints`・署名 envelope・`sessionStartToken`・`exam`・`fingerprint` の型違い) | `malformed` (`structure-invalid`) | なし |
| それ以外の正しい形の版 (`1.0.0`・`1.1.0`・`1.3.0`・`2.0.0` など) | `unsupported` (`version-not-registered`) | なし |

legacy として対応する proof の版は、凍結 proof (#581) がある `1.2.0` だけ (2026-11-20 メンテナ決定。ADR-0053 §2)。結果に写す自己申告の識別子は、厳密に parse できた版の数字から組み直した値、上の文字種に合う `kind`、整数の `specVersion` だけで、生の文字列は載せない (shared/AGENTS.md 不変条件 11)。

legacy 1.2.0 の中の方式は、版ではなくブロックの有無で分かれる (1.2.0 の仕様の一部):

| 方式 | 見分け方 | root の式 (§4.2) | 問題パッケージ |
|---|---|---|---|
| アンカー無し | `exam` も `sessionStartToken` も無い | `SHA256(fp ‖ nonce)` | なし |
| sessionStartToken (ADR-0017) | `sessionStartToken` があり `exam` が無い | `SHA256(fp ‖ nonce ‖ serverNonce)` | なし |
| exam v1 (ADR-0006) | `exam` があり `rootBinding` が `'v2'` でない | `SHA256(fp ‖ nonce ‖ packageHash ‖ startToken)` | `.tcexam` (`formatVersion` 1、平文は単一問題) |
| exam v2 (ADR-0012) | `exam.rootBinding === 'v2'` | 上の末尾に `problemContentHash` | `.tcexam` (`formatVersion` 1、平文は `tcexam-exam/1` の N 問バンドル) |

`exam` と `sessionStartToken` の両方を持つ proof は exam の式で検証し、token は使わない (`sessionAnchor` は `not-applicable`、token の鍵は `trust.keys` に載せない)。

typing-proof@2 の検証器 (#914・#1141) は、構造を確かめた proof を root → chain (sequence・時刻・previousHash・`computeEventHashV2`・チェーンの中の記録と外の証拠の突き合わせ) → 最終 hash → metadata (`typingProofHash === computeFinalHashV2(typingProofData)`・`finalContentHash`・legacy と同じ再カウント・`proof.totalEvents`) → content (legacy と同じ再生) → 未署名 cp → 署名 cp → session token → 申告 (mode・言語) → 問題束縛 (§6.4) の順に見る。式は §4.11・§4.12 の純関数を使い、検証器で再実装しない。legacy より甘くしない: legacy の `verifyProofFile` が見る検査はどれも fail-closed で見る。

- **root**: anchor は `exam` があれば exam、`sessionStartToken` があれば session、どちらも無ければ none。`computeRootV2` を再計算して `initialEventChainHash` と最初のイベントの `previousHash` (イベントが無ければ `proof.finalHash`) に照合する。その前に、root に入る `typingProofData.fingerprintHash` を `fingerprint.hash` と `computeFingerprintHashV1(fingerprint.components)` の両方に照合し、合わなければ `root: fingerprint-mismatch` (legacy の `verifyInitialHashRoot` と同じく、表示に使う components の差し替えを落とす)。`mode` が anchor と合わない (`mode === 'exam'` ⇔ exam) と root を計算できず、`root: root-mismatch` と `declarations: mode-mismatch`
- **署名 cp** (signed-checkpoint@2): payload の検査 (legacy の `version: 1` の envelope はここで落ちる) → keyId を `trust.checkpointKeys` で引く → 署名 → 鍵の有効期間 (`serverTimestamp`) → 照合値 (sessionId・firstSeenAt は全 cp で同じ、`checkpointIndex` は 0 からの連番、`eventIndex` と `serverTimestamp` は狭義増加、`previousSignedCheckpointHash` は直前の cp の `computeCheckpointLinkHashV2` (最初は null)、`totalEventsSincePrevious` は直前の cp の eventIndex (最初は -1) からの差、`initialEventChainHash` は root、`chainHash` と `contentHash` は包む cp と指すイベント)
- **session token** (session-token@2): keyId を引く (無ければ `token-unknown-key`) → 署名 (署名 cp の envelope や legacy の token は payload の検査で落ちて `token-invalid`) → 鍵の有効期間 (`issuedAt`。外れたら `token-invalid`) → `fingerprintHash` が proof と一致 (`token-fingerprint-mismatch`) → sessionId が最初の署名 cp と一致 (`token-session-mismatch`)。serverNonce は root の anchor そのもので、root の照合で束縛済み
- **申告**: `language` がチェーンから導いた言語の履歴の最後と一致 (`language-mismatch`)、履歴の規則違反 (`language-history-invalid`)、mode と anchor の食い違い (`mode-mismatch`)
- 受理方針の材料: `rootAnchored` は `sessionAnchor` が `pass`、exam の免除は `problemBinding` が `pass`、署名 cp の被覆と密度は legacy と同じ計量 (`computeCoverage` / `computeDensity`)

- **PoSW の検査が無い**: `posw` は `full` でも `fast` でも `not-applicable` で、限界 `posw-not-recomputed` は付けない。確かめていないのではなく、仕様に無い ([ADR-0068](adr/0068-threat-model-and-drop-posw.md) 決定 4)。したがって `fast` でも `integrity` は `proven` になりうる (legacy の `fast` は `partial` のまま)
- **チェーンの中の記録を外の証拠と突き合わせる** (§4.12)。食い違いは `chain` の失敗
- **最初の署名より前の幅も見る** (§4.12、#1164)
- 組める token・署名 cp・問題パッケージは `@2` のものだけ (§4.12 の組み合わせ)。ほかの版の envelope は、正しく署名されていても payload の検査で落ちる

#### 6.5.2. legacy 1.2.0 の制限

- **版が証拠に束縛されていない**: `version` は `typingProofHash` の入力ではない。受理する版の間で名乗り替えても検出できない (§8.1)。legacy 1.2.0 の結果には常に limitation `legacy-spec-version-unbound` を付ける。新仕様の安全性 (版の束縛) を旧ファイルへ後付けしない。typing-proof@2 の結果には付けない (識別子はタグで root と最終 hash に束縛される)
- `mode`・`language` の申告は証拠に束縛されていない (§8.1)。`declarations` は常に `not-applicable`
- 出題者鍵の有効期間は、出題者の自己申告の `releaseTime` で判定する (§6.4 手順 1)。出題者鍵の判定に進んだら limitation `exam-key-anchor-self-declared` を付ける
- 監督コードなしの試験には limitation `exam-start-not-bound` を付ける (§6.4。typing-proof@2 でも同じ)
- 評価時刻 (`evaluationTime`) は判定に使わない。鍵の有効期間・失効は証拠側の時刻 (署名 cp の `serverTimestamp`・token の `issuedAt`・パッケージの `releaseTime`) で判定する (§8.4)。評価時刻は結果の `evaluation.time` に写して残すだけ

#### 6.5.3. 結果の各軸

| 軸 | 意味 |
|---|---|
| `support` | 対応状況 (上の表)。`supported` のときだけ `spec` が付く |
| `notEvaluated` | `supported` の proof の検証を始めなかったときだけ付く理由 (#1060。§6.5.6)。`code` は `max-events-exceeded` だけ |
| `checks` | 項目別: `structure`・`metadata` (`typingProofHash` と再カウント)・`root`・`chain` (sequence・時刻・previousHash・反復数・hash)・`posw` (`intermediateHash` の再計算。PoSW を持たない typing-proof@2 では常に `not-applicable`)・`finalHash`・`content`・`checkpoints` (未署名 cp)・`signedCheckpoints`・`sessionAnchor`・`problemBinding`・`declarations` (申告の `mode`・`language` が証拠と合うか。typing-proof@2 が持ち、legacy は常に `not-applicable`。#914)。それぞれ `pass` / `fail` (`code` つき) / `not-checked` / `not-applicable` |
| `integrity` と `limitations` | 保証範囲。`integrity` は語彙だけ ADR-0020 / ADR-0031 と同じ (`proven` / `partial` / `failed`) で、`checks` だけから導く (下の写像の規則)。`unsupported` / `malformed` と、`notEvaluated` が付いた結果では `not-evaluated`。`limitations` は省略・欠落した検査と legacy の制限の code |
| `trust` | 鍵の信頼。`snapshot` は呼び出し側が渡した信頼の入力の識別 (`label` と、`{ checkpointKeys, checkpointKeyEnvironments, examAuthorityKeys }` を `deterministicStringify` した SHA-256 の `digest`)。`keys` は証拠に現れた鍵ごとの `role` (`checkpoint` / `session-token` / `exam-authority` / `seb-attestation`。最後は typing-proof@2 だけ)・`keyId`・`status`・`anchor` (ISO 8601 に正規化した証拠側の時刻)。鍵の環境が信頼の範囲の外なら `untrustedEnvironment` (その環境。エントリに環境が無ければ `unlabeled`) が付く (#987) |
| `acceptance` | 受理ポリシー (§6.3.1) の評価結果。`applied` に受理する仕様 `acceptedSpecs` (省略なら登録済みのすべて) が加わり、含まれない仕様の proof には違反 `spec-not-accepted` を先頭に足す (整合性は変えない。#914 / ADR-0053 §3) |
| `evaluation` | 評価時刻とモード (入力の写し) |
| `detail` | 仕様ごとの内訳。legacy は元の結果 (`FullVerificationResult` と `ExamBindingVerificationResult`)、typing-proof@2 は言語の履歴・署名 cp の被覆と密度・問題束縛の内訳 (`verifiedIds`・`starter`・`timeBox`・`seb`) と、`replacements`・`checkpointReceipts`・`sebAttestations` (下の「typing-proof@2 の `detail`」)。どの形かは `support.spec` で決まる。**共通契約ではない** |

写像の規則:

- **走っていない検査は `pass` にも `fail` にもしない**。前段で止まった検査は `not-checked`: `verifyChain` が PoSW の不一致で止まれば `chain` は `not-checked`、連結の検査で止まれば `posw` は `not-checked`、どちらかで止まれば `finalHash` は `not-checked`、root が合わなければ `sessionAnchor` は `not-checked`。どこで止まったかは `FullVerificationResult.chainFailure` (`verifyChain` の `failure`) から取り、`errorMessage` の文字列は読まない
- PoSW を持つ仕様 (legacy 1.2.0) の fast は `posw: not-checked` と limitation `posw-not-recomputed` (`integrity: partial`)。typing-proof@2 はモードによらず `posw: not-applicable` で、この limitation も付かない (走らせなかった検査ではなく、仕様に無い検査)
- `checkpoints` は cp が無ければ `not-applicable`。`signedCheckpoints` は署名 cp が無ければ `not-applicable`。`sessionAnchor` は token が無ければ `not-applicable`、token の検証失敗は `rootAnchorFailure.code`、token と署名 cp の sessionId の不一致は `token-session-mismatch` で `fail`。exam の proof に token が同梱されていても root には使われないので `not-applicable` だが、`verifyProofFile` が sessionId を突き合わせて食い違えば `token-session-mismatch` で `fail`
- `problemBinding` は `exam` が無ければ `not-applicable`。exam なのに `examPackage` が渡されなければ `not-checked` と limitation `problem-package-not-provided`。渡されたら**入口が自分で** `parseExamPackageManifest` と `verifyExamBinding` を呼び、その合否を `verifyProofFile` の `examBindingVerified` に渡す (呼び出し側が「検証済み」と申告する口は無い)
- **信頼しない環境の鍵 (#987)**: `signedCheckpoints` と `sessionAnchor` は、検査をすべて通った後で鍵の環境を見る (§6.2 Layer 1 / Layer 6 と同じ順序)。`trust.checkpointKeyEnvironments` の外の環境の鍵なら、証拠が無いのと同じ `not-applicable` にする (署名 cp は 1 つでも範囲の外なら全部を数えない)。被覆・密度・post-hoc の照合・受理ポリシーも証拠が無いものとして評価する。legacy 1.2.0・typing-proof@2 で同じ。未登録の鍵・壊れた署名・連鎖の切れ・期限切れは、環境に依らず `fail`
- `integrity` は `checks` **だけから**導く: どれかが `fail` なら `failed`、`fail` が無くどれかが `not-checked` なら `partial` (fast の PoSW、問題パッケージの無い exam の問題束縛など)、すべて `pass` か `not-applicable` なら `proven`。鍵を信頼できない失敗 (署名 cp・token・出題者鍵)、token の検証失敗、token と署名 cp の sessionId の不一致もすべて `failed` で、原因は各検査の `code` (`signed-checkpoint-key-untrusted`・`token-unknown-key`・`token-invalid`・`exam-authority-key-untrusted` など) と `trust.keys[].status` で分かる。`verifyProofFile` が `integrityValid: false` にする proof は必ずどれかの検査が `fail` になるので、この入口は legacy より甘くならない (`integrity !== 'failed'` ⇔ legacy の `integrityValid` が true かつ問題束縛が `fail` でない。`specIntegrity.test.ts` が固定する)
- 似た名前の別の値: ADR-0020 の `assurance.integrity` (`deriveAssurance`) は、署名 cp・token の失敗と sessionId の不一致を時刻アンカー層に数えて integrity に流さず、スクリーンショットの改ざんを含む。`FullVerificationResult.integrityValid` (§6.3.1) は問題束縛を含まない。`verifyProofBySpec` の `integrity` はどちらとも別の値で、互いに置き換えない
- 鍵の `status` は `trusted` / `trusted-revoked-after-anchor` / `unknown` / `revoked` / `expired` / `not-yet-valid` / `malformed-entry`。`checkRegistryKeyValidityAt` の verdict を `registryKeyTrustStatus` で写したもの (未登録は `unknown`) で、署名 cp・token・出題者鍵の検証結果に `keyStatus` として載る (自由文の `reason` は読まない)。署名が合わなかった署名 cp の鍵は判定に進んでいないので載せない。未登録の鍵の `keyId` は `^[A-Za-z0-9._-]{1,128}$` に合うときだけ載せる
- `acceptance` は `integrity` が `failed` か `not-evaluated` なら `evaluated: false` (`spec-not-accepted` も足さない)。それ以外は、legacy は `verifyProofFile` の `policy` をそのまま使い (こちらは token・署名 cp の失敗でも評価しない)、typing-proof@2 は上の材料で `evaluateAcceptancePolicy` を評価する。`policy.acceptedSpecs` は登録済みの仕様の id だけを受ける (それ以外は呼び出し側の誤りとして throw)
- 結果の形の版 `SPEC_RESULT_SCHEMA` は 5 (2 は #914 で `declarations`・`acceptedSpecs`・`spec-not-accepted`・`detail` の union を足した。3 は #987 で `trust.keys` に `untrustedEnvironment` を足し、`trust.snapshot.digest` の入力に信頼する環境の範囲を含めた。4 は #1060 で `notEvaluated` を足し、`supported` でも `not-evaluated` になりうるようにした。5 は #1141 で `detail` の union に typing-proof@2 を、鍵の役割に `seb-attestation` を足した)
- typing-proof@2 の check code: `fingerprint-mismatch` (`root` 軸)・`mode-mismatch`・`language-mismatch`・`language-history-invalid`・`exam-language-not-allowed` を足し、ほかは legacy と同じ語彙 (`root-mismatch`・`ChainFailureCode`・`final-hash-mismatch`・`typing-proof-hash-mismatch`・`event-metadata-mismatch`・`content-mismatch`・`checkpoint-mismatch`・`signed-checkpoint-invalid` / `-key-untrusted`・`token-*`・`exam-package-malformed`・`exam-authority-key-untrusted`・`exam-binding-invalid`) を使う
- typing-proof@2 が外の証拠と突き合わせる check code: 上の語彙に、`chain` 軸の `checkpoint-receipt-order`・`checkpoint-receipt-mismatch`・`seb-attestation-key-untrusted`・`seb-attestation-invalid`・`seb-attestation-environment-mismatch`・`seb-attestation-chain-mismatch` (意味は §4.12) を足す。検査の軸 (`checks` のキー) は増やさない。食い違っているのはチェーンに入った記録の中身で、軸を増やすと legacy の結果の形まで変わるため
- **typing-proof@2 の `detail`** (`TypingProofV2Detail`)。記録の件数と、証拠の足りないイベントの番号で、判定には使わない。チェーンの連結が落ちた結果では 3 つとも null

| 項目 | 中身 |
|---|---|
| `replacements` | `editCount` (置換の編集の数)・`recordCount` (`replacePerformed` の数)・`unrecorded` (記録の無い置換。`{group, eventIndexes}` の一覧) |
| `checkpointReceipts` | `count` (受領の記録の数)・`lowerBounds` (数えた受領。`{eventIndex, checkpointIndex, serverTimestamp}`)・`missingCheckpointEventIndexes` (指す署名 cp が無いもの)・`untrustedEnvironmentEventIndexes`。食い違いが見つかったときと、署名 cp の検査が落ちたときは null |
| `sebAttestations` | `count`・`verifiedEventIndexes` (検証を通って数えたもの)・`untrustedEnvironmentEventIndexes`。検証に落ちたものがあれば null |
| `examBinding.seb` | 束縛した問題パッケージの SEB の指定 (`null` か `{configKeys}`。#1053)。**束縛の検査をすべて通ったときだけ付く** (落ちたパッケージの値を使わせないため)。照合は §6.4 |
| `examBinding.input` | 束縛した問題パッケージの入力条件 (`null` か `{externalText, assist}`。#1324)。付く条件は `examBinding.seb` と同じ。照合は §6.4 |

隠れた入力を持たない: 入口は時計 (`Date.now()`・`performance.now()`) もネットワーク (`fetch`) も使わず、`trust` (鍵の一覧と、信頼する環境の範囲 `checkpointKeyEnvironments`) と `evaluationTime` は必須 (欠ければ既定の registry や既定の範囲に落とさず throw)。同じ入力・信頼・方針・評価時刻なら同じ結果を返す。

#### 6.5.4. 検証器の不具合を直したとき

維持するのは仕様の意味で、過去の誤判定ではない (ADR-0053 §4)。legacy の検証器に不具合や脆弱性が見つかれば直す。直した結果として凍結 proof などの判定が変わるときは、変わる理由と、どの結果が変わるかを PR と本書の変更履歴に残す。凍結 fixture を作り直して判定を合わせることはしない (fixtures/frozen-proofs/README.md)。

#### 6.5.5. 公式の検証器での扱い (#933、#916 D1、#995)

verify-cli と verify (Web) は、proof の仕様を自分で見分けずに `verifyProofBySpec` に渡す (`@typedcode/verifier` 経由。#1123)。`unsupported` / `malformed` は検査を実施していない結果として拒否する (CLI は exit 1。§6.3 の「版の扱い」)。

- **信頼**: 鍵は registry (`CHECKPOINT_PUBLIC_KEYS`) を絞らずに渡し、時刻証拠に数える環境の範囲を `trustedCheckpointKeyEnvironments` で渡す (staging は `--allow-staging-keys`、beta は `--allow-beta-keys` のときだけ入る。範囲の外の鍵の証拠は legacy と同じく「無い」扱いで、合否を落とさない。#987)。出題者鍵は `EXAM_AUTHORITY_KEYS`。評価時刻は実行時の時刻 (結果に写すだけ)。任意の鍵を信頼させるフラグ・環境変数は無い
- **結果の写し方**: legacy 1.2.0 の結果は `detail.legacyProof` (`verifyProofFile` の結果そのもの) を使う。新仕様は共通の結果を、既存の出力 (三層保証・`--result-json`・exit code) が読む `FullVerificationResult` と同じ形に写して、後半は legacy と同じコードを通す。**legacy より甘くしない**: 自由文を読まず `checks` の `status` / `code` だけから写し、問題束縛を除く `fail` が 1 つでもあれば整合性は落ち (`申告の language` の書き換えは `metadata`、`posw.iterations` の書き換えは `chain` に出る)、`valid` は整合性・問題束縛・受理ポリシーのすべてが通ったときだけ true。共通の結果に無い値 (`errorAt`・署名 cp の個別の結果) は作らない。post-hoc の照合 (`detail.signedCheckpoints.temporal`、§4.11) はそのまま写し、三層保証の Timeline は legacy と同じく `postHocSuspected` で決まる (#939)。署名 cp が検査を通ったのに `temporal` が無い結果だけは、照合していないものを「事後の一括署名ではない」と読ませないよう `anchored` に上げず `partial` で止める (安全網。試験の `exam-t0` は束縛の検証済みが条件なので影響しない)。verify (Web) も同じ規則で写す (#934)
- **問題パッケージ**: `--exam-package` は中身で形式を分ける (`kind` / `specVersion` を持てば新仕様のパッケージで、`exam-package@2` として読む。無ければ legacy の `.tcexam`。読めなくても別の版で読み直さない)。`exam-package@1` は「対応していない版」と断る (#1403)。新仕様の proof の束縛は `problemBinding` の 1 つの検査で、段ごとの合否は出さない。パッケージを渡したのに束縛しない組み合わせ (exam ブロックの無い proof・legacy の proof に新仕様のパッケージ・新仕様の proof に `.tcexam` か別の版のパッケージ) は失敗にする
- **出力**: `--- Details ---` に仕様と言語の切り替えの履歴 (チェーンの `languageSet` から導いた `[{sequence, language}]`)。`--result-json` の各要素に `spec` と `languageHistory` を足す (既存の項目は変えない。legacy の履歴は null)
- **typing-proof@2 (#1141)**: 仕様の識別子・言語の履歴・三層保証・exit code は legacy と同じ経路で出る。PoSW の検査が `not-applicable` なので、`fast` でも「PoSW を再計算していない」とは出さない。`detail` に足した 3 項目のうち、表示するのは `replacements.unrecorded` と `checkpointReceipts` (次の 2 項目)
- **操作の記録 (#1145)**: `typing-proof@2` で増えた記録 (編集の原因・検索と置換・撮影の失敗・実行環境の確認・入力の補助の状態) を、shared の純関数 `summarizeRecordedOperations` が要約し、Web はカード、CLI は `--- Recorded operations ---` と `--result-json` の `recordedOperations` に同じ値を出す。数えるのはこの関数だけで、判定には効かない。編集の件数と挿入した文字数は、原因ごとの値の合計がプロセス要約の値と一致する (内部コピーの監査イベントを数えない)。記録の有無は 4 つに分ける (ADR-0068 の決定 3)
  - この版では記録しない (`not-recorded-by-spec`): legacy 1.2.0。0 件と出さない
  - 検査を通らなかった (`chain-check-failed`): ハッシュチェーンの結果 (`chainValid`) が不合格。記録の中身を信用できないので、通らなかったことだけを出す
  - 記録が無い: 空の一覧・null。何を何に置き換えたかの記録が無い置換 (`detail.replacements.unrecorded`) は、記録の欠けとして編集の位置と一緒に出す (不正の証拠として扱わない。ADR-0069 の決定 3)
  - 不明: 記録した値が `unknown` (一致の数は null)
  - 検査を実施していない proof (対応していない版・構造の不正・上限で始めなかった検証) には要約を付けない
  - 入力の補助 (#1315): 記録中のすべての宣言をまとめて、補完・括弧の自動閉じ・自動インデントごとに `on` / `off` / `mixed` (途中で変わった) / `unknown` (値を読めない宣言がある) のどれかにする (`summarizeTypingAssist`)。宣言が無ければ null
- **答案の文字の由来 (#1146、ADR-0069 の決定 4)**: 操作の記録の要約の 1 項目 (`characterOrigins`) として、答案に入れた文字の**累計**と、最後に**残った**文字を、由来ごとに数える (shared の `countCharacterOrigins`)。`edit` と内容の再生だけで決め、文字列の形からは推定しない。文字数は UTF-16 のコード単位で、累計には IME の変換の途中で入れ替わった文字も入る

  | 区分 | 入れる編集 |
  |---|---|
  | 打鍵 | `type`・置換の文字列が `typed` |
  | IME | `composition` |
  | 補完 | `suggest`・`snippet`・`inlineCompletion` |
  | 内部コピー | `paste` のうち、その時点の本文かコピーの記録にあると確かめられた文字列 (`SessionProvenanceLedger.isSessionDerived`。`isPureTyping` が認める範囲のうち、行の移動 (#1310) を除いたもの)・置換の文字列が `internal` |
  | 外部 | ほかの `paste`・`drop`・置換の文字列が `pasted` か `mixed` (どの文字が外部かは分からないので、すべてを数えた上限) |
  | 雛形 | `templateInjection` |
  | 不明 | `command`・`codeAction`・`program`・`unknown`・置換の文字列が `unknown`・再生と食い違う `contentSnapshot`・下の規則でたどれなかったもの |

  - **移動**: 1 回の操作 (同じ `edit.group`) の中で消えた文字列がそのまま入り直した `drag`・`command` は、由来を引き継ぎ、累計を増やさない。行の移動は、Monaco が行と改行の順を入れ替えて書くので、改行の位置だけが違う同じ行も含める
  - **undo / redo**: 操作の編集をすべて当てた後の内容と同じ内容の、過去の状態を探し、その状態の由来を丸ごと戻す (undo は今の位置から前へ、redo は後ろへ。ほかの編集をしたら、位置より後ろを捨てる)。見つかれば累計を増やさない。見つからなければ不明として、累計にも残りにも数える
  - **内部コピーの元**: 写した元の文字が外部だった数 (`internalCopySources.external`) を、累計と残りの両方で添える。写しの写しは最初の由来を指す。元の候補どうしで由来が違う文字は、元を不明にする (`internalCopySources.unknown`)
  - **切り取って貼り戻した文字は内部コピーに入る (#1210)**: 切り取った文字列は、本文から消える前に `copyOperation` に残るので、コピーと同じに内部と確かめられる (`isPureTyping` も同じ)。#1210 より前の editor が書いた proof には切り取りの記録が無く、外部に入る
  - **内部と確かめられないコピー**: 検証側が認めるのは、貼って入った文字列が、その時点の本文か、写した時点の本文にひと続きであるときだけ。離れた複数カーソルから写した文字列 (改行でつないだもの) と、改行で終わらない最後の行を選択なしで写した文字列 (末尾に改行が付く) は、本文のどこにもひと続きで無いので、そのまま貼ると外部に入る (改行を含むので `isPureTyping` も崩れる)
  - 残った文字の合計は、答案の長さと一致する。一致しなければ値を出さず (`characterOrigins: null`)、「数えられなかった」と表示する (0 文字と出さない)
  - 過去の状態と写した元を探す量には上限がある (`characterOrigins.ts` の `LIMITS`)。超えた分は不明になる。大きな証明や手製の証明で検証を止めないため
- **検索語と置換の文字列は利用者が入れた値**: Web は HTML として解釈させず、CLI は制御文字を書き表して 1 行に収める。`--result-json` には入るが、Tier A・S のバンドル (ADR-0024) と `--analysis-json` には入れない (`ProcessSummary` に足さない。Tier A が丸ごと束ねるため)

- **署名 cp の受領 (#1147)**: 受領から読める時刻の範囲 (§4.12 の区間) を、shared の純関数 `summarizeCheckpointReceipts` が要約し、Web は「時刻アンカー」カードの中、CLI は `Anchoring` の続きの `Checkpoint receipts` と `--result-json` の `checkpointReceipts` に同じ値を出す。数えるのも、並べる区間を選ぶのも shared だけで、判定・三層保証・exit code・`ProcessSummary`・Tier A・S (ADR-0024) には入れない
  - 書くのは「A の発行より後、B の発行より前」だけ。その間に何をしていたか・なぜ空いたかは書かない (記録からは分からない)
  - 画面とテキスト出力に並べるのは、2 つの発行の間が長い 5 件まで (`displayedIssueIntervals`)。絞ったときは全件数を添える。`--result-json` には全件を入れる
  - 下界に数えない受領は、件数と理由を出す: 対応する署名 cp が proof に無い (`missingCheckpointEventIndexes`)・署名 cp の鍵の環境を信頼しない (`untrustedEnvironmentEventIndexes`)。どちらも不正の証拠として扱わない
  - 記録の有無を分ける: この版では記録しない (`not-recorded-by-spec`。legacy 1.2.0。0 件と出さない)・記録が無い (`no-record`)・検査を通らなかった (`check-failed`。ハッシュチェーンか署名 cp の検査が不合格で、中身を出さない)。検査を実施していない proof には要約を付けない

#### 6.5.6. 中断とイベント数の上限 (#1060)

`verifyProofBySpec` の `context` は、中断の `signal` (`AbortSignal`) と作業量の上限 `limits` を任意で受ける。どの仕様でも、full でも fast でも同じに働く。**どちらにも既定は無く**、渡さなければ結果も結果のキーも変わらない。公式の verify-cli と verify (Web) はまだ渡さない (#811)。

- **中断は検証の結果ではない**: 中断されたら `signal.reason` で reject し、結果 (`failed`・`unsupported` など) を返さない。その後は `onProgress` を呼ばない。始める前に中断済みなら、入力を読まずに reject する。最後の検査の途中で中断された場合も結果は返さない
- **効くまでの間隔**: イベント数か cp の数に比例する検査 (メタデータの再カウント・チェーンと PoSW・内容の再生・未署名 cp・署名 cp・typing-proof@2 の記録の突き合わせ) は 1 件ごとに中断を見て、一定の仕事量ごとにイベントループの次の task へ譲る。そのため、Web Worker に届いた message やタイマーから呼んだ `abort()` も、PoSW の再計算の途中で効く。識別と構造の検査、問題パッケージの復号 (Argon2id) のように 1 件ずつ区切れない処理の間は、それが終わってから効く。譲るのは `signal` を渡されたときだけで、譲り方は結果に影響しない
- **`limits.maxEvents`**: `proof.events` の件数の上限 (0 以上の整数。負・NaN・非整数・数でない値は呼び出し側の誤りとして TypeError)。ちょうど上限なら検証する。1 件でも超えたら検証器を呼ばず、`integrity: 'not-evaluated'`・`notEvaluated: { code: 'max-events-exceeded' }`・全検査 `not-checked`・`acceptance.evaluated: false` を返す (`detail` は付かない)。`support` は識別の結果のまま `supported` で、失敗 (改ざん) とも未対応とも言わない。`unsupported` / `malformed` の入力は上限に関わらずそのまま返す
- 上限は識別と構造の検査の後で見る。入力の大きさ (ZIP・JSON のバイト数) の上限の代わりにはならない

### 6.6. 記録の再生 (#812, ADR-0054 §3)

`@typedcode/verifier/replay` (`packages/verifier/src/replay.ts`) は、proof のイベント列から途中の文書を組み立てる。検証とは独立で、再生できることは `valid` も `integrity` も意味しない。使い方と状態の一覧は [packages/verifier/README.md](../packages/verifier/README.md) の「記録を再生する」。

- **規則**: 1 イベントの適用は、内容再生 (§6.2 Layer 4) と同じ関数 (shared の `replayStepOf`) で行う。登録済みの仕様 (§6.5.1) のどれでも同じ規則で、`languageSet` と typing-proof@2 で増えたイベントは文書を変えない。結論が `complete` になるのは、Layer 4 が通る proof と一致する
- **位置**: 位置 N は、`proof.events` の先頭から N 件を適用した状態 (0 は空の文書)。順序は配列の index だけで決め、`timestamp` では並べ替えない。複数の proof は独立した列で、横断の順序を決めない
- **適用できないイベント**: 既定ではその index と理由を返して止まり、そこから先の文書を返さない。登録に無い版と構造不正 (その仕様に無いイベント型を含む) は開かない。飛ばして続ける部分再生は呼び出し側が明示したときだけで、結論は `partial` になり、`complete` にはならない
- **snapshot**: 直前までの再生と違う `contentSnapshot` は文書を置き換えるが、記録に無い変更として印を付ける (§7.1 の #175 と同じ判定)。その前の編集は推測しない
- **イベントビュー**: 元の index と文書の識別子を持つ共通の形で、版は `REPLAY_VIEW_SCHEMA`。その仕様が記録しない値は、無い理由と一緒に `unavailable` とする
- **検証 Web の再生**: シークバーの途中の本文は `replay.at()` の値で、別の規則を持たない。部分再生で開き、再現できていない位置では、その旨と最初のイベントの番号を画面に出す。最後の位置には提出された本文を出し、再生の結果と違えばそのことを示す
- **再現しないもの**: 標準出力とターミナルの表示 (どの仕様も記録しない。ADR-0021)、実行環境・乱数・現在時刻に依存する実行の結果、記録に無い操作、OS やブラウザの画面。実行の開始と結果は記録を見せるだけで、再実行しない

---

## 7. 耐改ざん性 (Defense in Depth)

各レイヤがどんな攻撃を検出するかをマトリクスで整理する。

| 攻撃シナリオ | 検出するレイヤ |
|-----------|--------------|
| 任意 event の data を書き換え | Layer 2 (hash 再計算で不一致) |
| event の sequence を入れ替え | Layer 2 (sequence チェック) |
| event の timestamp を逆行 | Layer 2 (timestamp 単調性) |
| event を 1 つ削除 (チェーン全体を再構築できれば原理上通る) | Layer 1 (metadata カウント不一致)、Layer 4 (content 再生不一致)、Layer 6 (signed checkpoint の chainHash 不一致) |
| 全 event を別 proof から流用 | Layer 1 (fingerprint hash 不一致 or initialEventChainHash 不一致) |
| 最終 content だけを書き換え | Layer 4 (replay 結果と一致しない) |
| metadata の pasteEvents を 0 に偽装 | Layer 1 (再カウントで矛盾) |
| 偽の posw.intermediateHash を入れる | Layer 2 full mode (PoSW 再計算で不一致) |
| 偽の posw.iterations 数を申告 | Layer 2 fast/full 共通 (legacy 1.2.0 は 10000 が必須で、食い違いは拒否。typing-proof@2 は PoSW を持たず、`posw` の欄があるイベントを拒否する) |
| signature を別 proof から流用 | Layer 6 (initialEventChainHash 不一致, chainHash 不一致) |
| envelope を並び替え/削除 | Layer 6 (`previousSignedCheckpointHash` 連鎖違反) |
| **sessionId 流用** で別人の checkpoint chain 末尾に自分の envelope を append | Layer 6 (`firstSeenAt` 不一致 → KV 由来の (sessionId, tabId) 単位の不変値で防御) |
| 全 envelope を proof 完成後にバッチで署名取得 (post-hoc) | Layer 6 (イベント時刻の進みがサーバ時刻の進みを max(60s, 1%) より超える → warning フラグ。#320) |
| Workers サーバを将来停止させた後に proof 改ざん | Layer 6 (公開鍵 registry が git 永続管理、envelope 同梱で完全オフライン検証可能) |
| **(試験)** T0 前に問題を読んで事前 solve | 封印 (Argon2id + 監督コード)。T0 まで復号不可 (消費期限つき; 配布窓は数分)。監督コードなしの試験 (§4.7) では封印は守りにならず、試験が始まるまで見えない場所に置くことで防ぐ |
| **(試験)** 配布と異なる別問題の解答にすり替え | §6.4 (packageHash 不一致 / 復号後 problemContentHash 不一致) |
| **(試験)** 改造クライアントで封印 starter と別の完成コードを `templateInjection` に入れる | §6.4 手順 5b (注入内容 ≠ 封印 starter → `starter.status='mismatch'`。#718) |
| **(試験)** 許可されない言語 (例: Python) に切り替えて解答・提出する | editor は言語の選択・変更・復元後の実行開始で止める。提出物は §6.4 手順 5c (`proof.language` ∉ 許可集合 → `language.status='not-allowed'`。#727)。`proof.language` は提出時の申告なので、途中で別言語を実行した履歴までは言えない。legacy 1.2.0 では `language` はハッシュにも署名にも入らないので、export 後に許可された値へ書き換えた proof もこの照合は通す。**typing-proof@2** では言語の決定と変更が `languageSet` でチェーンに入り、言語の履歴の全体を許可集合と照合する。申告の `language` の書き換えは `language-mismatch` で、途中で許可外の言語に切り替えて戻した履歴は `exam-language-not-allowed` で落ちる (#731) |
| **(試験)** T0 より前に開始したのに後に見せかける | §6.4 (root に `startToken` が焼かれる。T0 前は監督コードを知り得ないため root を作れない)。監督コードなしの試験では検出できない。`exam-t0` を出さず、配った側の記録で確かめるように案内する |
| **(試験)** 過去回 / 他人の試験 proof を流用 | Layer 1 (fingerprint/nonce 不一致) + §6.4 (packageHash 不一致) |
| **(試験)** 出題者を詐称した偽問題パッケージ | §6.4 (`examAuthorityKeys` での署名検証に失敗) |

**多層性 (defense in depth)**: 一つのレイヤを攻撃者が突破しても、他レイヤが直交的に検出する。たとえば event の data 改ざんは Layer 2 の hash 不一致と Layer 4 の content 不一致と Layer 6 の chainHash 不一致の **3 経路で検出される**。

### 7.1. laundering 系 (advisory)

「外部で作ったコードを、打鍵だけで書いたように見せる」手製 proof への対策。ここでの検出は `isPureTyping=false` (advisory) にしかならず、`valid` は変えない。判定は `evaluatePureTyping` (`typingProof/structuralEdit.ts`) の 1 箇所が持つ。

| 攻撃シナリオ | 検出 |
|-----------|------|
| (#138) 手製 proof で内部ペーストの監査マーカー (data=AI コード) と同一 data の `insertParagraph` を並べ、自分のコードのコピペに偽装する | `SessionProvenanceLedger` が replay で再現した**セッション内在性**を要求する: (a) それ以前の `copyOperation` に完全一致し、かつその data がコピー時点の replay 文書の部分文字列、(b) 適用前の replay 文書の部分文字列、または (c) 直前の編集で文書から消えた文字列との完全一致 (行の移動。#1310)。改行 1 つと 1 行だけの挿入は、改行を反対の端へ移した形でも (b) と (c) を見る (Monaco は行の移動で改行の付く端を変える)。行の中身が 1 文字でも違えば認めない。マーカー自体は判定入力にしない (ADR-0020)。不成立なら複数行 bulk 挿入として `isPureTyping=false` |
| (#175) 挿入イベント無しで `contentSnapshot` により文書を丸ごと差し替える | replay 文書と乖離した snapshot を `divergentContentSnapshotEventIndexes` に記録し、台帳には取り込まない。1 件でもあれば `isPureTyping=false`。editor の正規 snapshot は常に replay と一致する no-op |
| (#139) minify した 1 行プログラムを `insertText` 1 イベントで投入する | 構造文字のみでない単一行 insertText は `MAX_BENIGN_SINGLE_LINE_INSERT_CHARS` を超えると benign から外れ、bulk 扱い |
| (#720) composition を経ずに、CJK を含む長い 1 行を 1 編集で直接挿入する (拡張機能の executeEdits など) | editor が composition に対応付かない複数文字・単一行の挿入を `insertReplacementText` と記録し (§4.1)、`MAX_BENIGN_SINGLE_LINE_INSERT_CHARS` を超えれば bulk 扱い・外部入力に数える。長い 1 行の貼り付けも同じ種類で残るので、2 つの扱いから除く条件を分ける。bulk 扱い (`isPureTyping`) から除くのは、#138 のセッション内在性が成り立つ挿入。外部入力の件数 (`externalInputCount`) から除くのは、それに加えて、エディタ内のコピーを貼ったという記録の次の挿入として対応する貼り付けだけ (外部からの貼り付けと記録された挿入は、同じ文字列が証明の中にあっても数える) |
| (限界・誤検知方向) 別タブでコピーした内容を貼る正規操作 | 1 proof = 1 タブなので内部ペースト検証が成立せず bulk 扱い。`valid` は不変。監査マーカーの次の挿入が同じ文字列なら、`ProcessSummary` が「内部ペーストの記録はあるが、この proof だけでは出所を確認できない」挿入として分け (`unverifiedInternalPasteCount`。`externalInputCount` の内数)、Web と CLI は外部入力とも確認済みとも書かない。偽の申告も同じ表示になる (見分けられない) |

`metadata.bulkInsertEvents` の定義は変えない (申告値と再計算値の完全一致を `verifyProofMetadata` が要求するため。変えると既存 proof が invalid になる)。

---

## 8. 信頼保証と限界 (重要)

### 8.1. 強い保証 (Cryptographic Guarantees)

以下は SHA-256/ECDSA-P256 の安全性が破られない限り **数学的に保証**される。

- **改ざん検出**: 過去に発行された proof の**ハッシュ・署名の対象**の値を書き換える (直列化が変わる) と、検証は決定的に失敗する。fast でも full でも同じ (full は fast の検査をすべて行ったうえで PoSW の再計算を足すだけ。`verifyProofFile` の `skipPosw`)。どの Layer で落ちるかは書き換えた場所による。対象は次のとおり:
  - 各イベントのハッシュ対象 (`verification.ts` の `pickHashedEventFields` が返すフィールドと `posw`。§4.3) と、`event.hash` / `previousHash` の連鎖・最終ハッシュ (Layer 2/3)
  - `typingProofData` 全体 (`typingProofHash`) と、`finalContentHash` に照合する `content` (Layer 1/4)
  - root 式の入力 (fingerprint の `hash` と `components`、`initialHashNonce`、`exam` ブロックの root の入力、`sessionStartToken` の `serverNonce`。Layer 1)。token のそれ以外 (署名された `payload`・`signature`・`keyId`・`algorithm`) を書き換えると token を検証できず `valid` が落ちる (改ざんではなく時刻アンカーの失敗として `rootAnchorFailure` で返す。#329)
  - 未署名 cp の照合値 (Layer 5) と、署名 cp の `payload` (ECDSA。Layer 6)

  legacy の検証器 `verifyProofFile` は `proof.version` を見ない (版の識別は入口の registry が行い、1.2.0 と識別した proof だけが来る。#1034)。仕様別の入口 `verifyProofBySpec` (§6.5。公式 Web / CLI はこちらを使う) は版の完全一致で検証器を選び、legacy は `1.2.0` だけを legacy の検証器 (= `verifyProofFile`) で読み、新仕様は `typing-proof@2` をその検証器で読む。どちらの入口でも、1.2.0 の中の root の方式は版ではなくブロックの有無で分かれる: 1.1.0 で加わった `exam` と 1.2.0 で加わった `sessionStartToken` は、proof にあれば root の入力に加わる (`verifyInitialHashRoot`)。**上のどれにも入らないフィールドは、書き換えても `valid` が変わらない**: イベントの派生フィールド (`description` / `insertLength` / `selectedText` など。#328)、`version` (§6.5.1 の識別に使うだけ。対応していない版・不正形式にすれば拒否されるが、署名や hash には入らないので、名乗り替えを改ざんとしては検出しない)、`proof` ブロックの `totalEvents` / `startTime` / `endTime` / `signature`、トップレベルの `metadata` (`typingProofData.metadata` はハッシュ対象)、§5.3 で自己申告とした `rootAnchored` / `mode` / `filename` / `language`。このうち `language` は試験の許可言語の照合 (§6.4 手順 5c) が読むので、許可されない値にすれば束縛は落ちるが、許可された値への書き換えはこの照合では検出できない (照合は申告値を見るだけで、`language` はハッシュにも署名にも入らない。#731)。**typing-proof@2 の proof** (#914。仕様別の入口だけが読む) では、言語の決定・変更が `languageSet` としてチェーンに入り、検証器が申告の `language` を履歴の最後と照合する (書き換えると `declarations: language-mismatch` で落ちる)。`mode` は root の入力で、識別子 (`kind`・`specVersion`) はタグで root と最終 hash に束縛されるので、どれも書き換えれば落ちる。`fingerprint.components` は正準化 C の hash が root に入る `fingerprintHash` と照合されるので、1 項目の書き換えでも落ちる (`fingerprint-mismatch`。§4.11 / §6.5)。表示や判断にこれらを使うときは、検証済みの値から導き直す (分析器は `pickHashedEventFields` へ射影する。shared/AGENTS.md 不変条件 12)
  - テスト: fast で「どのイベントのどのハッシュ対象フィールドを 1 つ変えても拒否する」ことは `verification.property.test.ts` の `rejects a proof in which any one hashed field of any one event was changed` が生成した proof で固定する。正規の proof が full で通る正の対照は `frozenProofs.test.ts` (凍結 fixture)
- **流用検出**: 別の fingerprint / sessionId / initialEventChainHash 由来のデータ流用は決定的に検出される
- **時刻アンカリング (signed checkpoints 利用時)**: 各 envelope の `serverTimestamp` は「サーバが署名要求を受け取った時刻」を証明する → proof は最古の `serverTimestamp` 以降に存在していたことが証明される
- **長期検証可能性**: 公開鍵 registry が git で永続管理され verify-cli にバンドルされる → Cloudflare Workers が停止しても永続的に検証可能。**信頼アンカーは常に registry**。envelope 同梱の公開鍵は registry 一致の cross-check 用であって信頼の源ではない (未登録 keyId は埋め込み鍵があっても拒否)
- **(試験モード) 問題・T0 束縛**: `proof.exam` のある proof は、答案チェーンの root が「配布された問題 (`packageHash`) + 監督コード (`startToken`)」に焼かれている。出題者署名が破られない限り、別問題すり替え・T0 前開始・偽問題は §6.4 で決定的に検出される (root 束縛は package 無しでも検証可能)。監督コードなしの試験 (§4.7) では、T0 前開始だけは対象外 (limitation `exam-start-not-bound`)

### 8.2. 弱い保証 (Probabilistic / Heuristic)

- **`fast` モード** (この項は、イベントに PoSW を持つ仕様 = legacy 1.2.0 に限る。PoSW を持たない仕様には省くものが無く、`fast` と `full` は同じ検査になる。[ADR-0068](adr/0068-threat-model-and-drop-posw.md) の決定 4): PoSW の正しさは検証されない。fast が省くのは各イベントの `posw.intermediateHash` の再計算 (`verifyPoSW`) だけで、`posw.iterations` と仕様の反復数 (`POSW_ITERATIONS` = 10000) の照合とチェーン・最終ハッシュ・`typingProofHash`・内容再生・メタデータ・cp・署名 cp の検査は full と同じく行う (§6.1)。サンプリングや一部の区間だけを再計算する仕組みは無い (`audit` は未実装で full と同じ)。次の 2 つを区別する:
  - **既存の proof の PoSW の値だけを書き換える** (偽の `intermediateHash` に差し替える等): `posw` はイベントのハッシュ入力に入る (§4.3) ので、そのイベントの `event.hash` が合わなくなり、fast でも full でも拒否される (fast は `Hash mismatch`、full は先に PoSW の不一致で落ちる)。これは §8.1 の改ざん検出の一部
  - **PoSW を計算せずに、偽の値を含めて `event.hash` 以降・最終ハッシュ・`typingProofHash` を一貫させて作り直す**: fast は通す。fast が保証するのは「申告された PoSW の値が proof 全体と一貫している」ことまでで、**反復を実際に計算したかは確かめない**。full は PoSW を再計算するのでこの proof を拒否する (負の対照: `verificationRootAnchorAndPosw.test.ts` の `makes verifyProofFile fail in full mode on the same tampered chain, reporting the PoSW error and the event index`。同じ proof を fast が通すことも同じテストが確かめる)
  - この差は**表示にも現れなければならない** (#214)。fast で検証したとき、三層保証の整合性は `proven` ではなく `partial` (一部未検証) になり、verify は信頼バッジに note の issue (`posw`) を積んで、バッジもタブも緑にしない (灰色)、verify-cli は合否ヘッダ直下と `--- Assurance ---` に「PoSW を再計算していない」と明記する。**判定 (`verifyProofFile` の valid / exit code) は fast でも変えない** — fast は「速い改ざん検出」という正当な用途を持つ
- **`audit` モード** (未実装): 将来的に決定的サンプリング (verifier 提供 nonce で seed) で PoSW を一部検証する設計余地あり
- **post-hoc 検出** (#320): ハッシュ対象のイベント時刻とサーバ時刻を任意の 2 点で照合する (申告値の `clientTimestamp` は使わない)。
  回避するには、合成したイベント列のイベント時刻の幅に見合うだけのサーバ時間をかけて、イベント時刻の進みに遅れずに段階的に
  署名を取る必要がある (水増しできるのはセッション全体で `max(60s, スパンの 1%)` の 1 回分。root が検証済みなら token の
  `issuedAt` からの経過も照合するので、開始前に合成しておく分も効かない)。言い換えると、主張したイベント時刻と同じだけの実時間を
  サーバと通信しながら使う「ライブ台本セッション」(§2 の S1) は防げない (ADR-0016 の正直な天井)。正直な側の限界: 通信断の後に溜まった cp を
  60s を超えて遅れて署名したセッションは post-hoc 疑い (temporal `partial`) になり、スリープで `performance.now` が止まる環境では
  スリープを跨いだ区間で `sparse` が立ちうる (どちらも過小主張側)
- **タイピングパターン分析** (verify 側に別途実装): キーストロークの dwell/flight time から「人間っぽさ」を判定するが、これは UI 表示用の参考値で proof valid 判定には使われない
- **分析の材料の量** (`AnalysisReport.coverage`、#721): 分析シグナルが 0 件でも、「見て何も無かった」のか「見る材料が足りなかった」のかは分からない。`runAnalysis` は、ハッシュ対象だけに射影したイベント (§4.3) から材料の量を数えて `coverage` に載せる。**所見でも判定でもない中立の数値**で、signal・`analyzerStatus`・`reviewPriority`・`valid`・`isPureTyping` のどれも変えない。`coverage` の無いレポート (この項目より前の JSON) は「不明」と読み、「足りていた」と扱わない
  - **打鍵の試料** (`keystrokeSamples`): `keyUp` の有効な `dwellTime` の件数と、分析に要る `MIN_DWELL_SAMPLES` (30) 件。状態は `not-evaluated` (打鍵のイベントが無い、または試料はあるがイベントの総数が `minEventsRequired` (100) 未満で計算できない) / `insufficient` (30 件未満) / `sufficient`。「足りていて所見ゼロ」は、`sufficient` と、`typing-pattern` の `analyzerStatus` が `ok` で signal が無いことの組で分かる
  - **編集の根拠** (`editEvidence`): 挿入した文字数 (`insertedCharCount` の合計) を、記録の中で結び付けられた根拠ごとに分ける。`keystrokeChars` (直前の打鍵が出す文字・改行そのもの) / `editorAssistChars` (打鍵が起こした補完の確定・括弧の補助・字下げ) / `imeChars` (composition の inputType) / `recordedSeparatelyChars` (貼り付け・ドロップ・undo / redo・正規でない一括挿入など、別に記録や所見があるもの) / `unattributedChars` (どれにも対応が取れない。件数は `unattributedEdits`)。合計は `insertedChars` に一致する。打鍵は、keyDown から `KEYSTROKE_EDIT_WINDOW_MS` (1,000 ms) 以内の編集の根拠になり、1 回の打鍵が説明するのは、そのままの文字 1 回と、その前の補完・補助 1 回まで (押し続けたキーの繰り返しは認める)。合成打鍵 (`isTrusted === false`) は根拠にしない
  - **何が分かるか**: 120 文字以下の行と改行を別々の編集で流し込むと、1 件ずつは補完・Enter と同じ形なので `isPureTyping` は `true` のまま (`isBenignEditorInsert`)。打鍵の記録が無いので、流し込んだ量は `unattributedChars` に出る
  - **限界**: 打鍵と編集の対応は記録の順と時刻からの推定で、編集の出自の記録ではない。編集ごとに打鍵を挟む・遅延を入れて打鍵に合わせる投入や、OS が整合する打鍵を作る入力は、根拠がある側に入り、この数値では見分けられない。逆に、マウスでの補完の確定・検索置換のボタン・音声入力・支援技術は打鍵を伴わないので `unattributedChars` に入る (**不正を意味しない**)。補完・IME との正確な対応付けは次の版の記録 (#964) で扱う。値は実データで校正していない ([analysis-eval-protocol.md](analysis-eval-protocol.md))
- **区間ごとの材料と、再生して見る場所の候補** (`summarizeCoverageIntervals`、#1019): 総量だけでは長い記録のどこを見ればよいか分からないので、上の `coverage` と同じ数え方を、検証を通った署名 cp で区切った区間ごとに出す。`coverage` と同じく所見でも判定でもなく、`valid`・`policy`・三層保証・`reviewPriority`・exit code のどれにも効かない
  - **区切り**: 署名 cp が指すイベントまでを 1 区間とし、最後の署名 cp より後ろのイベントがあればそれも 1 区間にする。区切るのは、ハッシュチェーンと署名 cp の検査 (§6.2 / §6.5) がどちらも通った proof だけ。署名 cp が無い・通らなかった proof は、時刻の無い 1 区間にする。検査を実施していない proof には集計を付けない
  - **数え方**: 記録全体を 1 回だけ読んで各挿入を属する区間へ足すので、区間の合計は `coverage` に一致する。打鍵と編集の対応は区切りをまたいで引き継ぐ
  - **時刻**: `endCheckpoint.serverTimestamp` は、区間のイベントがそれより前に記録されたことを示す。`startCheckpoint.serverTimestamp` は**下界ではない** (署名は後から届くので、発行の前に記録されたイベントが次の区間に入りうる。下界を言えるのは受領の記録だけ)。`deviceDurationMs` は端末の時計での長さで、直前の休止を含む
  - **候補** (`replayCandidates`): `unattributedChars` が 1 以上の区間を、その文字数の多い順 (同じなら先に起きた順) に並べる。飛ぶ先は区間の中の対応が取れない最初の挿入 (`firstUnattributedEventIndex`)。校正した値が無いので下限の閾値を置かない。検証 Web は先頭の `DISPLAYED_REPLAY_CANDIDATES` (5) 件と残りの件数を、verify-cli は `--analysis-json` の `coverageIntervals` に全区間を出す。サーバの時刻を含むので、`AnalysisReport` と Tier A・S の出力 (ADR-0024) には入れない
  - **読み分け**: 候補が無い・入力が無い・打鍵の試料が足りない・集計に失敗した (`status: 'failed'`) を別の状態として出す。**候補が無いことは「問題が無い」を意味しない** (上の限界がそのまま当てはまる)

### 8.3. 守れない性質 (Out of Scope)

- **リアルタイム不正の防止** (§2 の表の 4〜8 行目): 攻撃者が録画中に自動入力スクリプトを走らせる、外部からテキストを inject する等は、正規システムを使う以上 proof は valid になる。これに対しては:
  - Turnstile 人間認証 (タブ作成時、エクスポート時)
  - 画面共有中のスクリーンショット (定期取得・離脱の直後と離脱中・編集画面に戻ったとき。間隔と上限は `ScreenCaptureService.ts` の `DEFAULT_OPTIONS` と `FocusCaptureLimiter.ts` の `DEFAULT_FOCUS_CAPTURE_LIMITS`)。写るのは共有した画面だけで、別の端末や共有の範囲の外は写らない。ブラウザが渡した最後のフレームを撮るので、離脱先の画面が写っているとは限らない
  - フォーカス変化 / ウィンドウサイズ変化の記録
  - タイピングパターン分析 (人間離れした規則性を warning 表示)
  - といった補助情報が proof に含まれるが、これらは proof valid 判定とは独立した「読み手の判断材料」である
- **個人同定**: fingerprint は環境同定であってユーザ個人を識別するものではない
- **履歴の選び直し**: 同じ人が何度か始めて、そのうちの 1 本を出しても、証明からは分からない。サーバも試行や分岐を数えない。中断・再開・分岐ごとに、記録・検証の結果・分からないことは [ADR-1151](adr/1151-receipt-transitions-without-server-state.md) の表にある
- **コード品質保証**: タイピングしたという事実のみを証明する。書かれたコードが正しい/良いという保証は一切しない
- **(試験モード) 窓内・同一マシンの忠実な転写**: T0 以降に正規エディタで AI 出力を手で書き写す等は proof として valid になる。封印は「T0 までの数分」を守るだけで永続金庫ではない (短コードゆえ「絶対割れない」とは喧伝しない)。本人性も TypedCode は担わない (Moodle)。これらの残差は **proctor (唯一の真の air gap) + 後段の挙動分析** (別 ADR、pluggable) が担う

### 8.4. 鍵管理の前提

- 本仕様の安全性は **署名秘密鍵が漏洩しないこと** に依存する
- 漏洩発覚時の対処: `revokedAt` を設定して registry に残す。`serverTimestamp < revokedAt` の envelope は warning 付きで trust、`>=` は fail。配布済みの verify / verify-cli は再リリースまで旧 registry のまま
- registry の日時は手書きなので **parse 不能な entry は信頼しない** (fail-closed)。typo は `__tests__/registryFormat.test.ts` が CI で止める (厳密 ISO-8601 UTC・実在する日時・`revoked` なら `revokedAt` 必須)
- 鍵ローテーション: 新旧並走運用 (新鍵 validFrom = 旧鍵 validUntil)
- **鍵の環境 (#321 / #845)**: registry (`checkpointKeys/registry.ts`) の各エントリは `environment: 'production' | 'staging' | 'beta'` を必ず持つ (`registryFormat.test.ts` が強制)。localKeys.ts (gitignore 済み) の鍵は `checkpointKeys/index.ts` が `development` にする。staging の Worker は main への push ごとに、beta の Worker は beta 版ごとに、承認なしで自動デプロイされ、鍵の管理水準も本番より低いので、検証器は既定で `production` と `development` の鍵だけを時刻証拠 (token による root のアンカー・署名 cp) に数える。staging の鍵を数えるのは verify-cli の `--allow-staging-keys` と、`TYPEDCODE_TRUST_STAGING_KEYS=true` でビルドした verify (staging と PR プレビューのビルド) だけ。beta の鍵を数えるのは verify-cli の `--allow-beta-keys` と、`TYPEDCODE_TRUST_BETA_KEYS=true` でビルドした verify (beta のビルド) だけ。2 つの許可は独立で、staging の許可は beta の鍵を、beta の許可は staging の鍵を数えない。範囲は shared の `trustedCheckpointKeyEnvironments` が決める。数えない証拠は「無い」扱いで、整合性・総合の `valid` は落とさない (§6.2 Layer 1 / Layer 6)。署名は全鍵で検証するので、署名の壊れた staging や beta の証拠は従来どおり失敗。仕様別の入口 (`verifyProofBySpec`) は範囲を `trust.checkpointKeyEnvironments` で必ず受け取り、どの仕様の proof でも同じ扱いにする (§6.5.3。#987)。Worker は自分の署名鍵と同じ環境の鍵の token だけを受け付ける (§4.6 手順 2a)。`/api/checkpoint/public-keys` は各鍵の `environment` も返す

---

## 9. 運用

### 9.1. Cloudflare Workers セットアップ

1. **KV namespace 作成**:
   ```bash
   wrangler kv namespace create CHECKPOINT_SESSIONS
   wrangler kv namespace create CHECKPOINT_SESSIONS --preview
   ```
   出力 ID を `packages/workers/wrangler.toml` の対応箇所に投入
2. **本番鍵生成**: `npm run gen-checkpoint-key -w @typedcode/workers`
   - 出力された公開鍵 entry を `packages/shared/src/checkpointKeys/registry.ts` に append し、`environment` (`production` か `staging` か `beta`) を書いて PR レビュー (§8.4)
   - 秘密鍵 JWK を `wrangler secret put CHECKPOINT_SIGNING_KEY_JWK`
   - keyId を `wrangler secret put CHECKPOINT_SIGNING_KEY_ID`
3. **デプロイ**: `npm run deploy:production -w @typedcode/workers` (staging は `deploy:staging`、beta は `deploy:beta`。通常は CI 経由。`deploy` 単体は誤実行防止でエラー終了する)

### 9.2. ローカル開発セットアップ (各開発者)

1. dev 鍵生成: `npm run gen-checkpoint-key -w @typedcode/workers`
2. 出力された公開鍵 entry を `packages/shared/src/checkpointKeys/localKeys.ts` に append
3. `localKeys.ts` は gitignore 済み (誤コミット防止。#338)。無ければ `npm install` (postinstall) / e2e の setup / `npm run doctor` が `localKeys.ts.example` から作る (既存は上書きしない)
4. 出力された秘密鍵 JWK / keyId を `packages/workers/.dev.vars` に貼る
5. dev KV namespace 作成 (上記 9.1 ステップ 1 と同じ)、`wrangler.toml` 編集
6. **skip-worktree**: `git update-index --skip-worktree packages/workers/wrangler.toml`
7. `npm run dev` で 4 サーバ起動 (editor:5173, verify:5174, author:5175, workers:8787)

### 9.3. proof の検証 (検証者側)

**Web 版**: `https://(verify-host)/` にアクセスして proof.zip を drag & drop。デフォルト `full` モード。設定メニューから `fast` / `audit` に切替可能。

**CLI 版**:
```bash
typedcode-verify my-code.zip                 # full モード (デフォルト)
typedcode-verify my-code.zip --mode fast     # PoSW 省略、高速
typedcode-verify my-code.zip --mode audit    # 将来用 (現状 full と同等)
typedcode-verify exam.zip --exam-package p1.tcexam   # 試験の束縛 (legacy の .tcexam)
typedcode-verify exam.zip --exam-package p1.exam.json # 試験の束縛 (新仕様 exam-package@2。新仕様の proof に渡す)
typedcode-verify my-code.zip --result-json out.json  # 仕様 (`spec`)・言語の切り替えの履歴 (`languageHistory`) を含む結論
```

proof ごとに仕様を見分けるので、legacy 1.2.0 の proof と新仕様 `typing-proof@2` の proof (§4.12。`kind` と `specVersion` を持つ) を同じ実行で検証できる。新仕様の proof は §6.5.5 のとおり `verifyProofBySpec` で検証し、結果に仕様と言語の切り替えの履歴を出す。

オフライン環境では verify-cli を historical commit でチェックアウトすれば、その時点の公開鍵 registry がバンドルされた状態で過去 proof を検証可能。

### 9.4. 鍵 revoke 運用

1. 漏洩発覚した keyId について `registry.ts` の該当 entry を更新:
   ```typescript
   {
     keyId: '...',
     status: 'revoked',
     revokedAt: '2026-XX-XXTHH:MM:SS.000Z',  // 漏洩判明時刻
     // 他は変更しない
   }
   ```
2. PR レビューしてマージ → registry はビルド時に shared へ同梱される定数であり、反映は verify (Web) / verify-cli の再ビルド・再デプロイ (再リリース) で行う。Workers の `/api/checkpoint/public-keys` は verify / verify-cli / editor のいずれも呼ばない参照用 endpoint で、その HTTP キャッシュは revoke の反映時間とは無関係
3. 既存 proof:
   - `serverTimestamp < revokedAt` → warning 付きで通る (漏洩前なので trust)
   - `serverTimestamp >= revokedAt` → fail
4. **日時は厳密な ISO-8601 (UTC, 例 `2026-05-28T14:43:43.346Z`) で書く**。parse 不能な日時を
   持つ entry は検証側が信頼しない (その鍵で署名された cp / token / 問題パッケージが fail する)
   ので、revoke したつもりの typo は「黙って有効」ではなく「その鍵が全部落ちる」形で現れる。
   `packages/shared/src/__tests__/registryFormat.test.ts` が PR の時点で typo を止める

---

## 10. 用語集 & 定数

| 用語 | 意味 |
|------|------|
| **proof** | ExportedProof。エクスポートされた検証可能な記録 (複数タブは `<name>_proof.json` を N 個 ZIP に同梱する。§5.2) |
| **event** | エディタ操作 1 つを表す最小単位。30 種類 (legacy 1.2.0 の proof に現れるのは `languageSet` を除く 29 種類。§4.1) |
| **chain hash** | event.hash。previousHash + eventData の SHA-256 |
| **PoSW** | Proof of Sequential Work。連続 SHA-256 反復で、legacy 1.2.0 だけが持ち、反復数は 10000 (§4.4)。typing-proof@2 は持たない |
| **legacy 1.2.0** | proof の従来の形式 (`version: "1.2.0"`)。切り替えより前の editor のタブと復元したその続きが書く。検証器は proof ごとに仕様を見分ける (§6.5) |
| **typing-proof@2** | いま editor が書く proof の仕様 (ADR-0053。§4.11・§4.12)。識別子 (`kind`・`specVersion`) をドメイン分離のタグで root と最終 hash に束縛し、言語の履歴 (`languageSet`)・編集の原因 `edit`・検索・置換・SEB・撮影の失敗・署名 cp の受領をチェーンに載せる。PoSW は持たない |
| **typing-proof@1** | beta 版にだけ載った、PoSW を持つ最初の新形式。書かず、読むと「対応していない版」になる (#1403。§4.11) |
| **exam-package@2 / legacy `.tcexam`** | 問題パッケージの仕様。exam-package@2 (§4.12) は作問画面の既定の出力 (#1402 から) で、typing-proof@2 の試験の proof と組む。legacy の `.tcexam` (`formatVersion: 1`) は既定の editor が開かず、「作問画面で書き出し直す」と表示する (#916 の決定 3)。#1402 より前の作問画面が書いた exam-package@1 は「対応していない版」になる (#1403) |
| **languageSet** | 新形式のイベント。言語の決定と変更を記録し、検証器が言語の履歴を導く (§4.11 の「言語の記録」。#731) |
| **checkpoint** | 直前 cp から 100 event か 10 秒のいずれかが先に到達した時点で作られる「中間スナップショット」 |
| **signed checkpoint** | サーバが ECDSA-P256 で署名した checkpoint。temporal anchoring の本体 |
| **envelope** | SignedCheckpointEnvelope。署名済み payload + 署名 + keyId |
| **firstSeenAt** | サーバが (sessionId, tabId) を最初に見た時刻。KV 由来で、そのキーに対して不変 |
| **anchored** | proof に signed checkpoint が 1 つ以上含まれている状態 |
| **post-hoc batch signing** | proof 完成後に複数 envelope を短時間で一括取得する攻撃。イベント時刻 (`event.timestamp`) の進みがサーバ時刻の進みを `max(60s, 1%)` より超える 2 点があれば疑う (累積照合・検証済み token の `issuedAt` を基点に含む。#320) |
| **anchor density / sparse (ADR-0016)** | 署名 cp が主張イベント数/時間に対し十分密かを見る指標。`maxGapEvents>500` / `maxUnexplainedGapServerMs>50s` / `maxUnanchoredEventSpanMs>50s` で `sparse` (#320 で生のサーバ時刻ギャップから置き換え)。末尾 1 点アンカー (coverageRatio=1.0 でも疎) を検出。既定 warning、`requireAnchorDensity` で受理ポリシーの違反 `anchor-density-sparse` (§6.3.1) |
| **受理ポリシー / acceptance policy (ADR-0043)** | 整合性とは別に採点者が opt-in で足す受理要件 (`requireRootAnchor` / `requireAnchorDensity` / `requireSignedCheckpoints` / `requireTerminalAnchor`)。違反は `policy.violations` に code つきで出て `valid` だけを落とし、`integrityValid` は落とさない。整合性が落ちた proof では評価しない (`evaluated: false`)。§6.3.1。監視証拠 (ADR-0061) と SEB (`requireSeb`。§6.4) の要件は、同じ `policy.violations` に verify-cli が足す |
| **session start token / serverNonce (ADR-0017)** | session/start が Turnstile 後に発行する ECDSA 署名トークン。`serverNonce` を root (`SHA256(fp ‖ localNonce ‖ serverNonce)`) に焼き、開始時刻をサーバアンカーする。完全オフライン捏造を封じる。Turnstile ゲート + root アンカー + 人間ゲートを兼ね、HMAC attestation の作成経路を置換 |
| **rootAnchored (ADR-0017)** | proof の root が serverNonce トークンでアンカーされているか。`sessionStartToken` 同梱で true。false (旧 proof / オフライン劣化) は warning、`requireRootAnchor` で受理ポリシーの違反 `root-anchor-missing`。exam の免除は束縛検証合格 (`examBindingVerified`) が条件 (#131) |
| **isTrusted / 合成打鍵 (ADR-0018)** | keyDown/keyUp の `data.isTrusted===false` = JS dispatch (拡張/ページスクリプト) の合成打鍵。keystroke data 経由で hash chain に焼かれ改ざん耐性あり。`automationAnalyzer` が数えて advisory signal。**限界**: CDP/ハード注入は isTrusted=true で捕捉不可 (部分的) |
| **(試験) 試験モード** | URL パス `/exam` で入る anti-AI-cheating モード (ADR-0011 でモードを path 分岐化、旧 `?exam=1` sticky を置換)。選んだ問題パッケージの作業スペース `/w/exam/…` で解錠して受ける (ADR-0063)。封印問題 + 監督コード + チェーン根束縛。ADR-0006〜0011 |
| **モード (casual/class/assignment/exam)** | URL パスで確定する動作モード (ADR-0011/0046)。`/` `/casual` `/class` `/assignment` `/exam` と、配布物の作業スペース `/w/class/…` (方針から class か assignment。§4.8)・`/w/exam/…` (exam。§4.7)。能力 (スクショ/封印/フルスクリーン等) はモード (と `.tcclass` の方針) が、storage 名前空間は入口または作業スペースが決める (§5.1)。proof に自己申告 `mode` を記録 |
| **入口 / `/`** | `/` と `/casual` は練習 (casual) のエディタを直接開く (ADR-0046。学生にモードを選ばせない)。`/class` `/assignment` `/exam` は教員が配る直リンクの入口。macOS の Safe Exam Browser で開くときは、どの URL も前に `/seb` を付けられる (`/seb/casual` など。文書の COEP だけが違い、モードと保存領域は同じ。#1049 / ADR-0064)。それ以外のパスは not-found 画面 (入口へのリンクだけ。エディタは初期化せず chunk も読まない) に落とし、タイポ (`/exsm` 等) を黙って練習にしない。ADR-0015 の 4 モード比較カードと「続きから」バッジは撤去した |
| **(練習) 練習モード / `/casual`** | 素のエディタ・お試し/個人・最低保証 (ADR-0015。表示名「練習/Demo」、内部 id/ルートは `casual`)。利用規約モーダルなし (同意は入口で一度)・画面共有は既定オフでバナーからオプトイン。Turnstile `#0` は維持。proof 整合は不変 |
| **モード表示** | エディタの下のバーの左端に、試験のときだけ「TypedCode 試験」と出す。ほかのモードでは「TypedCode」(ADR-0046・#1548・#1554。練習・授業・課題の名前は出さない)。別モードへ移るメニューは持たない (ADR-0015 のドロップダウンを撤去)。他モードのセッションへは配られたリンクで戻る |
| **(授業) 授業モード / `.tcclass`** | URL パス `/class` で入る封印なしモード (ADR-0014)。平文問題ファイル `.tcclass` (`{schema:'tcclass/1', classId, allowed, policy?, bundle}`、暗号・署名なし。`policy` は教員が決める方針 = #645。教材があれば `tcclass/2`、入力の補助を切る指定があれば `tcclass/3`、SEB の指定があれば `tcclass/4` = §4.8.1〜§4.8.3) を読み込み問題表示 + N タブ展開。tier ① 自己申告 (root 束縛なし)。fullscreen は受動記録 (要求バナーなし) |
| **(試験) 封印問題パッケージ / `.tcexam`** | 出題者が Argon2id + AES-256-GCM で封印し ECDSA-P256 署名した問題ファイル。Moodle で事前配布 |
| **(試験) 監督コード / `startToken`** | T0 に監督が解禁する 8 文字 Crockford Base32 (40bit)。封印を解錠しチェーン根に焼かれる |
| **(試験) 監督コードなしの試験** | 公開の固定値を監督コードにして封印した試験 (§4.7、ADR-1624)。受け取った人は誰でも開ける。答案は T0 以降に始めたことを示さない |
| **(試験) packageHash** | manifest の canonical core (− `{signature, publicKeyJwk}`) の SHA-256。root と `proof.exam` に束縛 |
| **(試験) 出題者鍵 / `examAuthorityKeys`** | 問題パッケージ署名鍵のレジストリ。cp 署名鍵 (`checkpointKeys`) と別系統・同型 |
| **(試験) genesis** | 試験モードでチェーン根を確定する瞬間 = 監督コード入力 = T0。監督コードなしの試験では「開始」を押した瞬間 |

### 定数一覧

| 定数 | 値 | 場所 |
|------|-----|------|
| `POSW_ITERATIONS` | 10000 | `version.ts` (legacy 1.2.0 の PoSW 反復数) |
| `DEFAULT_MAX_EVENTS_PER_CHECKPOINT` | 100 | `CheckpointManager.ts` (legacy) |
| `DEFAULT_MAX_CHECKPOINT_INTERVAL_MS` | 10_000 | `CheckpointManager.ts` (legacy) |
| `V2_CHECKPOINT_CADENCE` | 200 イベント・20_000 ms | `writerSpecs.ts` (`typing-proof@2`。ADR-1330) |
| `SIGNED_CHECKPOINT_FORMAT_VERSION` | 1 | `version.ts` |
| `SESSION_TTL_SECONDS` | 2_592_000 (30日) | `workers/src/signingSteps.ts` (`SESSION_TOKEN_MAX_AGE_MS` から決まる) |
| `RECORD_PROPAGATION_LIMIT_MS` | 3_600_000 (1時間) | `editor/src/services/SignedCheckpointService.ts` (`SESSION_RECORD_MISSING` を、伝播の遅れでなく記録の消失とみなす境目) |
| `SESSION_TOKEN_MAX_AGE_MS` | 2_592_000_000 (30日) | `shared/src/sessionStartToken.ts` (sessionStartToken の最大有効期間。sign 経路 = `workers/src/signingDecisions.ts` だけが検査し、超過は 401 `TOKEN_EXPIRED`。検証器は見ない。#227) |
| `SESSION_MAX_CHECKPOINTS` | 50000 / (sessionId, tabId) 単位。名前は `SESSION_` だが per-tab。error code `SESSION_LIMIT_EXCEEDED` と合わせて互換のため据え置き | `workers/src/signingDecisions.ts` |
| `MAX_TABS_PER_SESSION` | 64 | `workers/src/signingSteps.ts` (ADR-0027) |
| `WORKERS_FETCH_TIMEOUT_MS` | 10_000 | `editor/src/config/timeouts.ts` (Workers への 1 回の fetch の上限。verify-captcha / session/start / checkpoint/sign。超過は既存の失敗経路 = retry・degraded fallback・署名の backoff 再試行に合流。#324) |
| `PRE_EXPORT_VERIFICATION_BUDGET_MS` | 15_000 | `editor/src/config/timeouts.ts` (best-effort モード = exam / class (assignment は casual と同じくブロックし、`.tcclass` の方針が上書きする) の export 前認証全体の予算。超過は失敗 attestation を記録して ZIP を出す。casual には適用しない。#324) |
| `TAB_CREATE_VERIFICATION_BUDGET_MS` | 15_000 (`PRE_EXPORT_VERIFICATION_BUDGET_MS` と同じ値) | `editor/src/config/timeouts.ts` (casual/class/assignment のタブ作成時の認証全体 = Turnstile + session/start の予算。超過したら表示中のチャレンジも閉じ、失敗 attestation を #0 に記録して非アンカーで開始する。後から届いた token は root に使わず署名専用に回す。#375) |
| `STORAGE_PROBE_BYTES` | 209_715_200 (200MB) | `editor/src/services/StorageCapacityProbe.ts` (起動時の空き容量の試験で、セッション DB とは別の IndexedDB `typedcode-storage-probe` に書いて消す量。授業 3 時間の典型 約 90MB の約 2 倍。書けなければ警告し、続行は選べる。dev ビルドに限り `VITE_STORAGE_PROBE_BYTES` で上書きできる。#626) |
| `STORAGE_PROBE_TIMEOUT_MS` | 10_000 | `editor/src/services/StorageCapacityProbe.ts` (上の試験の上限時間。超えたら書き込みを abort して判定せずに起動を続ける。#626) |
| `POST_HOC_TOLERANCE_MS` | 60_000 | `signedCheckpoints.ts` (post-hoc 照合の許容差の絶対値。署名の遅れ = fetch タイムアウト 10s + backoff 1+2+4+8+16s + PoSW 待ち。#320) |
| `POST_HOC_TOLERANCE_RATIO` | 0.01 | `signedCheckpoints.ts` (許容差の相対値。単調時計とサーバ時計の進み方の差 = NTP slew 最大 0.05% の 20 倍。#320) |
| `MAX_ANCHOR_GAP_EVENTS` | 500 | `signedCheckpoints.ts` (ADR-0016) |
| `MAX_ANCHOR_GAP_SERVER_MS` | 50_000 | `signedCheckpoints.ts` (イベント時刻で説明できないサーバ時刻の空白の上限。ADR-0016 / #320) |
| `MAX_UNANCHORED_EVENT_SPAN_MS` | 50_000 | `signedCheckpoints.ts` (署名で挟まれていないイベントの時刻の幅の上限。#320。typing-proof@2 では最初の署名より前の幅にも同じ上限を使う。#1164) |
| `PROOF_FORMAT_VERSION` | '1.2.0' | `version.ts` (1.1.0 = exam root 式 ADR-0006、1.2.0 = session アンカー ADR-0017。いずれも加算的で後方互換) |
| `SESSION_TOKEN_FORMAT_VERSION` | 1 | `version.ts` (セッション開始トークン payload, ADR-0017) |
| `SHORT_ABSENCE_MS` | 5_000 | `monitoringEvidence.ts` (監視証拠の要約で「短い離脱」に数える長さの上限。ちょうどは含まない。表示だけで判定には使わない。#724) |
| `ABSENCE_CAPTURE_GRACE_MS` | 5_000 | `monitoringEvidence.ts` (復帰の後、この時間までの撮影を、その離脱に付いた撮影に数える。#724) |
| `DEFAULT_FOCUS_CAPTURE_LIMITS` | 最小間隔 2_000 ms・1 分 12 枚 | `editor/src/services/FocusCaptureLimiter.ts` (離脱の直後・復帰時の撮影の上限。定期撮影・共有開始時・離脱中の繰り返しには掛けない。根拠の実測は packages/editor/docs/pitfalls/storage-and-lifecycle.md。#724) |
| `COHORT_MIN_N` | 5 | `analysis/cohort.ts` (コホート基準の小 N ガード, ADR-0025) |
| `ANALYZER_TIMEOUT_MS` | 10_000 | `analysis/orchestrator.ts` (分析器 1 つあたりの期限。超過は `analyzerStatus` に `timeout` として残し、後から解決しても結果は捨てる。同期の無限ループは止まらない。ADR-0009、#301) |
| `MIN_DWELL_SAMPLES` | 30 | `typingPattern/dwellSamples.ts` (打鍵の規則性を語るのに要る dwell の試料数。`typing-pattern` 分析器はこれ未満で所見を出さず、`AnalysisReport.coverage` は不足を `insufficient` として出す。§8.2 / #721) |
| `KEYSTROKE_EDIT_WINDOW_MS` | 1_000 | `analysis/coverage.ts` (keyDown から、その打鍵が起こした編集とみなす最大の間隔 (ms)。実ブラウザの記録は 5 ms 以内。判定には使わない。§8.2 / #721) |
| `DISPLAYED_REPLAY_CANDIDATES` | 5 | `analysis/coverageIntervals.ts` (検証 Web に並べる「再生して見る場所の候補」の数の上限。判定には使わない。§8.2 / #1019) |
| `STORAGE_FORMAT_VERSION` | 1 | `version.ts` |
| `EXAM_PACKAGE_FORMAT_VERSION` | 1 | `version.ts` (`.tcexam` の formatVersion。`parseExamPackageManifest` は一致しない値を拒否する。§6.4。#223) |
| `EXAM_PROOF_VERSION` | 1 | `version.ts` (`proof.exam.examProofVersion`。`verifyExamBinding` は一致しない値を束縛失敗にする。欠落は 1 とみなす。§6.4。#223) |
| `EXAM_ROOT_BINDING` | 'v1' | `version.ts` (単一問題, ADR-0006) |
| `EXAM_ROOT_BINDING_V2` | 'v2' | `version.ts` (N問バンドル, root に problemContentHash を連結, ADR-0012)。現行 editor は新規 exam を v2 で焼く |
| Argon2id params (試験) | memKiB=65536 / iterations=3 / parallelism=1 | `make-exam-package.mjs` 既定 (manifest に保持し出題者が調整可) |
| 監督コード | 8 文字 Crockford Base32 (`I L O U` 除外, 40 bit) | ADR-0006 |
| `NO_PROCTOR_CODE_START_TOKEN` | `N0C0DE` | shared の `exam/examWithoutProctorCode.ts` (監督コードなしの試験の `startToken`。変えると、前の試験と答案が監督コードありに見える。§4.7。#1624) |
| `NO_PROCTOR_CODE_KDF_PARAMS` | memKiB=256 / iterations=1 / parallelism=1 | 〃 (値域の下限。§4.11) |

注: `CheckpointManager.CHECKPOINT_INTERVAL` は `DEFAULT_MAX_EVENTS_PER_CHECKPOINT` の値を持つ deprecated エイリアスとして維持される。

---

## 11. 関連ドキュメント

- [packages/workers/README.md](../packages/workers/README.md) — Workers のセットアップとデプロイ手順
- [packages/shared/README.md](../packages/shared/README.md) — shared API リファレンス
- [packages/verify/README.md](../packages/verify/README.md) — 検証 UI の使い方
- [packages/verify-cli/README.md](../packages/verify-cli/README.md) — CLI 検証ツール
- [AGENTS.md](../AGENTS.md) — リポジトリ全体の玄関口 (AI エージェントと人間に共通する規約)
- [packages/*/AGENTS.md](../packages/) — 各サブシステムの責務 / 不変条件 / 罠
- [docs/adr/](adr/) — Architecture Decision Records (なぜそうしたかの蓄積)
- 試験モード ADR: [0006](adr/0006-exam-mode-sealed-problem-binding.md) (封印問題 + 根束縛) / [0007](adr/0007-maximal-signal-capture.md) (生信号捕捉) / [0008](adr/0008-exam-fullscreen-request-not-enforce.md) (フルスクリーン要求) / [0009](adr/0009-pluggable-analysis-layer.md) (分析層) / [0010](adr/0010-exam-session-model.md) (セッションモデル, ADR-0011 で sticky を置換) / [0011](adr/0011-course-modes-and-path-routing.md) (授業/課題/試験のモードと path 分岐)

---

## 12. 変更履歴

この文書には変更履歴の表を置かない。並行する PR が全員同じ場所に行を足し、衝突の一番の原因になっていたため (#1154)。

- いつ・なぜ変えたか: `git log -- docs/system-spec.md` と、各コミットの PR
- ある記述がいつ入ったか: `git log -S '<語>' -- docs/system-spec.md`
- 2026-12-19 までの表: `git show f85809d:docs/system-spec.md`
