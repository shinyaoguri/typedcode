# TypedCode システム仕様書

タイピングの全過程を改ざん耐性のある形で記録し、後から第三者が「このコードは確かにキー打鍵で書かれた」ことを検証できるシステムの設計仕様。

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
- **試験モード** (ADR-0006〜0011): 大学試験で生成 AI / 自動入力の不正を抑止する。封印された問題を監督コードで解錠し、解答チェーンを「その問題・試験開始 (T0) 以降」に暗号学的に束縛する。ローカル完結・サーバ非依存・匿名で、本人性は外部 (Moodle 提出) が担う。試験は動作モードの 1 つ (`/exam`) で、モードは URL パスで確定する (ADR-0011)。詳細は後述「試験モード」節。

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
| **(試験モード)** 試験監督 (proctor) | 信頼 (唯一の真の air gap。同一マシン・窓内の不正の最終防衛線。T0 に監督コードを口頭/板書で解禁) |
| **(試験モード)** Moodle 提出 | 信頼 (本人性と提出時刻の上限を外側で担う。TypedCode は本人同定をしない) |

### 守れる性質
- 過去に発行された proof の **後追い改ざん検出** (本仕様の主目的)
- 改ざんされた proof は決定的検証ロジックで検出可能
- 編集セッション中のサーバ署名取得時刻による **時刻アンカリング**

### 守れない性質 (限界)
- リアルタイムに正規システムを使って自動入力ボット等で proof を **生成中に** 改ざんすること (本仕様の対象外、別途 Turnstile / 人間性検証 / タイピングパターン分析が補完する)
- 検証者が公開鍵を入手できない/Workers が永久停止した状況での本仕様内検証 (鍵バンドル運用で緩和)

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

エディタ上の操作はすべて「イベント」として記録される。30 種類のイベントタイプがある (うち `languageSet` は新仕様 typing-proof@1 の proof だけ。仕様ごとに許す型は `packages/shared/src/specs/eventTypes.ts` の定数 `LEGACY_1_2_0_EVENT_TYPES` / `TYPING_PROOF_V1_EVENT_TYPES`):

**カテゴリ別**:
- **コンテンツ変更**: `contentChange`, `contentSnapshot`, `externalInput`, `templateInjection`
- **カーソル/選択**: `cursorPositionChange`, `selectionChange`
- **キー入力**: `keyDown`, `keyUp`, `mousePositionChange`
- **ウィンドウ**: `focusChange`, `visibilityChange`, `windowResize`, `fullscreenChange` (試験モードのフルスクリーン状態。ADR-0008)
- **システム**: `editorInitialized`, `networkStatusChange`
- **試験**: `examOpened` (試験モードで封印問題を開封した瞬間 = T0 を記録。`#1` として記録される可読な監査印。権威ある束縛は root + `proof.exam`。ADR-0006)
- **環境/自動化**: `environmentProbe` (起動時ワンショット。`navigator.webdriver` と自動化グローバル痕跡。ADR-0007 / ADR-0009 の automation 分析器が消費。加えて **editor-assist 宣言** `editorAssist` = Monaco 支援機能 (補完/スニペット/括弧自動閉じ/inlineSuggest 等) の解決済み実効状態を `editor-assist/1` スキーマで宣言する。取得不可は null。ADR-0019)
- **認証**: `humanAttestation`, `preExportAttestation`, `termsAccepted`
- **振り返り**: `reflectionNote` (提出前セルフレビューで学生が任意に書く振り返り。チェーンに焼かれ改ざん検出つき。空文字は記録しない。ADR-0022)
- **実行**: `codeExecution` (ADR-0021: `phase:'start'` と `phase:'result'` の 2 イベント。result は outcome (success/failure/error/aborted/timeout。timeout は #290 / ADR-0041 で追加)・exitCode・elapsedMs を持ち「失敗→修正→成功」のデバッグサイクルを導出可能にする。旧 proof の data 無しは start 相当。自由利用で C の複数のソースをまとめた実行 (#713 / ADR-0066) は、入口のタブの proof にだけ記録し、start に sandbox に置いたファイルの全部 `sources` (入口が先頭) を持つ。各要素は名前 `path` と、そのファイルのタブの proof のチェーンの根 `chainRoot` (= その proof の `typingProofData.initialEventChainHash`。得られないときは省く) で、ZIP の中で根が一致する proof と対になるソース (#293 の照合) を引けば、export が重名に `_1` を付けても 1 つのプログラムだったファイルが決まる。加算的な欄で、単一ファイルの実行には無い), `terminalInput`
- **キャプチャ**: `screenshotCapture`, `screenShareStart`, `screenShareStop`, `screenShareOptOut`
- **セッション**: `sessionResumed`, `copyOperation`
- **言語 (typing-proof@1 だけ)**: `languageSet` (言語の決定・変更。#731、§4.11。legacy 1.2.0 の proof には現れず、仕様別の入口は持つ 1.2.0 の proof を構造不正にする)

各イベントは `EventHashData` 構造で表現される:
```typescript
interface EventHashData {
  sequence: number;        // 連続インデックス (0, 1, 2, ...)
  timestamp: number;       // performance.now() ベースの相対 ms
  type: EventType;         // 上記 29 種類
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

各イベントの記録には、追加で**連続 SHA-256 反復**を実行する。反復数は proof の仕様で決まり、ファイルからは読まない:

| 仕様 | 反復数 | 定数 | 書き手 |
|---|---|---|---|
| `typing-proof@1` (§4.11) | **1,000** (種の SHA-256 を 1 回目に数える) | `POSW_ITERATIONS_V1` | editor の新しいタブの既定 (#937 から) |
| legacy 1.2.0 | **10,000** | `POSW_ITERATIONS` | #937 より前の editor のタブ (復元したタブは legacy のまま記録を続ける) と、dev で legacy に上書きした editor |

下の計算と保存の形は legacy 1.2.0 のもの。typing-proof@1 は種をドメイン分離した式で作る (§4.11 の「式」)。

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
  iterations: 10000,       // legacy 1.2.0 は必ず 10000 (POSW_ITERATIONS 固定。typing-proof@1 は 1000)
  nonce: string,           // 32-hex
  intermediateHash: string,// 10000 回反復後のハッシュ
  computeTimeMs: number    // 参考値
}
```

**意義**:
- 1 本のチェーンを作り直すには、イベントの数だけ逐次のハッシュ計算が要る (一つのイベントの PoSW 内部は前ハッシュに依存して直列)
- PoSW は「時間の下限」でも作業時間・打鍵時刻の証明でもなく、「逐次コスト」を課すだけで、高性能な CPU ほど速く回せる。偽造側の下限は legacy の 10000 反復でも 10000 events で 1 分前後 (同期の native 実装で数 ms / event) と小さく、typing-proof@1 の 1000 反復ではその 1/10 になる。並列化できるのは別 proof 同士 (別チェーン) のみで、1 本のチェーン内は event 間も直列 (各 event の PoSW の種は直前 event の最終 hash)。時刻の保証は署名チェックポイント (§4.6) とサーバアンカーされた root が担う

**反復数の見直し** ([ADR-0045](adr/0045-lower-posw-iterations-for-recording-throughput.md)): CPU 4 倍相当の端末で記録側の処理が入力 (1 打鍵 = 5 イベント) に追いつかない実測から、反復数を 1000 に下げる。下げるのは新仕様 `typing-proof@1` (§4.11) で、反復数 `POSW_ITERATIONS_V1 = 1000` (種の SHA-256 を 1 回目に数える) と種の式 (ドメイン分離) を決めてある (#611 を #810 に畳んだ。ADR-0053 §5)。editor の新しいタブと作問画面の出力は #937 (#916 D5) で新仕様に切り替えた。legacy 1.2.0 は 10,000 のままで、legacy の proof は従来どおり 10000 で検証する。記録側の反復の実装 (await か同期か) は形式・安全性に影響しない。記録側の測り方は `npm run bench:posw -w @typedcode/e2e`

### 4.5. チェックポイント (Checkpoint)

以下のいずれかが先に成立した時点で自動作成される構造 (ハイブリッドトリガ)。

- 直前 cp から **100 イベント** が経過 (`DEFAULT_MAX_EVENTS_PER_CHECKPOINT`)
- 直前 cp から **10 秒** が経過 (`DEFAULT_MAX_CHECKPOINT_INTERVAL_MS`)

時間トリガは `recordEvent` の呼び出し時にのみ評価されるため、無入力中は新しい cp は作られない。最終 cp は `exportProof` 時に強制発火する。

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

各チェックポイント作成直後に、editor は Cloudflare Workers へ署名要求を送る。この節の payload と envelope は legacy 1.2.0 (`version: 1`) のもの。editor の既定 (typing-proof@1。#937) のタブは sign に `proofSpec: "typing-proof@1"` を同送し、`session-token@1` の token で `signed-checkpoint@1` (§4.11。`poswIterations: 1000`) を受ける。cp の種類は token の種類で決まる。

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
2a. **token の鍵の環境 (#321)**: token の鍵 (registry のエントリ) の `environment` が、この Worker の署名鍵 (`CHECKPOINT_SIGNING_KEY_ID` のエントリ) の `environment` と一致しなければ 401 `TOKEN_INVALID` (KV read より前。どちらかに環境が無ければ一致としない)。registry には production と staging の鍵が並ぶので、これが無いと本番の Worker が staging の Worker の発行した token で署名する。署名鍵が registry に無いときはここで判定せず、署名鍵のガード (500) が止める
2b. **token の最大有効期間 (#227)**: `now - token.payload.issuedAt > SESSION_TOKEN_MAX_AGE_MS` (30 日) なら 401 `TOKEN_EXPIRED` (KV read より前)。この検査は sign 経路だけで行い、検証器 (`verifySessionStartToken`) は age を見ない (採点時に過去の proof が落ちないように)。未来の `issuedAt` は弾かない
3. KV から `session:{sessionId}:{tabId}` を取得
3a. **record が無いとき (#1010)**: `checkpointIndex > 0` なのに record が無ければ、署名も保存もせず 409 `SESSION_RECORD_MISSING` (body に `serverTimestamp` = 今の時刻)。期限切れか、別コロへの伝播の遅れで起こる。editor は最後の署名の `serverTimestamp` との差が 1 時間以内なら再送し、超えていればそのタブの署名を止める
4. **firstSeenAt 確定**: 既存があればその値、なければ `now` で初回書込
5. 新規タブなら per-session タブ台帳 (`tabs:{sessionId}`。record の `session:` 名前空間とは別。#297) の上限チェック (`MAX_TABS_PER_SESSION` = 64、best-effort。不正形の台帳は read 失敗と同扱いで判定スキップ)。`sessionId` / `tabId` は `^[A-Za-z0-9._-]+$` (≤200) で、不正形の session record は 503 `SESSION_STATE_UNAVAILABLE`
6. checkpointIndex 単調性チェック (best-effort)
7. signedCount 上限チェック (50,000 / (sessionId, tabId) 単位。超過は 429 `SESSION_LIMIT_EXCEEDED`)。セッション全体の理論上限は `MAX_TABS_PER_SESSION` × `SESSION_MAX_CHECKPOINTS`
8. **serverTimestamp の単調クランプ (#226)**: `serverTimestamp = max(now, record.lastServerTimestamp + 1ms)`。verifier は連続する署名 cp の `serverTimestamp` に厳密増加を要求する (§6.2) ため、クロックスキューで壁時計が前回署名より戻っても同一 KV record (= 同一 (sessionId, tabId)) に続けて署名する限り値は逆行しない。クランプした値で署名し、`lastServerTimestamp` にも保存する (前回値が無い初回は `now` のまま)。発動時は Workers Logs に warn (sessionId は出さない)。KV は結果整合なので、別コロで record が stale に見える窓までは塞げない (検証器側の許容は別件)。冪等再送は前回 envelope をそのまま返すのでクランプの対象外
9. `payload = { ...input, serverTimestamp, firstSeenAt, poswIterations: 10000, version: 1 }` を構築 (legacy の token のとき。session-token@1 なら signed-checkpoint@1 の payload。§4.11)
10. `signature = ECDSA-P256.sign(privateKey, deterministicStringify(payload))`
11. KV 更新 (TTL **30 日**。署名のたびに延びる)
12. envelope を返却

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

**(3) 解錠とチェーン根束縛**: 受験者は事前に `.tcexam` をローカル取込し、T0 に監督コードを入力する。取込は `/exam` の入口、監督コードの入力は試験の作業スペースで行う (下の「作業スペース」)。
1. `examAuthorityKeys` で **package 署名を検証** (本物の問題)。
2. Argon2id で監督コードから鍵を導出し **AES-256-GCM 復号** (誤コードは GCM で失敗)。
3. **genesis = この瞬間**。root を v1=`SHA256(… + packageHash + startToken)` / v2=末尾に `+ problemContentHash` で確定 (現行 editor は v2、§4.2)。
4. `#0 = humanAttestation` を **best-effort** で記録 (Turnstile は T0 前に取得・不達でも合成して #0 を残す = サーバを critical path に置かない)。`#1 = examOpened` を記録。問題を表示。

**(4) `proof.exam` ブロック / 検証**: 復号後平文の SHA-256・packageHash・startToken 等を proof に保存し、grader が提出物 (+ 公開 package) だけで self-contained に検証する。形式は §5.3、検証フローは §6.4 を参照。

**(5) 出題者鍵レジストリ** (`examAuthorityKeys/registry.ts`): cp 署名鍵 (`checkpointKeys`) とは**別系統**だが同型 (append-only、`status: 'active'|'revoked'`、git 永続)。問題パッケージ署名の真正性を担う。生成は `generate-exam-authority-key.mjs`、パッケージ生成は `make-exam-package.mjs`。

**(6) サーバ非依存**: T0 に必要なのは監督コードのみ (100 名同時・不安定網でもサーバゼロ)。署名 cp や Turnstile は best-effort、**export 前認証も試験モードでは best-effort 化** (Workers 不達でも提出 ZIP を生成できる)。

**(7) 作業スペース (#889 / ADR-0063)**: exam-package@1 の問題パッケージは、examId と variant の組ごとの作業スペースで開く。URL は `/w/exam/<encodeURIComponent(examId)>`、variant があれば `/w/exam/<examId>/<encodeURIComponent(variant)>`。mode は常に `exam` で、storage 名前空間 (§5.1) とともに、タブを作る前に URL だけから決まる。
- `/exam` の入口は、規約の後、空き容量の試験と画面共有の選択より前に、ファイルだけを選ばせる。形式と出題者の署名を確かめ、**封印されたままの**ファイルを移動先の名前空間の sessionStorage (`typedcode-pending-exam-package<名前空間>`) へ書いて、ページごと移る。署名を確かめられない・書けない・ID を URL にできないときは移らない
- 作業スペースは規約 → 空き容量 → 画面共有 → 復旧 → ゲートの順に起動し、渡されたファイルを読み込んだゲートで監督コードを受けて (3) の解錠を行う (署名もここで再度検証する)。ゲートで別の試験のファイルを選ぶと、その作業スペースへ移る。渡したファイルは、タブを開き終えるか前の記録を再開したら消す
- 監督コードと復号した問題は、URL にも受け渡しにも載らない
- 同じ examId・variant で packageHash の違うファイルを選んで前の記録を再開すると、内容が違うと知らせる。記録の束縛は変わらない
- `/exam` の名前空間に以前の版で始めた試験が残っていれば、`/exam` は従来どおり復旧を出す。legacy の `.tcexam` は作業スペースでは開かない (dev で legacy に上書きした editor が `/exam` で開く)

### 4.8. 授業モード: 平文問題配布 (ADR-0014)

授業モード (`/class`) は「**監督下だが封印しない**(問題は公開)」モード (ADR-0011 §3)。試験の暗号機構 (封印・監督コード・根束縛) は持たず、問題配布の真正性は **tier ① 自己申告** (ADR-0011 §4①) に拠る。

- **配布フォーマット (`*.tcclass`, JSON)**: `{ schema: 'tcclass/1', classId, allowed:{languages}, policy?, bundle }`。`bundle` は試験と**同一の `ExamBundle` (`tcexam-exam/1`)** を**平文**で内包する (暗号化・署名なし)。受講者は `/class` の非ブロッキングローダで読み込む (監督コード不要・スキップ可)。`parseClassPackage` は構造検証のみ。
- **タブ展開**: 各問を 1 タブで開く (1問1タブ)。class タブは **casual タブ** (`examContext` なし → 通常の genesis、**root 束縛なし**)。スターターコードは `templateInjectionEvent` で「与えられた雛形」として注入し、`templateName='tcclass/${classId}/${problemId}'` が **self-asserted problemId を proof に残す**。`mode:'class'` は自己申告で記録される。**新イベント型/proof フィールドは増えず `PROOF_FORMAT_VERSION` は据え置き** (完全後方互換)。
- **能力差** (`core/mode.ts`): casual に対し問題表示 (`problemPanel`) と**受動的 fullscreen 記録** (`fullscreenTracking` だが要求バナーは出さない = `fullscreenBanner:false`) を足す。タブは緩 (`tabLock:false`)、汎用 DL も残す。教室・多人数・不安定網ゆえ export は best-effort。
- **方針 (`policy`, #645)**: 教員が配布物で決める能力。`{ screenshots, fullscreenTracking, preExportBestEffort }` の 3 つで、**ある場合は全て boolean で必須**。欠け・型違い (`'false'`・`0`・`null` など)・`policy` 自体が object でないものは補完も変換もせず、`parseClassPackage` がファイルごと拒否する (知らないキーは落とす)。`policy` の無いファイル (#645 より前のもの) は従来どおり読め、読み込んだ場所の方針で開く (`/class` は教室で実施、`/assignment` と練習 (`/`) は持ち帰り、作業スペースの中ならその方針)。方針は作業スペース (下記) の URL が持ち、起動時に能力へ重ねる (`capabilitiesWithPolicy`: 3 つを上書きし、起動時の画面共有の勧誘は `screenshots` に従う)。#646 より前の版が `/class` `/assignment` で覚えた方針 (`typedcode-class-policy-<mode>`) は、従来の URL で開いたときに読むだけで、新しくは書かない。schema は `tcclass/1` のまま、proof の形式は変わらない。試験 (`.tcexam`) は方針を見ない。
- **作業スペース (#646 / ADR-0062)**: `.tcclass` は classId と方針の組ごとの作業スペースで開く。URL は `/w/class/<encodeURIComponent(classId)>/<方針>` で、`<方針>` は `classroom` (3 つとも true)・`take-home` (3 つとも false)、それ以外は `custom-<3 ビット>` (`screenshots`・`fullscreenTracking`・`preExportBestEffort` の順。`custom-111` と `custom-000` は不正)。mode・能力・storage 名前空間 (§5.1) は、タブを作る前に URL だけから決まる。
  - `mode` は方針から決まる: `screenshots` が true なら `class`、false なら `assignment`。typing-proof@1 では root に束縛される (§4.11)。検証は `mode` を信頼の判定に使わない (ADR-0020)
  - 練習 (`/`)・`/class`・`/assignment`・別の作業スペースで読み込むと、移動先の名前空間の sessionStorage (`typedcode-pending-class-package<名前空間>`) へ配布物を書き、記録の計算を待ち、いまの作業を保存してからページごと移る。どれかに失敗すると移らない
  - 同じ classId・同じ方針の改訂版は同じ作業スペースで開く。既にあるファイル名のタブは作り直さず (コード・記録・初期コードはそのまま)、問題文と入出力例だけを差し替え、無いファイル名だけタブを足す
  - URL が壊れている (区切りの数・方針の名前・復号できない ID) ときはエディタを起動しない。URL で往復できない classId (`.`・`..`・対にならないサロゲート) の `.tcclass` は開けない
- **オーサリング**: `/author` は同じ問題から封印 (`.tcexam`) と未封印 (`.tcclass`) の両方を出せる (`buildClassPackage`、examId を classId に流用)。`.tcclass` は書き出しのパネルで「教室で実施」(= `/class` の能力値: 3 つとも `true`) か「持ち帰り」(= `/assignment` の能力値: 3 つとも `false`) を選んで方針を書く。選ばないと書き出さない (既定は当てない)。
- **保証**: class proof の保証は低い (formative)。AI 写経は防げない (ADR-0011 の割り切り)。「上に偽れない (試験の保証は暗号束縛由来)・取り違えは Moodle が拾う」ので署名/封印は不要。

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

`/author` は手元の教材フォルダを正本として開き、その中のファイルを直接読み書きする (File System Access API の `readwrite`。Chrome / Edge)。教材は 3 種の YAML の定義ファイルと、それが参照する通常のファイル (Markdown・ソースコード) からなる。ファイル名は自由で、1 つのフォルダに複数の問題と試験を置ける。

```text
教材/
  最大値.problem.yaml   最大値.md   最大値-初期.c   最大値-解答.c   最大値-別解.c
  最大値-ヒント.md      最大値.cases.yaml
  過去問/探索.problem.yaml  ...
  中間試験.exam.yaml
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
format: tc-exam/1
examId: midterm-2026   # .tcexam の examId / .tcclass の classId
kind: exam             # exam (.tcexam) / class (.tcclass)
languages: [c]         # 許可言語
problems:              # 採用する問題を出題順に並べる
  - 最大値.problem.yaml
  - 過去問/探索.problem.yaml
```

署名鍵・監督コードは試験定義にも教材フォルダのどこにも書かない。鍵は書き出しのときに入力し、監督コードは書き出し後の控え (`proctorMemo`) で残す。

**共通の規則**:

- `format` が知らない値 (新しい版) のファイルは開かず、上書き保存もしない。アプリが書き戻すときは変えたキーだけを更新し、コメントと未知のキーを残す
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
| `title`・`hints`・`solutions`・非公開のケース・`match` | (配らない) | |

採用問題の参照ファイルが 1 つでも見つからなければ、問題とパスを示して書き出さない (黙って除外しない)。配布物の形・正準化・ハッシュは §4.9 のままで、教材フォルダの導入で変わらない。

### 4.11. 新仕様 typing-proof@1 の式 (#810 段階 A、ADR-0053)

legacy 1.2.0 (§4.2〜§4.7) の後継になる新仕様の式。[ADR-0053](adr/0053-versioned-verification-contracts.md) §3 のとおり、仕様の種類と版をドメイン分離された正準な起点と、そこからのハッシュチェーン・署名付きの証拠に結び付ける。式の実装は `packages/shared/src/specs/typingProofV1/` の純関数で、固定ベクタ `packages/shared/src/__tests__/fixtures/spec-vectors/typing-proof-1/` (作り直さない) が縛る。shared の書き手 (`TypingProof` の v1 モード。下の「書き手」) と検証器 (`verifyProofBySpec` の registry。§6.5) はこの仕様を実装済み (#914) で、凍結 proof `fixtures/frozen-proofs/typing-proof-1/` (作り直さない) が縛る。workers は token と署名 cp を発行し (#915)、公式 CLI (#933。§6.5.5) と公式 Web (#916 D2) は新仕様の proof を検証する。**editor の新しいタブと作問画面の出力の既定は、#937 (#916 D5) からこの仕様** (`typing-proof@1` / `exam-package@1`)。切り替えた editor は legacy で新しく書かない: legacy の token を新しく取らず、legacy の `.tcexam` は「作問画面で書き出し直す」と表示して開かない。切り替えより前に作られて復元された legacy のタブは legacy のまま記録を続け、手持ちの token が使える間だけ署名する (#916 の決定 3)。そのため移行中は、1 つの ZIP に legacy と新仕様の proof が混ざりうる (どちらも同じ検証器が proof ごとに仕様を見分けて検証する)。legacy で書く editor は dev で上書きしたときだけ (本番では切り替えられない)。その legacy のタブも legacy の token を取らず、root は未アンカー・署名 cp 無しで記録する (#963)。legacy の発行の撤去は #938 (#916 D6)、legacy の入口の置き換えは #811。

legacy 1.2.0 との違い: root が区切り無しの文字列連結 (`fp ‖ nonce ‖ …`) でドメイン分離が無いこと、`typingProofHash` が素の `JSON.stringify` (キー順に依存し、`version`・`mode` を含まない) であること、token と署名 cp が `version: 1` と `poswIterations` を照合するだけであることを、下の式で置き換える。

#### 識別子と組み合わせ

| 仕様 | `kind` | `specVersion` | 対象 |
|---|---|---|---|
| `typing-proof@1` | `typing-proof` | 1 | proof (root・イベントチェーン・PoSW・最終 hash) |
| `exam-package@1` | `exam-package` | 1 | 問題パッケージ (`.tcexam` の後継) の署名 core |
| `session-token@1` | `session-token` | 1 | セッション開始トークン (ADR-0017 の後継) |
| `signed-checkpoint@1` | `signed-checkpoint` | 1 | 署名チェックポイント (§4.6 の後継) |

`typing-proof@1` と組めるのは `exam-package@1`・`session-token@1`・`signed-checkpoint@1` だけ (定数 `TYPING_PROOF_V1_COMPANION_SPECS`)。legacy の `.tcexam` (`formatVersion` 1)・`version: 1` の token / 署名 cp とは組めない。token と署名 cp の payload は `proofSpec: "typing-proof@1"` で組む proof の仕様を名乗る。

#### 正準化 C

`C(value)` は RFC 8785 (JCS) と同じ出力の文字列: object のキーを UTF-16 コード単位の順に並べ、数は ECMAScript の Number の文字列化 (`1e21` → `1e+21`、`0.1 + 0.2` → `0.30000000000000004`、`-0` → `0`、`1e-7` → `1e-7`)、文字列は `JSON.stringify` のエスケープ。legacy の `deterministicStringify` と同じ出力になるが、整数の形のキー (`"2"`・`"10"`) だけは並びが違う (`deterministicStringify` は JS の列挙順 = 数の昇順、C は UTF-16 の順)。仕様の payload に整数の形のキーは無い。

許す値は plain object (prototype が `Object.prototype` か null)・配列・整形式の文字列・有限の number・boolean・null だけで、次は**拒否する** (黙って落とすと違う入力が同じ hash になる): `undefined` の値 (object の値・配列の要素)・配列の穴・`toJSON` を持つ object (`Date` を含む)・plain でない object (`Map`・class のインスタンスなど)・`NaN` / `±Infinity`・lone surrogate を含む文字列やキー・bigint・function・symbol (値・キー)・循環。JCS のライブラリは使わない。

#### ドメイン分離 hash とタグ

`H(tag, body) = SHA-256(UTF-8(C([tag, body])))` (小文字 hex)。タグが kind と版を運ぶので、別の用途・別の版の body を同じ hash に読み替えられない。

| 用途 | タグ |
|---|---|
| root | `typedcode:typing-proof@1:root` |
| PoSW の種 | `typedcode:typing-proof@1:posw-seed` |
| event の hash | `typedcode:typing-proof@1:event` |
| 最終 hash | `typedcode:typing-proof@1:final` |
| 署名 cp の連鎖 | `typedcode:signed-checkpoint@1:link` |
| 問題パッケージの packageHash | `typedcode:exam-package@1:core` |

#### 式

```text
root          = H(":root", {mode, fingerprintHash, nonce, anchor})
  anchor      = {type:"none"}
              | {type:"session", serverNonce}
              | {type:"exam", packageSpec:"exam-package@1", packageHash, startToken, problemId, problemContentHash}
x1            = H(":posw-seed", {event: E⁻, nonce: poswNonce})
x(k+1)        = SHA-256(ASCII(hex(xk)))          // intermediateHash = x1000 (SHA-256 は種を含め計 1,000 回)
h_i           = H(":event", {...E⁻, posw: {iterations: 1000, nonce, intermediateHash, computeTimeMs}})
finalHash     = H(":final", {initialEventChainHash, finalEventChainHash, finalContentHash, fingerprintHash, nonce, metadata})
finalContentHash = SHA-256(UTF-8(content))       // タグを付けない素の hex (legacy の computeHash と同じ)
fingerprintHash  = SHA-256(UTF-8(C(fingerprint.components)))  // タグを付けない素の hex (#914)
```

(`":root"` などはタグ `typedcode:typing-proof@1:root` の略。)

- **root の入力**: `mode` は `casual` / `class` / `assignment` / `exam`。`mode === "exam"` ⇔ `anchor.type === "exam"`。`fingerprintHash`・`nonce` (32 byte)・`serverNonce`・`packageHash`・`problemContentHash` は 64 桁の小文字 hex。`startToken` は監督コードの正準形 (`canonicalizeStartToken` の出力。Crockford Base32 の大文字 1〜64 文字)、`problemId` は 1〜200 文字。キー集合は root の入力・anchor の種類ごとに完全一致を要求する。exam の root は legacy の v1 / v2 の区別を持たず、`problemContentHash` は常に必須
- **E⁻**: event のうち hash の対象 = legacy の `pickHashedEventFields` と同じ 9 項目 (`sequence`・`timestamp`・`type`・`inputType`・`data`・`rangeOffset`・`rangeLength`・`range`・`previousHash`)。欠けた項目は null とみなす。`previousHash` は常に 64 桁の hex (event #0 は root)。`timestamp` は浮動小数の ms のまま (正準化で表記が決まる)
- **PoSW**: 反復数 `POSW_ITERATIONS_V1 = 1000` は仕様の定数で、ファイル (`posw.iterations`・token / cp の `poswIterations`) から読まない。`posw.iterations !== 1000` は拒否する。PoSW の nonce は 16 byte の hex (legacy と同じ長さ)。`computeTimeMs` は参考値だが、legacy と同じく hash の対象に残す (分析器が読む項目はハッシュ対象に限る。shared/AGENTS.md 不変条件 12)
- **fingerprintHash**: `computeFingerprintHashV1(components)` = `SHA-256(UTF-8(C(components)))`。legacy (`verifyInitialHashRoot`) は `JSON.stringify` と `deterministicStringify` の 2 通りを受けるが、typing-proof@1 は正準化 C の 1 通りだけ。`components` は object で、中身の項目は問わない (C が受けない値は拒否する)
- **最終 hash**: `metadata` は legacy の `typingProofData.metadata` と同じ 9 項目で、`bulkInsertEvents` も必須。mode・anchor・言語は入れない (root とチェーンが正本で、検証器が導いて proof の最上位の申告値と照合する。#914)

#### 言語の記録 (#731)

言語の決定と変更はイベント `languageSet` でチェーンに載せる: `{type:"languageSet", inputType:null, data:{language}, rangeOffset:null, rangeLength:null, range:null}`、`language` は `^[a-z][a-z0-9+#-]{0,31}$`。内容を持つ最初のイベント (`contentChange`・`contentSnapshot`・`externalInput`・`templateInjection`・`codeExecution`・`terminalInput`。定数 `CONTENT_EVENT_TYPES_V1`) より前に 1 件以上要り、言語を変えるたびに 1 件足す。言語の履歴は events 列から `deriveLanguageHistoryV1` が導く (`languageSet` の sequence と言語の列。形の違反は `language-set-malformed`、内容より前に無ければ `language-missing-before-content`)。検証器は、最上位の `language` が履歴の最後と一致すること (`declarations` の `language-mismatch`) と、試験の許可言語を履歴の全体で照合すること (§6.4 手順 5c) を見る (#914)。`languageSet` は `EventType` にあるが、許すイベント型は仕様ごとの定数 (`specs/eventTypes.ts`) で、legacy 1.2.0 の一覧 (`LEGACY_1_2_0_EVENT_TYPES`) には入れない (legacy の構造検査を緩めない)。

#### token・署名 cp の payload

- `session-token@1`: `{kind:"session-token", specVersion:1, proofSpec:"typing-proof@1", sessionId, serverNonce, fingerprintHash, issuedAt, turnstileVerified, hostname, action, poswIterations:1000}` (legacy の項目から `version` を除いた)
- `signed-checkpoint@1`: `{kind:"signed-checkpoint", specVersion:1, proofSpec:"typing-proof@1", sessionId, tabId, checkpointIndex, eventIndex, initialEventChainHash, chainHash, contentHash, previousSignedCheckpointHash, totalEventsSincePrevious, poswIterations:1000, clientTimestamp, serverTimestamp, firstSeenAt}` (同上)
- どちらもキー集合の完全一致を要求する (未知のキー・欠落は拒否)。照合の順は kind → specVersion → proofSpec → キー集合 → poswIterations → 各項目の形 (`sessionId` / `tabId` は `^[A-Za-z0-9._-]{1,200}$`、hash は 64 桁の hex、時刻は `Date.parse` で読める 40 文字以下)
- 署名は ECDSA-P256 / SHA-256 over `UTF-8(C(payload))`、envelope は legacy と同じ形 (`{payload, signature, keyId, algorithm:"ECDSA-P256"}`、署名は IEEE P1363 の r‖s の hex)。kind が違うので、cp の署名を token として (と逆に) 使えず、legacy の token / cp は新仕様の検査に通らない
- 署名 cp の連鎖: `previousSignedCheckpointHash = H("typedcode:signed-checkpoint@1:link", 前の cp の payload)` (最初の cp は null)
- 署名 cp の時刻の照合 (post-hoc、#939): 検証器は legacy と同じ規則 (§6.2 Layer 6、#320) で、検査をすべて通った署名 cp の `serverTimestamp` とそれが指すイベントの `event.timestamp` を任意の 2 点で照合する (許容差 `max(60s, 1%)`)。token が検証済み (`sessionAnchor` が `pass`。root も検証済み) のときだけ、その `issuedAt` と最初のイベントの時刻を基点に含める。照合は legacy と同じ関数 (`computeTemporal`) で、結果は共通の結果の `detail.signedCheckpoints.temporal` (legacy の `SignedCheckpointsVerificationResult.temporal` と同じ形。署名 cp が無ければ null)。整合性と `valid` には混ぜず、三層保証の時刻アンカー層 (`postHocSuspected` なら `partial`) だけが読む

**workers の発行経路** (#915): `/api/session/start` は body の任意項目 `proofSpec` が `typing-proof@1` のとき `session-token@1` を発行する (shared の `issueSessionTokenV1`。legacy の `createSessionStartToken` と同じ入力から payload を組み、kind・specVersion・proofSpec・poswIterations は仕様の定数)。省略・`legacy-typing-proof@1.2.0` は legacy の `version: 1`、それ以外は 400。`/api/checkpoint/sign` は token の種類 (`sessionTokenSpecOf`: `kind:"session-token"` → typing-proof@1、`version:1` → legacy) で検証器 (`verifySessionTokenV1WithRegistry` は検証器の session token の検査と同じ順: registry で keyId → 署名と形 → `issuedAt` で鍵の有効期間) と署名 (`signCheckpointV1`) を選び、cp の種類をクライアントに選ばせない (送られた `proofSpec` が token と違えば 400、KV の record と違えば 409 の `SPEC_MISMATCH`)。環境・sessionId・30 日の期限の判定は legacy と同じに掛ける。legacy の発行は、editor を切り替えた (#937) 後も、それを含む正式版の後に #938 (#916 D6) で撤去するまで併存する (切り替えより前の editor・復元した legacy のタブ・Pages だけを戻した場面が legacy の token を使う。詳細は packages/workers/docs/api.md)。

#### 問題パッケージ (exam-package@1)

- 署名 core: `{kind:"exam-package", specVersion:1, examId, problemId, variant, kdf, cipher, releaseTime, deadline, allowed, keyId, algorithm}` (legacy の `examPackageSigningCore` の項目から `formatVersion` を除いた)。キー集合は core・`kdf`・`kdf.params`・`cipher`・`allowed` のどれも完全一致
- `packageHash = H("typedcode:exam-package@1:core", core)`、署名の対象は `UTF-8(C(core))` (ECDSA-P256)
- KDF は Argon2id、暗号は AES-256-GCM に固定 (ファイルが方式を選ばない)。params の値域 (両端を含む整数): `memKiB` 256〜1,048,576、`iterations` 1〜16、`parallelism` 1〜4。既定 (65536 / 3 / 1) とテスト用の極小値 (256 / 1 / 1) の両方が入る。salt は 16 byte、IV は 12 byte の hex、`ciphertext` はパディング付きの base64、`allowed.languages` の各要素は言語の文字種

#### 書き手 (shared の TypingProof)

`TypingProof.initializeV1({mode, fingerprintComponents, anchor})` で初期化すると、以後の記録と書き出しはこの仕様の式を使う (legacy の `initialize` / `initializeExam` / `initializeAnchored` は変えない。1 つのインスタンスで仕様を混ぜない)。

- fingerprintHash は書き手が `fingerprintComponents` を JSON に通した値 (書き出す値。`undefined` の項目は落ちる) から `computeFingerprintHashV1` で導く (呼び出し側は hash を渡さない。legacy の `JSON.stringify` の hash とは別の値)。状態の復元 (`fromSerializedState`) は、typing-proof@1 の状態で導いた値と違う hash を拒否する (状態に保存した作成時の fingerprint があればその値に、無い旧い状態では渡された復元時の値に掛ける。#944)
- root = `computeRootV1({mode, fingerprintHash, nonce, anchor})`、`nonce` は 32 byte の乱数。`anchor` の元は `none` / `session` (session-token@1 の envelope と、root に焼く `serverNonce`) / `exam` (packageHash・examId・problemId・variant・startToken・problemContentHash)
- `recordLanguageSet(language)` で言語を記録する。内容を持つイベントを `languageSet` より前に記録しようとすると `recordEvent` が拒否する (fail-closed)
- PoSW は主スレッドで nonce と種の正準文字列 (`computePoswSeedInputV1`) を作り、反復だけを Worker (落ちていればメインスレッド) に任せる (Worker の要求に `seed: 'typing-proof@1'`)
- `exportProofV1(content)` が §5.3 の typing-proof@1 の形を返す (`exportProof` は legacy 専用で、v1 の記録では拒否する)。`mode` と `language` (履歴の最後) も書き手が載せる
- 署名 cp は `attachSignedCheckpointV1` で付ける (legacy の `attachSignedCheckpoint` は v1 の記録では拒否する)。状態の保存 (`SerializedProofState` / `LightweightProofState`) は任意の `spec` と `typingProofV1` (mode と anchor の元) を持ち、仕様の違う状態は復元しない。初期化したときの fingerprint (`fingerprint: {hash, components}`) も仕様によらず保存し (legacy も。#944)、復元はそれを使って、復元時に集め直した fingerprint で置き換えない (root はその hash に束縛されるので、ブラウザの構成が変わった後に復元しても root と食い違わない)。項目の無い旧い状態だけ、従来どおり復元時の値で復元する

**未署名 cp の `contentHash`**: `SHA-256(UTF-8(C(event.data ?? null)))` (常に 64 桁の hex)。legacy は文字列なら `SHA-256(data)`、object なら素の `JSON.stringify`、data が無ければ空文字列で、signed-checkpoint@1 の payload (64 桁の hex を要求する) と合わないので、同じ意味 (cp を打った event の data) を正準化して固定した。

#### 問題パッケージのファイル (exam-package@1)

ファイルは `{ ...core, signature }` (`core` は上の署名 core、`signature` は 64 byte の小文字 hex)。平文は `tcexam-exam/1` の N 問バンドルだけを封印し (legacy の単一問題の生 Markdown は受けない)、各問題の `problemContentHash` は `computeBundleProblemHash`。core の `problemId` はバンドルの固定ラベルで、実際の問題は proof の `exam.problemId` でバンドルを引いて問題の hash で守る (legacy の v2 と同じ)。shared の `buildExamPackageV1` (封印と署名) / `parseExamPackageV1` (untrusted な JSON を読む。署名は見ない) / `verifyExamPackageFileSignatureV1` / `decryptExamPackageV1` (監督コードで復号してバンドルを返す) が持つ。Argon2id と AES-256-GCM の処理は legacy の `.tcexam` と同じ関数 (`sealExamPlaintext` / `openExamCiphertext`)。

#### 保証の限界

- **未署名のチェーンは再計算できる**: root・event・最終 hash はどれも鍵を使わないので、仕様を知る者は任意の内容でチェーンを一から作り直せる。版の束縛 (タグ・`kind`・`specVersion`) が防ぐのは、既存の証拠を別の仕様・別の版に読み替えることで、**版の束縛だけで真正性は得られない**。時刻と真正性は署名 (token・署名 cp・問題パッケージ) と、それを検証する信頼する鍵が担う (ADR-0053 §3)
- PoSW の反復数を 1,000 に下げた分、偽造の逐次コストも legacy の 1/10 になる ([ADR-0045](adr/0045-lower-posw-iterations-for-recording-throughput.md))。PoSW は時間の証明ではない (§4.4)
- legacy 1.2.0 の proof にこの仕様の保証は後付けできない (§6.5.2)

---

## 5. 保存形式

### 5.1. ローカルストレージ (実行中)
- **sessionStorage `typedcode-tabs`**: タブ状態 (lightweight V2 フォーマット、events は IndexedDB から取得)
- **IndexedDB `typedcode-session`**: イベント本体、screenshots、tabSwitches、session メタデータ
- **localStorage**: proof データ (events・チェーン) は置かない。置くのは利用規約同意 (`typedcode-terms-accepted`)、テーマ / 言語 (`typedcode-theme` / `typedcode-locale`)、問題キャッシュ (`typedcode-exam-packages[-<mode>]` / `typedcode-class-problems[-<mode>]`。問題は T0 後公開値)。いずれも証明の入力ではない
- **保存しないもの (#705)**: 自由利用の C / C++ の実行に渡す入力ファイルと、実行が `output/` に書いた生成物は、ページのメモリにだけ置く。上の 3 つにも、エクスポート ZIP (§5.2)・proof・救出ファイル (§5.4) にも入れず、追加・内容・生成をイベントとして記録しない。リロードで消える。授業・課題・試験には無い

**名前空間 (ADR-0011 / ADR-0062 / ADR-0063)**: 上の名前には、開いた場所ごとの接尾辞が付く。共通なのは利用規約同意・テーマ・表示言語だけ。

| 開いた場所 | 接尾辞 | 例 (IndexedDB) |
|---|---|---|
| 練習 (`/`・`/casual`) | なし | `typedcode-session` |
| `/class`・`/assignment`・`/exam` | `-<mode>` | `typedcode-session-class` |
| 授業・課題の配布物の作業スペース `/w/class/<classId>/<方針>` | `-w:class:<encodeURIComponent(classId)>:<方針>` | `typedcode-session-w:class:week-1:classroom` |
| 試験の作業スペース `/w/exam/<examId>[/<variant>]` | `-w:exam:<encodeURIComponent(examId)>[:<encodeURIComponent(variant)>]` | `typedcode-session-w:exam:final-2026:B` |

SEB 用の入口 (`/seb/<上の URL>`。#1049 / ADR-0064) は、`/seb` を外した URL と同じ名前空間を使う。

入口の名前は #646 より前から変わらず、作業スペースへ移っても以前のセッションをコピーも削除もしない。多重起動の検出も同じ単位で行う。

ローカル保存は **生存中のみ意味があり、検証可能性とは独立**。エクスポート時に proof.json へ凝縮される。

**復元の fingerprint (#944)**: タブの proof の状態 (sessionStorage の V1 / V2、IndexedDB の tabs 行) は、proof を初期化したときの fingerprint (`fingerprint: {hash, components}`) を持つ。root はこの hash に束縛されるので、復元はこの値を使い、復元時に集め直した fingerprint (タイムゾーン・画面・UA などが変われば違う値) で置き換えない。項目の無い旧い状態 (#944 より前に保存したもの) は作成時の値を持たないので、従来どおり復元時の値で復元する (その間に構成が変わっていれば、復元後の proof は root と食い違う)。

**閉じたタブ (#317)**: exam 以外 (casual / class / assignment) では、利用者の明示の操作 (復旧ダイアログの「完全に削除する」と、設定メニューのリセット) なしにコードとイベントを IndexedDB から消さない。保持期間は無期限で、自動では消さない。

| 操作 | IndexedDB に起きること |
|---|---|
| タブを閉じる (最後の 1 本を含む) | tabs 行に `archived: true` と `archivedAt` (epoch ms) を付けて残す。events・位置 (`tabProgress`) も残す。書き込みは 1 つの transaction (メモリ上の確定したチェーンのうち未保存のイベントの add・tabs 行の put・位置の put)。失敗・中断なら何も変わらず、閉じる前の行と events が残る。スクリーンショットは消さない |
| テンプレートを取り込む | 取り込む前の全タブを上と同じく閉じたタブにする |
| 復旧ダイアログで「新規」→「前のファイルを残す」(既定) | 前のセッションの開いているタブを 1 つの transaction で閉じたタブにする。events・スクリーンショットは残す |
| 復旧ダイアログで「新規」→「完全に削除する」 | 全ストアを消す (`clearSession`。従来の「新規」と同じ) |
| メインメニューの「閉じたタブ」から開き直す | tabs 行の `archived` / `archivedAt` を外し、`sessionId` を今のセッションにして書き直す。前のセッションのタブも開ける。チェーンは events 末尾の hash から続く (#322)。署名 checkpoint は proof が既に結びついたセッション (署名済み cp か root の token の sessionId) で続ける (1 つの proof に sessionId を混ぜない) |
| 設定メニューのリセット | 現在のモードの DB ごと消す (閉じたタブを含む) |

閉じたタブは復元の対象 (`loadTabs`) と復旧ダイアログの件数 (`hasExistingSession`) から外れる (#145 の「閉じたタブが蘇る」を起こさない)。列を足しただけなので DB の版は上げない (旧い行には欄が無く、`undefined` を false と読む)。exam はこれまでどおり、タブを閉じると tabs 行・events・位置を消し、「新規」は全ストアを消し、最後のタブを閉じるとスクリーンショットを消す (exam はタブロックで閉じられない)。容量の監視と、容量が逼迫したときの削除は扱わない。

### 5.2. エクスポート ZIP

```
<base>_TC<ts>.zip            // タブが 1 つのとき。2 つ以上なら ALL_TC<ts>.zip (export は全タブの 1 系統。#779)
├── <source>.{c,py,...}      // ソースコード本体 (フラット。同名は <name>_N.<ext>)
├── <base>_proof.json        // タブごとの proof (下記 §5.3。同名は <base>_proof_N.json)
├── <base>_problem.md        // 授業・課題で問題を読み込んだタブだけ。問題文 (チェーン外の平文。番号は proof と同じ <base>_problem_N.md)
├── README.md                // 人間可読の説明 (en)
├── README.ja.md             // 同 (ja)
├── tab-switches.json        // 切替が 1 件以上あるときのみ
└── screenshots/             // 撮影があった場合のみ
    ├── screenshot_<seq6>_<ts>.jpg
    ├── ...
    └── manifest.json
```

- export は常に開いている全タブを書き出す (editor の左のダウンロードボタンと、問題パネルの「ログをダウンロード」はどちらも同じ全タブの ZIP。#779)。タブが N 個なら `*_proof.json` も N 個になる。各タブは独立した proof で、**タブ間をつなぐハッシュ鎖は無い**
- `tab-switches.json` はチェーン外の平文サイドファイルで、ハッシュに入らず、どの検証器 (verify / verify-cli) も読まない (監査用の人間向け情報)
- `tab-switches.json` は今のセッションの切替の履歴で、追記順に並ぶ (#401)。IndexedDB の `tabSwitches` は sessionId で引き、リロード (sessionStorage の控え) でもブラウザのタブを閉じて再開 (IndexedDB) でも同じ履歴に戻る。控えが別のセッションのもの (最後のタブを閉じてからリロードすると、開いたタブが無いので新しいセッションになる) なら持ち越さない。同じセッションの中の操作 (タブを閉じる・テンプレートの取り込み) では履歴を空にしないので、閉じたタブへの切替も残る (#891)
- `<base>_problem.md` (#778) は、授業・課題 (`/class` / `/assignment`) で `.tcclass` から問題を読み込んだタブだけに入る。中身は配布ファイルのその問題の `statement` をそのまま UTF-8 で書いたもの。名前は proof と同じ base・同じ番号 (`<base>_proof_N.json` なら `<base>_problem_N.md`。shared の `createExportNamer`)。問題文は editor の `ClassProblemStore` (filename キー) から引くので、読み込んだ後に改名したタブには入らない。`tab-switches.json` と同じくチェーン外の平文で、proof JSON にもハッシュにも入らず、どの検証器も読まない (ソースの候補からも外す。§5.2.1)。試験 (`/exam`) と練習には入れない。ZIP の README の一覧には「証明の対象外」として載る
- `screenshots/` は撮影があった場合のみ含まれる

#### 5.2.1. 提出物の対応規則と比較 (#293)

proof を検証しても、同梱ソースが `proof.content` と同じである保証にはならない。ZIP からソースを取り出して採点する運用で「検証したもの」と「採点するもの」がずれないよう、検証器 (verify-cli / verify Web) は同梱ソースを `proof.content` と照合する。実装は shared の `matchSubmissionSources` (`fileProcessing/submissionSources.ts`) の 1 つで、CLI と Web が同じ結論を出す。

**ソースの候補**: ZIP のエントリのうち、ディレクトリ・`screenshots/` 配下・`.json` (proof・`tab-switches.json` など)・README (`README.md` / `README.ja.md`)・問題文 (`<base>_problem.md` / `<base>_problem_N.md`。§5.2、#778)・隠しファイル・バイナリを除いたもの (`isSubmissionSourceEntry`)。editor のソースは常に言語の拡張子 (C のヘッダは `.h`) で終わり `.md` にならないので、問題文の名前とソースの名前は衝突しない。問題文の形に当たらない `.md` (`notes.md` など) は候補のままで、どの proof の期待名にも当たらなければ孤立ソースになる。

**対応規則**: proof 1 件につき、期待されるソース名を 1 つだけ作る。名前の推測 (ベース名の一致など) は使わない。

1. proof の自己申告 `filename` と `language` から、editor の export と同じ手順 (`exportNaming.ts`) でソース名を作る。`filename` が `.<ext>` で終わっていなければ `.<ext>` を足す。`<ext>` は言語から決まる表 (`LANGUAGE_FILE_EXTENSIONS`。未知の言語は `txt`) で、editor もこの表を使う。例外は C のヘッダで、言語 `c` の `filename` が `.h` で終わる (拡張子の前に 1 文字以上ある) ときは何も足さない (`add.h` のまま。`isCHeaderFilename`。#713 / ADR-0066)
2. 同じ名前のタブが複数あるときは、proof ファイル名の `_proof` / `_proof_1` / `_proof_2`… の順 (= タブの順) に、ソース名へ `_1` / `_2`… を割り当てる。数え方はソースと proof で違う (ソースは拡張子込み、proof は拡張子なし) ので、`main.c` + `main.py` は、ソースが `main.c` / `main.py`、proof が `main_proof.json` / `main_proof_1.json` になる
3. 期待名のソースが無ければ `missing-source`、あれば `proof.content` と比較する

`proof.filename` は自己申告だが、照合は「その名前のソースが `proof.content` と一致するか」なので、名前を偽っても検証済みでない内容を通せない。内容が一致する別名のソースを探して割り当てることはしない (本物を `valid_1.js`、偽物を期待名 `valid.js` に置かれると、本物と対にして偽物を孤立ソース扱いにしてしまうため)。読めない proof (欠番)・番号が飛ぶ proof・期待名が他の proof と衝突する proof は、期待名を一意に決められないので `ambiguous` にする。

**比較**: `proof.content` を UTF-8 に符号化したバイト列と、ZIP から取り出した**生のバイト列**の厳密一致。改行 (CRLF / LF)・BOM・末尾の空白・Unicode 正規化は**正規化しない**。正規化すると「検証した内容」と「採点する内容」の差が隠れる。editor は同じ `content` から両方を書くので、正直な ZIP が食い違うことはない。

**結論の重さ**: `mismatch` / `ambiguous` は失敗 (verify-cli は exit 1、Web はタブを error)。`missing-source` と、どの proof の期待名にも当たらない孤立ソースは警告 (exit code に影響しない)。proof 自体は改ざんされていないので、三層保証の整合性 (integrity) は落とさない。proof に `filename` / `content` が無いとき (`uncheckable`) は、ZIP にソースがあれば失敗、無ければ警告。JSON 単体の入力は同梱ソースが無いので未検査 (`Submission: not checked`)。

採点に使うのは、`match` したソースか `proof.content` のどちらかで、`mismatch` したソースは使わない。

### 5.3. `proof.json` (単一ファイル形式)

```typescript
interface ExportedProof {
  version: string;                  // 実型は string。歴代の値: 1.0.0 / 1.1.0 (exam root 式, ADR-0006) /
                                    // 1.2.0 (session アンカー, ADR-0017)。legacy で記録したタブは 1.2.0 を刻む
                                    // (editor の既定は #937 から下の typing-proof@1 の形で、`version` を持たない)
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

**typing-proof@1 の `proof.json`** (#914、§4.11。`TypingProof.exportProofV1` の出力。`filename` は呼び出し側が足す):

```typescript
interface ExportedProofV1 {
  kind: 'typing-proof'; specVersion: 1;            // version は持たない (識別子はタグで root と最終 hash に束縛される)
  mode: 'casual' | 'class' | 'assignment' | 'exam';  // 必須。root の入力 (書き換えると root が合わない)
  language: string;                                // 必須。チェーンの languageSet から導いた履歴の最後と一致を要求
  typingProofHash: string;                         // = computeFinalHashV1(typingProofData)
  typingProofData: {                               // = 最終 hash の入力そのもの (キー集合は完全一致)
    initialEventChainHash: string; finalEventChainHash: string; finalContentHash: string;
    fingerprintHash: string; nonce: string; metadata: ProofMetadata;  // metadata は 9 項目とも必須
  };
  proof: { totalEvents: number; finalHash: string; startTime: number; endTime: number; events: StoredEvent[] };
                                                   // events の posw.iterations は 1000。legacy の proof.signature は持たない
  fingerprint: { hash: string; components: FingerprintComponents };   // 必須。hash = SHA-256(UTF-8(C(components))) = typingProofData.fingerprintHash
  metadata?: { userAgent: string; timestamp: string; isPureTyping: boolean };  // hash の対象外
  checkpoints?: CheckpointDataV1[];                // signature は signed-checkpoint@1 の envelope
  sessionStartToken?: SignedEnvelopeV1<SessionTokenPayloadV1>;  // あれば root の anchor = {type:'session', serverNonce}
  exam?: {                                         // あれば root の anchor = exam。rootBinding / examProofVersion は持たない
    packageSpec: 'exam-package@1'; examId: string; problemId: string; variant: string | null;
    packageHash: string; problemContentHash: string; startToken: string;
  };
  filename?: string;
  content: string;                                 // 必須 (finalContentHash と照合し、イベントの再生とも照合する)
}
```

- root は書かない。検証器が `mode`・`typingProofData.fingerprintHash` / `nonce`・`exam` / `sessionStartToken.payload.serverNonce` から root を再計算し、`initialEventChainHash` と最初のイベントの `previousHash` に照合する
- 構造の検査 (`isTypingProofV1Structure`) は、最上位・`typingProofData`・`proof`・`exam` のキー集合を完全一致で見る (未知のキーを許さない。任意は `filename`・`metadata`・`checkpoints`・`sessionStartToken`・`exam` だけで、`fingerprint` は必須)。`exam` と `sessionStartToken` の同居は構造不正 (legacy のように token を黙って無視しない)。イベント型は `TYPING_PROOF_V1_EVENT_TYPES` に限る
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

`full` の時間は PoSW 反復が支配的 (legacy 1.2.0 は 1 event あたり 10000 回の SHA-256 で 15〜30 ms 程度。typing-proof@1 は 1000 回なので約 1/10。上の表の値は legacy のもの)。検証側の反復は `@noble/hashes` の同期 SHA-256 (`iterateSha256HexSync`) で全環境共通に計算する (#267)。以前は 1 反復ごとに `await crypto.subtle.digest` を挟んでおり、Promise のオーバーヘッドで Node では 10〜20 倍遅かった (1000 events で 2 分超)。web の値は headless Chromium で純 JS SHA-256 を計測した概算 (#267 トリアージ時点) で、ブラウザでは WebCrypto の await が軽いため改善幅は約 2 倍にとどまる。どちらも絶対値はマシン負荷で大きく揺れるので目安として扱う。

モード非依存で常に実行されるのは: メタデータ照合、ハッシュチェーン再計算、内容再生、署名チェックポイント検証。**`fast` で省略するのは PoSW 反復 (1 event あたり legacy は 10000 回、typing-proof@1 は 1000 回の SHA-256) のみ**。

### 6.2. 検証 6 レイヤ

この節は legacy 1.2.0 の検証器 (`verifyProofFile`) のレイヤ。typing-proof@1 の proof は仕様別の検証器 (§6.5) が同じ観点を §4.11 の式で検査し、反復数は 1000 (`POSW_ITERATIONS_V1`)、token と署名 cp は `session-token@1` / `signed-checkpoint@1` (`poswIterations: 1000`) を要求する。仕様と反復数・token / cp の種類が食い違えば、fast でも full でも拒否する。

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
  - `event.posw.iterations === 10000` (PoSW 反復数申告。typing-proof@1 は 1000)
  - `event.posw.intermediateHash === 10000 回反復後の hash` (typing-proof@1 は 1000 回) ← **fast モードではスキップ**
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
  - payload.poswIterations === 10000 (signed-checkpoint@1 は 1000)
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
    (= 署名で挟まれていないイベントの時刻の幅)。最初の署名 cp より前・最後の署名 cp より後は数えない。正直な editor は
    最後の cp から 10s で次のイベントに cp を作るので ~10s に収まる (#320)。
  - `firstAnchorLatencyEvents` = 最初の署名 cp までの未アンカー event 数。計測のみで判定には使わない (先頭ギャップとして
    `maxGapEvents` に必ず含まれるので、独立の条件にしても判定は変わらない。#603)。
  - `firstAnchorLatencyServerMs` = firstSeenAt → 初アンカーの ms。現アーキでは構造的に ~0 (session/start アンカー = ADR-0017 で意味化)。計測のみで gate には使わない。
  - **疎判定 `sparse`**: `maxGapEvents > 500` または `maxUnexplainedGapServerMs > 50s` または `maxUnanchoredEventSpanMs > 50s`
    (= ハイブリッドトリガ 100 events / 10,000 ms の 5 倍。保守的な置きで実ログ調整待ち)。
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

### 6.4. 試験束縛検証 (grader, ADR-0006)

試験モード proof には上記 6 レイヤに加え `verifyExamBinding` がある。**完全オフライン**で動く。root 束縛 (上記 Layer 1 の exam 分岐) は proof 自己完結なので package 不要だが、**真正性 (本物の問題か) と内容束縛は問題パッケージ (`.tcexam`) を grader に渡したときのみ**検証できる。

0. **バージョンゲート (#223)**: `proof.exam.examProofVersion` が `EXAM_PROOF_VERSION` と異なれば、暗号検査に入る前に束縛失敗 (欠落は 1 とみなす = 旧 proof 互換)。package 側の `formatVersion` は `parseExamPackageManifest` / `parseExamPackageManifestResult` が `EXAM_PACKAGE_FORMAT_VERSION` と照合し、正規に署名されていても異なる値は拒否する (理由つきの `parseExamPackageManifestResult` は `unsupportedFormatVersion` と `malformed` を区別し、`newer` で新旧を示す。表示層はこちらを使う。editor の取込ゲート・verify の問題パッケージ読込・verify-cli の `--exam-package` はいずれも拒否理由を出し分け、「より新しい形式 (最新のアプリを使う)」「もう対応しない形式 (出題者に新しいパッケージを依頼)」「形式不正」を取り違えさせない)
1. package 署名を `examAuthorityKeys` で検証 → 本物の問題。**信頼は registry 登録鍵に限る** (未登録 keyId は同梱公開鍵があっても untrusted = 自己署名を排除)。鍵の有効期間/失効も `releaseTime` を anchor に判定 (validFrom 前・validUntil 後・失効後 release は reject、失効前 release は warning 付き trust)。anchor が出題者自己申告な点の限界は [ADR-0006 セキュリティ硬化](adr/0006-exam-mode-sealed-problem-binding.md) 参照
2. `packageHash` 再計算 = `proof.exam.packageHash` → この問題に束縛
3. root 再計算 (`fingerprintHash, nonce, packageHash, proof.exam.startToken`) = `initialEventChainHash` → **T0 以降に開始** (token は proof 同梱なので out-of-band 不要)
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

   手順 1〜5 のどれかで失敗したときは `language` を載せない。starter と言語の両方が落ちたときの `reason` は starter のもの。`proof.language` は提出時の言語の申告で、試験中に実行した言語の全履歴を保証しない (チェーンの整合性とは別の「試験条件の違反」として束縛結果にだけ出す)。legacy 1.2.0 の proof の `language` はハッシュにも署名にも入らない申告値なので、verify-cli (`Languages:` 行の注記) と verify Web (行のラベル) は、この照合が申告値に対するものだと PASS / FAIL とも表示する (#911)。言語の決定・変更の履歴を束縛して照合するのは新仕様で、editor の既定は #937 からこちら (#731・#810)。**typing-proof@1 の proof** (#914) は、チェーンの `languageSet` から導いた言語の履歴の**全体** (と申告の `language`) を許可集合と照合し、1 件でも外れたら `problemBinding` が `exam-language-not-allowed` で落ちる (途中で許可外の言語に切り替えて戻した proof も落ちる)。履歴を導けない proof は、許可言語の制限があれば入らない側に倒す。許可集合 (starter の言語を含む) と完全一致の比較は legacy と同じ
6. **time-box** (advisory): `releaseTime ≤ 提出時刻 ≤ deadline`。実際の提出時刻は外部 (Moodle)。verify-cli は `--submitted-at` で渡せ、未指定なら window 表示のみ (`withinWindow=null`)。**`withinWindow=false` は `verifyExamBinding` の `valid` には合流しない** — 提出窓の管理は Moodle が唯一の正で、遅延提出は失格条件ではない ([ADR-0013](adr/0013-exam-schedule-advisory-keep-manifest-format.md) / §4.7)

配線: **verify-cli** は `--exam-package <file.tcexam>` で渡す (任意、未指定なら root 束縛のみ表示し「package 未提供」を明示)。**verify(web)** は試験束縛カードで root 束縛を常時表示し、「問題パッケージを読み込む」で `.tcexam` を取り込み当該タブを再検証して完全束縛を表示する。package 指定で束縛が失敗すれば全体を invalid とする。**package を渡したのに `exam` ブロックが無い proof も invalid** (#218) — 一斉採点で casual proof が混ざると束縛が一切検証されないまま通過するため、ゲートのサイレント無効化を許さない (ZIP では per-proof に失敗させる)。

**typing-proof@1 の問題束縛** (#914、`specs/typingProofV1ProblemBinding.ts`): 問題パッケージは exam-package@1 のファイル (§4.11) で、手順は上の v2 と同じ順 (パッケージを読む → 出題者鍵を `releaseTime` で判定 → 署名 → `computeExamPackageHashV1` = `exam.packageHash` → `examId` / `variant` の照合 → 監督コードで復号 → `exam.problemId` でバンドルを引いて `computeBundleProblemHash` = `exam.problemContentHash` → starter の照合 (5b) → 許可言語 (5c、履歴の全体))。root の照合 (手順 3) は検証器の `root` の検査が受け持つ (root に packageHash・startToken・problemId・problemContentHash が入る)。版のゲート (手順 0) は無く、パッケージの識別子 (`kind`・`specVersion`) は署名 core の検査で縛る。time-box は advisory のまま (結論に合流させない)。

### 6.5. 仕様別の検証と共通の結果 (#809, ADR-0053)

shared の `verifyProofBySpec` (`packages/shared/src/specs/`) は、proof の版から検証器を 1 つだけ選び、結果を共通の形で返す入口 ([ADR-0053](adr/0053-versioned-verification-contracts.md))。**公式の verify-cli と verify (Web) は、legacy 1.2.0 も新仕様もすべてこの入口で検証する** (#933 / #934 / #995。§6.5.5。呼び出しは `@typedcode/verifier` を通る = #1123)。legacy 1.2.0 の判定と出力は、`verifyProofFile` を直接呼んでいたときと変わらない (`specLegacyProjection.test.ts` が 2 つの経路を突き合わせる)。結果の型名は内部用で、公開する名前は #811 で確定する。

#### 6.5.1. 識別と対応表

識別は静的な registry への**完全一致だけ**で行う。大小比較や「同じ major だから」で対応済みにしない。`unsupported` / `malformed` では検証器を呼ばず (未知の版を 1.2.0 の規則で読まない)、検証に失敗しても別の版で試し直さない。

| 入力 | `support.status` (`code`) | 検証器 |
|---|---|---|
| object でない | `malformed` (`not-an-object`) | なし |
| `kind: 'typing-proof'`・`specVersion: 1` で、typing-proof@1 の構造 (§5.3 の `isTypingProofV1Structure`) | `supported` (`spec: 'typing-proof@1'`) | `verifyTypingProofV1` (`specs/typingProofV1Verifier.ts`。#914) |
| `kind: 'typing-proof'`・`specVersion: 1` だが構造が不正 (キー集合の過不足・`version` との同居・`mode` が値域外・`exam` と `sessionStartToken` の同居・`TYPING_PROOF_V1_EVENT_TYPES` 外のイベント型など) | `malformed` (`structure-invalid`) | なし (legacy の検証器に落とさない) |
| それ以外の `kind` か `specVersion` のキーを持つ (新形式の識別子。`version` と同居していても legacy に落とさない) | 形が正しければ `unsupported` (`kind-not-registered`。`typing-proof` の `specVersion: 2` など)、不正 (片方が無い・`kind` が `^[a-z][a-z0-9-]{0,63}$` でない・`specVersion` が 1 以上の整数でない) なら `malformed` (`kind-malformed`) | なし |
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

typing-proof@1 の検証器 (#914) は、構造を確かめた proof を root → chain (sequence・時刻・previousHash・`posw.iterations === 1000`・`computeEventHashV1`) → PoSW (full のみ。`verifyPoswV1`) → 最終 hash → metadata (`typingProofHash === computeFinalHashV1(typingProofData)`・`finalContentHash`・legacy と同じ再カウント・`proof.totalEvents`) → content (legacy と同じ再生) → 未署名 cp → 署名 cp → session token → 申告 (mode・言語) → 問題束縛 (§6.4) の順に見る。式は §4.11 の純関数を使い、検証器で再実装しない。legacy より甘くしない: legacy の `verifyProofFile` が見る検査はどれも fail-closed で見る。

- **root**: anchor は `exam` があれば exam、`sessionStartToken` があれば session、どちらも無ければ none。`computeRootV1` を再計算して `initialEventChainHash` と最初のイベントの `previousHash` (イベントが無ければ `proof.finalHash`) に照合する。その前に、root に入る `typingProofData.fingerprintHash` を `fingerprint.hash` と `computeFingerprintHashV1(fingerprint.components)` の両方に照合し、合わなければ `root: fingerprint-mismatch` (legacy の `verifyInitialHashRoot` と同じく、表示に使う components の差し替えを落とす)。`mode` が anchor と合わない (`mode === 'exam'` ⇔ exam) と root を計算できず、`root: root-mismatch` と `declarations: mode-mismatch`
- **署名 cp** (signed-checkpoint@1): payload の検査 (legacy の `version: 1` の envelope はここで落ちる) → keyId を `trust.checkpointKeys` で引く → 署名 → 鍵の有効期間 (`serverTimestamp`) → 照合値 (sessionId・firstSeenAt は全 cp で同じ、`checkpointIndex` は 0 からの連番、`eventIndex` と `serverTimestamp` は狭義増加、`previousSignedCheckpointHash` は直前の cp の `computeCheckpointLinkHashV1` (最初は null)、`totalEventsSincePrevious` は直前の cp の eventIndex (最初は -1) からの差、`initialEventChainHash` は root、`chainHash` と `contentHash` は包む cp と指すイベント)
- **session token** (session-token@1): keyId を引く (無ければ `token-unknown-key`) → 署名 (署名 cp の envelope や legacy の token は payload の検査で落ちて `token-invalid`) → 鍵の有効期間 (`issuedAt`。外れたら `token-invalid`) → `fingerprintHash` が proof と一致 (`token-fingerprint-mismatch`) → sessionId が最初の署名 cp と一致 (`token-session-mismatch`)。serverNonce は root の anchor そのもので、root の照合で束縛済み
- **申告**: `language` がチェーンから導いた言語の履歴の最後と一致 (`language-mismatch`)、履歴の規則違反 (`language-history-invalid`)、mode と anchor の食い違い (`mode-mismatch`)
- 受理方針の材料: `rootAnchored` は `sessionAnchor` が `pass`、exam の免除は `problemBinding` が `pass`、署名 cp の被覆と密度は legacy と同じ計量 (`computeCoverage` / `computeDensity`)

#### 6.5.2. legacy 1.2.0 の制限

- **版が証拠に束縛されていない**: `version` は `typingProofHash` の入力ではない。受理する版の間で名乗り替えても検出できない (§8.1)。legacy 1.2.0 の結果には常に limitation `legacy-spec-version-unbound` を付ける。新仕様の安全性 (版の束縛) を旧ファイルへ後付けしない。typing-proof@1 の結果には付けない (識別子はタグで root と最終 hash に束縛される)
- `mode`・`language` の申告は証拠に束縛されていない (§8.1)。`declarations` は常に `not-applicable`
- 出題者鍵の有効期間は、出題者の自己申告の `releaseTime` で判定する (§6.4 手順 1)。出題者鍵の判定に進んだら limitation `exam-key-anchor-self-declared` を付ける
- 評価時刻 (`evaluationTime`) は判定に使わない。鍵の有効期間・失効は証拠側の時刻 (署名 cp の `serverTimestamp`・token の `issuedAt`・パッケージの `releaseTime`) で判定する (§8.4)。評価時刻は結果の `evaluation.time` に写して残すだけ

#### 6.5.3. 結果の各軸

| 軸 | 意味 |
|---|---|
| `support` | 対応状況 (上の表)。`supported` のときだけ `spec` が付く |
| `notEvaluated` | `supported` の proof の検証を始めなかったときだけ付く理由 (#1060。§6.5.6)。`code` は `max-events-exceeded` だけ |
| `checks` | 項目別: `structure`・`metadata` (`typingProofHash` と再カウント)・`root`・`chain` (sequence・時刻・previousHash・反復数・hash)・`posw` (`intermediateHash` の再計算)・`finalHash`・`content`・`checkpoints` (未署名 cp)・`signedCheckpoints`・`sessionAnchor`・`problemBinding`・`declarations` (申告の `mode`・`language` が証拠と合うか。typing-proof@1 だけが持ち、legacy は常に `not-applicable`。#914)。それぞれ `pass` / `fail` (`code` つき) / `not-checked` / `not-applicable` |
| `integrity` と `limitations` | 保証範囲。`integrity` は語彙だけ ADR-0020 / ADR-0031 と同じ (`proven` / `partial` / `failed`) で、`checks` だけから導く (下の写像の規則)。`unsupported` / `malformed` と、`notEvaluated` が付いた結果では `not-evaluated`。`limitations` は省略・欠落した検査と legacy の制限の code |
| `trust` | 鍵の信頼。`snapshot` は呼び出し側が渡した信頼の入力の識別 (`label` と、`{ checkpointKeys, checkpointKeyEnvironments, examAuthorityKeys }` を `deterministicStringify` した SHA-256 の `digest`)。`keys` は証拠に現れた鍵ごとの `role` (`checkpoint` / `session-token` / `exam-authority`)・`keyId`・`status`・`anchor` (ISO 8601 に正規化した証拠側の時刻)。鍵の環境が信頼の範囲の外なら `untrustedEnvironment` (その環境。エントリに環境が無ければ `unlabeled`) が付く (#987) |
| `acceptance` | 受理ポリシー (§6.3.1) の評価結果。`applied` に受理する仕様 `acceptedSpecs` (省略なら登録済みのすべて) が加わり、含まれない仕様の proof には違反 `spec-not-accepted` を先頭に足す (整合性は変えない。#914 / ADR-0053 §3) |
| `evaluation` | 評価時刻とモード (入力の写し) |
| `detail` | 仕様ごとの内訳。legacy は元の結果 (`FullVerificationResult` と `ExamBindingVerificationResult`)、typing-proof@1 は言語の履歴・署名 cp の被覆と密度・問題束縛の内訳 (`verifiedIds`・`starter`・`timeBox`)。どちらの形かは `support.spec` で決まる。**共通契約ではない** |

写像の規則:

- **走っていない検査は `pass` にも `fail` にもしない**。前段で止まった検査は `not-checked`: `verifyChain` が PoSW の不一致で止まれば `chain` は `not-checked`、連結の検査で止まれば `posw` は `not-checked`、どちらかで止まれば `finalHash` は `not-checked`、root が合わなければ `sessionAnchor` は `not-checked`。どこで止まったかは `FullVerificationResult.chainFailure` (`verifyChain` の `failure`) から取り、`errorMessage` の文字列は読まない
- fast は `posw: not-checked` と limitation `posw-not-recomputed` (`integrity: partial`)
- `checkpoints` は cp が無ければ `not-applicable`。`signedCheckpoints` は署名 cp が無ければ `not-applicable`。`sessionAnchor` は token が無ければ `not-applicable`、token の検証失敗は `rootAnchorFailure.code`、token と署名 cp の sessionId の不一致は `token-session-mismatch` で `fail`。exam の proof に token が同梱されていても root には使われないので `not-applicable` だが、`verifyProofFile` が sessionId を突き合わせて食い違えば `token-session-mismatch` で `fail`
- `problemBinding` は `exam` が無ければ `not-applicable`。exam なのに `examPackage` が渡されなければ `not-checked` と limitation `problem-package-not-provided`。渡されたら**入口が自分で** `parseExamPackageManifest` と `verifyExamBinding` を呼び、その合否を `verifyProofFile` の `examBindingVerified` に渡す (呼び出し側が「検証済み」と申告する口は無い)
- **信頼しない環境の鍵 (#987)**: `signedCheckpoints` と `sessionAnchor` は、検査をすべて通った後で鍵の環境を見る (§6.2 Layer 1 / Layer 6 と同じ順序)。`trust.checkpointKeyEnvironments` の外の環境の鍵なら、証拠が無いのと同じ `not-applicable` にする (署名 cp は 1 つでも範囲の外なら全部を数えない)。被覆・密度・post-hoc の照合・受理ポリシーも証拠が無いものとして評価する。legacy 1.2.0 と typing-proof@1 で同じ。未登録の鍵・壊れた署名・連鎖の切れ・期限切れは、環境に依らず `fail`
- `integrity` は `checks` **だけから**導く: どれかが `fail` なら `failed`、`fail` が無くどれかが `not-checked` なら `partial` (fast の PoSW、問題パッケージの無い exam の問題束縛など)、すべて `pass` か `not-applicable` なら `proven`。鍵を信頼できない失敗 (署名 cp・token・出題者鍵)、token の検証失敗、token と署名 cp の sessionId の不一致もすべて `failed` で、原因は各検査の `code` (`signed-checkpoint-key-untrusted`・`token-unknown-key`・`token-invalid`・`exam-authority-key-untrusted` など) と `trust.keys[].status` で分かる。`verifyProofFile` が `integrityValid: false` にする proof は必ずどれかの検査が `fail` になるので、この入口は legacy より甘くならない (`integrity !== 'failed'` ⇔ legacy の `integrityValid` が true かつ問題束縛が `fail` でない。`specIntegrity.test.ts` が固定する)
- 似た名前の別の値: ADR-0020 の `assurance.integrity` (`deriveAssurance`) は、署名 cp・token の失敗と sessionId の不一致を時刻アンカー層に数えて integrity に流さず、スクリーンショットの改ざんを含む。`FullVerificationResult.integrityValid` (§6.3.1) は問題束縛を含まない。`verifyProofBySpec` の `integrity` はどちらとも別の値で、互いに置き換えない
- 鍵の `status` は `trusted` / `trusted-revoked-after-anchor` / `unknown` / `revoked` / `expired` / `not-yet-valid` / `malformed-entry`。`checkRegistryKeyValidityAt` の verdict を `registryKeyTrustStatus` で写したもの (未登録は `unknown`) で、署名 cp・token・出題者鍵の検証結果に `keyStatus` として載る (自由文の `reason` は読まない)。署名が合わなかった署名 cp の鍵は判定に進んでいないので載せない。未登録の鍵の `keyId` は `^[A-Za-z0-9._-]{1,128}$` に合うときだけ載せる
- `acceptance` は `integrity` が `failed` か `not-evaluated` なら `evaluated: false` (`spec-not-accepted` も足さない)。それ以外は、legacy は `verifyProofFile` の `policy` をそのまま使い (こちらは token・署名 cp の失敗でも評価しない)、typing-proof@1 は上の材料で `evaluateAcceptancePolicy` を評価する。`policy.acceptedSpecs` は登録済みの仕様の id だけを受ける (それ以外は呼び出し側の誤りとして throw)
- 結果の形の版 `SPEC_RESULT_SCHEMA` は 4 (2 は #914 で `declarations`・`acceptedSpecs`・`spec-not-accepted`・`detail` の union を足した。3 は #987 で `trust.keys` に `untrustedEnvironment` を足し、`trust.snapshot.digest` の入力に信頼する環境の範囲を含めた。4 は #1060 で `notEvaluated` を足し、`supported` でも `not-evaluated` になりうるようにした)
- typing-proof@1 の check code: `fingerprint-mismatch` (`root` 軸)・`mode-mismatch`・`language-mismatch`・`language-history-invalid`・`exam-language-not-allowed` を足し、ほかは legacy と同じ語彙 (`root-mismatch`・`ChainFailureCode`・`final-hash-mismatch`・`typing-proof-hash-mismatch`・`event-metadata-mismatch`・`content-mismatch`・`checkpoint-mismatch`・`signed-checkpoint-invalid` / `-key-untrusted`・`token-*`・`exam-package-malformed`・`exam-authority-key-untrusted`・`exam-binding-invalid`) を使う

隠れた入力を持たない: 入口は時計 (`Date.now()`・`performance.now()`) もネットワーク (`fetch`) も使わず、`trust` (鍵の一覧と、信頼する環境の範囲 `checkpointKeyEnvironments`) と `evaluationTime` は必須 (欠ければ既定の registry や既定の範囲に落とさず throw)。同じ入力・信頼・方針・評価時刻なら同じ結果を返す。

#### 6.5.4. 検証器の不具合を直したとき

維持するのは仕様の意味で、過去の誤判定ではない (ADR-0053 §4)。legacy の検証器に不具合や脆弱性が見つかれば直す。直した結果として凍結 proof などの判定が変わるときは、変わる理由と、どの結果が変わるかを PR と本書の変更履歴に残す。凍結 fixture を作り直して判定を合わせることはしない (fixtures/frozen-proofs/README.md)。

#### 6.5.5. 公式の検証器での扱い (#933、#916 D1、#995)

verify-cli と verify (Web) は、proof の仕様を自分で見分けずに `verifyProofBySpec` に渡す (`@typedcode/verifier` 経由。#1123)。`unsupported` / `malformed` は検査を実施していない結果として拒否する (CLI は exit 1。§6.3 の「版の扱い」)。

- **信頼**: 鍵は registry (`CHECKPOINT_PUBLIC_KEYS`) を絞らずに渡し、時刻証拠に数える環境の範囲を `trustedCheckpointKeyEnvironments` で渡す (staging は `--allow-staging-keys` のときだけ入る。範囲の外の鍵の証拠は legacy と同じく「無い」扱いで、合否を落とさない。#987)。出題者鍵は `EXAM_AUTHORITY_KEYS`。評価時刻は実行時の時刻 (結果に写すだけ)。任意の鍵を信頼させるフラグ・環境変数は無い
- **結果の写し方**: legacy 1.2.0 の結果は `detail.legacyProof` (`verifyProofFile` の結果そのもの) を使う。新仕様は共通の結果を、既存の出力 (三層保証・`--result-json`・exit code) が読む `FullVerificationResult` と同じ形に写して、後半は legacy と同じコードを通す。**legacy より甘くしない**: 自由文を読まず `checks` の `status` / `code` だけから写し、問題束縛を除く `fail` が 1 つでもあれば整合性は落ち (`申告の language` の書き換えは `metadata`、`posw.iterations` の書き換えは `chain` に出る)、`valid` は整合性・問題束縛・受理ポリシーのすべてが通ったときだけ true。共通の結果に無い値 (`errorAt`・署名 cp の個別の結果) は作らない。post-hoc の照合 (`detail.signedCheckpoints.temporal`、§4.11) はそのまま写し、三層保証の Timeline は legacy と同じく `postHocSuspected` で決まる (#939)。署名 cp が検査を通ったのに `temporal` が無い結果だけは、照合していないものを「事後の一括署名ではない」と読ませないよう `anchored` に上げず `partial` で止める (安全網。試験の `exam-t0` は束縛の検証済みが条件なので影響しない)。verify (Web) も同じ規則で写す (#934)
- **問題パッケージ**: `--exam-package` は中身で形式を分ける (`kind` / `specVersion` を持てば `exam-package@1`、無ければ legacy の `.tcexam`)。新仕様の proof の束縛は `problemBinding` の 1 つの検査で、段ごとの合否は出さない。パッケージを渡したのに束縛しない組み合わせ (exam ブロックの無い proof・legacy の proof に `exam-package@1`・新仕様の proof に `.tcexam`) は失敗にする
- **出力**: `--- Details ---` に仕様と言語の切り替えの履歴 (チェーンの `languageSet` から導いた `[{sequence, language}]`)。`--result-json` の各要素に `spec` と `languageHistory` を足す (既存の項目は変えない。legacy の履歴は null)

#### 6.5.6. 中断とイベント数の上限 (#1060)

`verifyProofBySpec` の `context` は、中断の `signal` (`AbortSignal`) と作業量の上限 `limits` を任意で受ける。legacy 1.2.0 でも typing-proof@1 でも、full でも fast でも同じに働く。**どちらにも既定は無く**、渡さなければ結果も結果のキーも変わらない。公式の verify-cli と verify (Web) はまだ渡さない (#811)。

- **中断は検証の結果ではない**: 中断されたら `signal.reason` で reject し、結果 (`failed`・`unsupported` など) を返さない。その後は `onProgress` を呼ばない。始める前に中断済みなら、入力を読まずに reject する。最後の検査の途中で中断された場合も結果は返さない
- **効くまでの間隔**: イベント数か cp の数に比例する検査 (メタデータの再カウント・チェーンと PoSW・内容の再生・未署名 cp・署名 cp) は 1 件ごとに中断を見て、一定の仕事量ごとにイベントループの次の task へ譲る。そのため、Web Worker に届いた message やタイマーから呼んだ `abort()` も、PoSW の再計算の途中で効く。識別と構造の検査、問題パッケージの復号 (Argon2id) のように 1 件ずつ区切れない処理の間は、それが終わってから効く。譲るのは `signal` を渡されたときだけで、譲り方は結果に影響しない
- **`limits.maxEvents`**: `proof.events` の件数の上限 (0 以上の整数。負・NaN・非整数・数でない値は呼び出し側の誤りとして TypeError)。ちょうど上限なら検証する。1 件でも超えたら検証器を呼ばず、`integrity: 'not-evaluated'`・`notEvaluated: { code: 'max-events-exceeded' }`・全検査 `not-checked`・`acceptance.evaluated: false` を返す (`detail` は付かない)。`support` は識別の結果のまま `supported` で、失敗 (改ざん) とも未対応とも言わない。`unsupported` / `malformed` の入力は上限に関わらずそのまま返す
- 上限は識別と構造の検査の後で見る。入力の大きさ (ZIP・JSON のバイト数) の上限の代わりにはならない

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
| 偽の posw.iterations 数を申告 | Layer 2 fast/full 共通 (仕様の値が必須: legacy 1.2.0 は 10000、typing-proof@1 は 1000。食い違いは拒否) |
| signature を別 proof から流用 | Layer 6 (initialEventChainHash 不一致, chainHash 不一致) |
| envelope を並び替え/削除 | Layer 6 (`previousSignedCheckpointHash` 連鎖違反) |
| **sessionId 流用** で別人の checkpoint chain 末尾に自分の envelope を append | Layer 6 (`firstSeenAt` 不一致 → KV 由来の (sessionId, tabId) 単位の不変値で防御) |
| 全 envelope を proof 完成後にバッチで署名取得 (post-hoc) | Layer 6 (イベント時刻の進みがサーバ時刻の進みを max(60s, 1%) より超える → warning フラグ。#320) |
| Workers サーバを将来停止させた後に proof 改ざん | Layer 6 (公開鍵 registry が git 永続管理、envelope 同梱で完全オフライン検証可能) |
| **(試験)** T0 前に問題を読んで事前 solve | 封印 (Argon2id + 監督コード)。T0 まで復号不可 (消費期限つき; 配布窓は数分) |
| **(試験)** 配布と異なる別問題の解答にすり替え | §6.4 (packageHash 不一致 / 復号後 problemContentHash 不一致) |
| **(試験)** 改造クライアントで封印 starter と別の完成コードを `templateInjection` に入れる | §6.4 手順 5b (注入内容 ≠ 封印 starter → `starter.status='mismatch'`。#718) |
| **(試験)** 許可されない言語 (例: Python) に切り替えて解答・提出する | editor は言語の選択・変更・復元後の実行開始で止める。提出物は §6.4 手順 5c (`proof.language` ∉ 許可集合 → `language.status='not-allowed'`。#727)。`proof.language` は提出時の申告なので、途中で別言語を実行した履歴までは言えない。legacy 1.2.0 では `language` はハッシュにも署名にも入らないので、export 後に許可された値へ書き換えた proof もこの照合は通す。**typing-proof@1** (editor の既定。#937) では言語の決定と変更が `languageSet` でチェーンに入り、言語の履歴の全体を許可集合と照合する。申告の `language` の書き換えは `language-mismatch` で、途中で許可外の言語に切り替えて戻した履歴は `exam-language-not-allowed` で落ちる (#731) |
| **(試験)** T0 より前に開始したのに後に見せかける | §6.4 (root に `startToken` が焼かれる。T0 前は監督コードを知り得ないため root を作れない) |
| **(試験)** 過去回 / 他人の試験 proof を流用 | Layer 1 (fingerprint/nonce 不一致) + §6.4 (packageHash 不一致) |
| **(試験)** 出題者を詐称した偽問題パッケージ | §6.4 (`examAuthorityKeys` での署名検証に失敗) |

**多層性 (defense in depth)**: 一つのレイヤを攻撃者が突破しても、他レイヤが直交的に検出する。たとえば event の data 改ざんは Layer 2 の hash 不一致と Layer 4 の content 不一致と Layer 6 の chainHash 不一致の **3 経路で検出される**。

### 7.1. laundering 系 (advisory)

「外部で作ったコードを、打鍵だけで書いたように見せる」手製 proof への対策。ここでの検出は `isPureTyping=false` (advisory) にしかならず、`valid` は変えない。判定は `evaluatePureTyping` (`typingProof/structuralEdit.ts`) の 1 箇所が持つ。

| 攻撃シナリオ | 検出 |
|-----------|------|
| (#138) 手製 proof で内部ペーストの監査マーカー (data=AI コード) と同一 data の `insertParagraph` を並べ、自分のコードのコピペに偽装する | `SessionProvenanceLedger` が replay で再現した**セッション内在性**を要求する: (a) それ以前の `copyOperation` に完全一致し、かつその data がコピー時点の replay 文書の部分文字列、または (b) 適用前の replay 文書の部分文字列。マーカー自体は判定入力にしない (ADR-0020)。不成立なら複数行 bulk 挿入として `isPureTyping=false` |
| (#175) 挿入イベント無しで `contentSnapshot` により文書を丸ごと差し替える | replay 文書と乖離した snapshot を `divergentContentSnapshotEventIndexes` に記録し、台帳には取り込まない。1 件でもあれば `isPureTyping=false`。editor の正規 snapshot は常に replay と一致する no-op |
| (#139) minify した 1 行プログラムを `insertText` 1 イベントで投入する | 構造文字のみでない単一行 insertText は `MAX_BENIGN_SINGLE_LINE_INSERT_CHARS` を超えると benign から外れ、bulk 扱い |
| (#720) composition を経ずに、CJK を含む長い 1 行を 1 編集で直接挿入する (拡張機能の executeEdits など) | editor が composition に対応付かない複数文字・単一行の挿入を `insertReplacementText` と記録し (§4.1)、`MAX_BENIGN_SINGLE_LINE_INSERT_CHARS` を超えれば bulk 扱い・外部入力に数える。検証側の式は変えていない |
| (限界・誤検知方向) 別タブでコピーした内容を貼る正規操作 | 1 proof = 1 タブなので内部ペースト検証が成立せず bulk 扱い。`valid` は不変 |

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

  legacy の検証器 `verifyProofFile` は `proof.version` を見ない (版の識別は入口の registry が行い、1.2.0 と識別した proof だけが来る。#1034)。仕様別の入口 `verifyProofBySpec` (§6.5。公式 Web / CLI はこちらを使う) は版の完全一致で検証器を選び、legacy は `1.2.0` だけを legacy の検証器 (= `verifyProofFile`) で読み、新仕様は `typing-proof@1` だけを typing-proof@1 の検証器で読む。どちらの入口でも、1.2.0 の中の root の方式は版ではなくブロックの有無で分かれる: 1.1.0 で加わった `exam` と 1.2.0 で加わった `sessionStartToken` は、proof にあれば root の入力に加わる (`verifyInitialHashRoot`)。**上のどれにも入らないフィールドは、書き換えても `valid` が変わらない**: イベントの派生フィールド (`description` / `insertLength` / `selectedText` など。#328)、`version` (§6.5.1 の識別に使うだけ。対応していない版・不正形式にすれば拒否されるが、署名や hash には入らないので、名乗り替えを改ざんとしては検出しない)、`proof` ブロックの `totalEvents` / `startTime` / `endTime` / `signature`、トップレベルの `metadata` (`typingProofData.metadata` はハッシュ対象)、§5.3 で自己申告とした `rootAnchored` / `mode` / `filename` / `language`。このうち `language` は試験の許可言語の照合 (§6.4 手順 5c) が読むので、許可されない値にすれば束縛は落ちるが、許可された値への書き換えはこの照合では検出できない (照合は申告値を見るだけで、`language` はハッシュにも署名にも入らない。#731)。**typing-proof@1 の proof** (#914。仕様別の入口だけが読む) では、言語の決定・変更が `languageSet` としてチェーンに入り、検証器が申告の `language` を履歴の最後と照合する (書き換えると `declarations: language-mismatch` で落ちる)。`mode` は root の入力で、識別子 (`kind`・`specVersion`) はタグで root と最終 hash に束縛されるので、どれも書き換えれば落ちる。`fingerprint.components` は正準化 C の hash が root に入る `fingerprintHash` と照合されるので、1 項目の書き換えでも落ちる (`fingerprint-mismatch`。§4.11 / §6.5)。表示や判断にこれらを使うときは、検証済みの値から導き直す (分析器は `pickHashedEventFields` へ射影する。shared/AGENTS.md 不変条件 12)
  - テスト: fast で「どのイベントのどのハッシュ対象フィールドを 1 つ変えても拒否する」ことは `verification.property.test.ts` の `rejects a proof in which any one hashed field of any one event was changed` が生成した proof で固定する。正規の proof が full で通る正の対照は `frozenProofs.test.ts` (凍結 fixture)
- **流用検出**: 別の fingerprint / sessionId / initialEventChainHash 由来のデータ流用は決定的に検出される
- **時刻アンカリング (signed checkpoints 利用時)**: 各 envelope の `serverTimestamp` は「サーバが署名要求を受け取った時刻」を証明する → proof は最古の `serverTimestamp` 以降に存在していたことが証明される
- **長期検証可能性**: 公開鍵 registry が git で永続管理され verify-cli にバンドルされる → Cloudflare Workers が停止しても永続的に検証可能。**信頼アンカーは常に registry**。envelope 同梱の公開鍵は registry 一致の cross-check 用であって信頼の源ではない (未登録 keyId は埋め込み鍵があっても拒否)
- **(試験モード) 問題・T0 束縛**: `proof.exam` のある proof は、答案チェーンの root が「配布された問題 (`packageHash`) + 監督コード (`startToken`)」に焼かれている。出題者署名が破られない限り、別問題すり替え・T0 前開始・偽問題は §6.4 で決定的に検出される (root 束縛は package 無しでも検証可能)

### 8.2. 弱い保証 (Probabilistic / Heuristic)

- **`fast` モード**: PoSW の正しさは検証されない。fast が省くのは各イベントの `posw.intermediateHash` の再計算 (`verifyPoSW`) だけで、`posw.iterations` と仕様の反復数 (legacy は `POSW_ITERATIONS` = 10000、typing-proof@1 は `POSW_ITERATIONS_V1` = 1000) の照合とチェーン・最終ハッシュ・`typingProofHash`・内容再生・メタデータ・cp・署名 cp の検査は full と同じく行う (§6.1)。サンプリングや一部の区間だけを再計算する仕組みは無い (`audit` は未実装で full と同じ)。次の 2 つを区別する:
  - **既存の proof の PoSW の値だけを書き換える** (偽の `intermediateHash` に差し替える等): `posw` はイベントのハッシュ入力に入る (§4.3) ので、そのイベントの `event.hash` が合わなくなり、fast でも full でも拒否される (fast は `Hash mismatch`、full は先に PoSW の不一致で落ちる)。これは §8.1 の改ざん検出の一部
  - **PoSW を計算せずに、偽の値を含めて `event.hash` 以降・最終ハッシュ・`typingProofHash` を一貫させて作り直す**: fast は通す。fast が保証するのは「申告された PoSW の値が proof 全体と一貫している」ことまでで、**反復を実際に計算したかは確かめない**。full は PoSW を再計算するのでこの proof を拒否する (負の対照: `verificationRootAnchorAndPosw.test.ts` の `makes verifyProofFile fail in full mode on the same tampered chain, reporting the PoSW error and the event index`。同じ proof を fast が通すことも同じテストが確かめる)
  - この差は**表示にも現れなければならない** (#214)。fast で検証したとき、三層保証の整合性は `proven` ではなく `partial` (一部未検証) になり、verify は信頼バッジに warning issue (`posw`) を積んでタブも警告扱い、verify-cli は合否ヘッダ直下と `--- Assurance ---` に「PoSW を再計算していない」と明記する。**判定 (`verifyProofFile` の valid / exit code) は fast でも変えない** — fast は「速い改ざん検出」という正当な用途を持つ
- **`audit` モード** (未実装): 将来的に決定的サンプリング (verifier 提供 nonce で seed) で PoSW を一部検証する設計余地あり
- **post-hoc 検出** (#320): ハッシュ対象のイベント時刻とサーバ時刻を任意の 2 点で照合する (申告値の `clientTimestamp` は使わない)。
  回避するには、合成したイベント列のイベント時刻の幅に見合うだけのサーバ時間をかけて、イベント時刻の進みに遅れずに段階的に
  署名を取る必要がある (水増しできるのはセッション全体で `max(60s, スパンの 1%)` の 1 回分。root が検証済みなら token の
  `issuedAt` からの経過も照合するので、開始前に合成しておく分も効かない)。言い換えると、主張したイベント時刻と同じだけの実時間を
  サーバと通信しながら使う「ライブ台本セッション」は防げない (ADR-0016 の正直な天井)。正直な側の限界: 通信断の後に溜まった cp を
  60s を超えて遅れて署名したセッションは post-hoc 疑い (temporal `partial`) になり、スリープで `performance.now` が止まる環境では
  スリープを跨いだ区間で `sparse` が立ちうる (どちらも過小主張側)
- **タイピングパターン分析** (verify 側に別途実装): キーストロークの dwell/flight time から「人間っぽさ」を判定するが、これは UI 表示用の参考値で proof valid 判定には使われない
- **分析の材料の量** (`AnalysisReport.coverage`、#721): 分析シグナルが 0 件でも、「見て何も無かった」のか「見る材料が足りなかった」のかは分からない。`runAnalysis` は、ハッシュ対象だけに射影したイベント (§4.3) から材料の量を数えて `coverage` に載せる。**所見でも判定でもない中立の数値**で、signal・`analyzerStatus`・`reviewPriority`・`valid`・`isPureTyping` のどれも変えない。`coverage` の無いレポート (この項目より前の JSON) は「不明」と読み、「足りていた」と扱わない
  - **打鍵の試料** (`keystrokeSamples`): `keyUp` の有効な `dwellTime` の件数と、分析に要る `MIN_DWELL_SAMPLES` (30) 件。状態は `not-evaluated` (打鍵のイベントが無い、または試料はあるがイベントの総数が `minEventsRequired` (100) 未満で計算できない) / `insufficient` (30 件未満) / `sufficient`。「足りていて所見ゼロ」は、`sufficient` と、`typing-pattern` の `analyzerStatus` が `ok` で signal が無いことの組で分かる
  - **編集の根拠** (`editEvidence`): 挿入した文字数 (`insertedCharCount` の合計) を、記録の中で結び付けられた根拠ごとに分ける。`keystrokeChars` (直前の打鍵が出す文字・改行そのもの) / `editorAssistChars` (打鍵が起こした補完の確定・括弧の補助・字下げ) / `imeChars` (composition の inputType) / `recordedSeparatelyChars` (貼り付け・ドロップ・undo / redo・正規でない一括挿入など、別に記録や所見があるもの) / `unattributedChars` (どれにも対応が取れない。件数は `unattributedEdits`)。合計は `insertedChars` に一致する。打鍵は、keyDown から `KEYSTROKE_EDIT_WINDOW_MS` (1,000 ms) 以内の編集の根拠になり、1 回の打鍵が説明するのは、そのままの文字 1 回と、その前の補完・補助 1 回まで (押し続けたキーの繰り返しは認める)。合成打鍵 (`isTrusted === false`) は根拠にしない
  - **何が分かるか**: 120 文字以下の行と改行を別々の編集で流し込むと、1 件ずつは補完・Enter と同じ形なので `isPureTyping` は `true` のまま (`isBenignEditorInsert`)。打鍵の記録が無いので、流し込んだ量は `unattributedChars` に出る
  - **限界**: 打鍵と編集の対応は記録の順と時刻からの推定で、編集の出自の記録ではない。編集ごとに打鍵を挟む・遅延を入れて打鍵に合わせる投入や、OS が整合する打鍵を作る入力は、根拠がある側に入り、この数値では見分けられない。逆に、マウスでの補完の確定・検索置換のボタン・音声入力・支援技術は打鍵を伴わないので `unattributedChars` に入る (**不正を意味しない**)。補完・IME との正確な対応付けは次の版の記録 (#964) で扱う。値は実データで校正していない ([analysis-eval-protocol.md](analysis-eval-protocol.md))

### 8.3. 守れない性質 (Out of Scope)

- **リアルタイム不正の防止**: 攻撃者が録画中に自動入力スクリプトを走らせる、外部からテキストを inject する等は、正規システムを使う以上 proof は valid になる。これに対しては:
  - Turnstile 人間認証 (タブ作成時、エクスポート時)
  - 画面共有中のスクリーンショット (定期取得・離脱の直後と離脱中・編集画面に戻ったとき。間隔と上限は `ScreenCaptureService.ts` の `DEFAULT_OPTIONS` と `FocusCaptureLimiter.ts` の `DEFAULT_FOCUS_CAPTURE_LIMITS`)。写るのは共有した画面だけで、別の端末や共有の範囲の外は写らない。ブラウザが渡した最後のフレームを撮るので、離脱先の画面が写っているとは限らない
  - フォーカス変化 / ウィンドウサイズ変化の記録
  - タイピングパターン分析 (人間離れした規則性を warning 表示)
  - といった補助情報が proof に含まれるが、これらは proof valid 判定とは独立した「読み手の判断材料」である
- **個人同定**: fingerprint は環境同定であってユーザ個人を識別するものではない
- **コード品質保証**: タイピングしたという事実のみを証明する。書かれたコードが正しい/良いという保証は一切しない
- **(試験モード) 窓内・同一マシンの忠実な転写**: T0 以降に正規エディタで AI 出力を手で書き写す等は proof として valid になる。封印は「T0 までの数分」を守るだけで永続金庫ではない (短コードゆえ「絶対割れない」とは喧伝しない)。本人性も TypedCode は担わない (Moodle)。これらの残差は **proctor (唯一の真の air gap) + 後段の挙動分析** (別 ADR、pluggable) が担う

### 8.4. 鍵管理の前提

- 本仕様の安全性は **署名秘密鍵が漏洩しないこと** に依存する
- 漏洩発覚時の対処: `revokedAt` を設定して registry に残す。`serverTimestamp < revokedAt` の envelope は warning 付きで trust、`>=` は fail。配布済みの verify / verify-cli は再リリースまで旧 registry のまま
- registry の日時は手書きなので **parse 不能な entry は信頼しない** (fail-closed)。typo は `__tests__/registryFormat.test.ts` が CI で止める (厳密 ISO-8601 UTC・実在する日時・`revoked` なら `revokedAt` 必須)
- 鍵ローテーション: 新旧並走運用 (新鍵 validFrom = 旧鍵 validUntil)
- **鍵の環境 (#321)**: registry (`checkpointKeys/registry.ts`) の各エントリは `environment: 'production' | 'staging'` を必ず持つ (`registryFormat.test.ts` が強制)。localKeys.ts (gitignore 済み) の鍵は `checkpointKeys/index.ts` が `development` にする。staging の Worker は main への push ごとに自動デプロイされ、鍵の管理水準も本番より低いので、検証器は既定で `production` と `development` の鍵だけを時刻証拠 (token による root のアンカー・署名 cp) に数える。staging の鍵を数えるのは verify-cli の `--allow-staging-keys` と、`TYPEDCODE_TRUST_STAGING_KEYS=true` でビルドした verify (deploy.yml の staging と PR プレビューのビルド) だけ。範囲は shared の `trustedCheckpointKeyEnvironments` が決める。数えない証拠は「無い」扱いで、整合性・総合の `valid` は落とさない (§6.2 Layer 1 / Layer 6)。署名は全鍵で検証するので、署名の壊れた staging の証拠は従来どおり失敗。仕様別の入口 (`verifyProofBySpec`) は範囲を `trust.checkpointKeyEnvironments` で必ず受け取り、どの仕様の proof でも同じ扱いにする (§6.5.3。#987)。Worker は自分の署名鍵と同じ環境の鍵の token だけを受け付ける (§4.6 手順 2a)。`/api/checkpoint/public-keys` は各鍵の `environment` も返す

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
   - 出力された公開鍵 entry を `packages/shared/src/checkpointKeys/registry.ts` に append し、`environment` (`production` か `staging`) を書いて PR レビュー (§8.4)
   - 秘密鍵 JWK を `wrangler secret put CHECKPOINT_SIGNING_KEY_JWK`
   - keyId を `wrangler secret put CHECKPOINT_SIGNING_KEY_ID`
3. **デプロイ**: `npm run deploy:production -w @typedcode/workers` (staging は `deploy:staging`。通常は CI 経由。`deploy` 単体は誤実行防止でエラー終了する)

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
typedcode-verify exam.zip --exam-package p1.exam.json # 試験の束縛 (新仕様 exam-package@1。新仕様の proof に渡す)
typedcode-verify my-code.zip --result-json out.json  # 仕様 (`spec`)・言語の切り替えの履歴 (`languageHistory`) を含む結論
```

proof ごとに仕様を見分けるので、legacy 1.2.0 の proof と新仕様 `typing-proof@1` の proof (§4.11。`kind` と `specVersion` を持つ) を同じ実行で検証できる。新仕様の proof は §6.5.5 のとおり `verifyProofBySpec` で検証し、結果に仕様と言語の切り替えの履歴を出す。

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
| **event** | エディタ操作 1 つを表す最小単位。29 種類 |
| **chain hash** | event.hash。previousHash + eventData の SHA-256 |
| **PoSW** | Proof of Sequential Work。連続 SHA-256 反復で、反復数は仕様で決まる (typing-proof@1 = 1000、legacy 1.2.0 = 10000。§4.4) |
| **typing-proof@1 / legacy 1.2.0** | proof の仕様 (ADR-0053)。typing-proof@1 (§4.11) は識別子 (`kind`・`specVersion`) をドメイン分離のタグで root と最終 hash に束縛し、言語の履歴 (`languageSet`) をチェーンに載せる新仕様で、editor の新しいタブの既定 (#937 から)。legacy 1.2.0 (`version: "1.2.0"`) は従来の形式で、切り替えより前の editor のタブと復元したその続きが書く。検証器は proof ごとに仕様を見分ける (§6.5) |
| **exam-package@1 / legacy `.tcexam`** | 問題パッケージの仕様。exam-package@1 (§4.11) は作問画面の既定の出力 (#937 から) で、typing-proof@1 の試験の proof と組む。legacy の `.tcexam` (`formatVersion: 1`) は既定の editor が開かず、「作問画面で書き出し直す」と表示する (#916 の決定 3) |
| **languageSet** | typing-proof@1 のイベント。言語の決定と変更を記録し、検証器が言語の履歴を導く (§4.11 の「言語の記録」。#731) |
| **checkpoint** | 直前 cp から 100 event か 10 秒のいずれかが先に到達した時点で作られる「中間スナップショット」 |
| **signed checkpoint** | サーバが ECDSA-P256 で署名した checkpoint。temporal anchoring の本体 |
| **envelope** | SignedCheckpointEnvelope。署名済み payload + 署名 + keyId |
| **firstSeenAt** | サーバが (sessionId, tabId) を最初に見た時刻。KV 由来で、そのキーに対して不変 |
| **anchored** | proof に signed checkpoint が 1 つ以上含まれている状態 |
| **post-hoc batch signing** | proof 完成後に複数 envelope を短時間で一括取得する攻撃。イベント時刻 (`event.timestamp`) の進みがサーバ時刻の進みを `max(60s, 1%)` より超える 2 点があれば疑う (累積照合・検証済み token の `issuedAt` を基点に含む。#320) |
| **anchor density / sparse (ADR-0016)** | 署名 cp が主張イベント数/時間に対し十分密かを見る指標。`maxGapEvents>500` / `maxUnexplainedGapServerMs>50s` / `maxUnanchoredEventSpanMs>50s` で `sparse` (#320 で生のサーバ時刻ギャップから置き換え)。末尾 1 点アンカー (coverageRatio=1.0 でも疎) を検出。既定 warning、`requireAnchorDensity` で受理ポリシーの違反 `anchor-density-sparse` (§6.3.1) |
| **受理ポリシー / acceptance policy (ADR-0043)** | 整合性とは別に採点者が opt-in で足す受理要件 (`requireRootAnchor` / `requireAnchorDensity` / `requireSignedCheckpoints` / `requireTerminalAnchor`)。違反は `policy.violations` に code つきで出て `valid` だけを落とし、`integrityValid` は落とさない。整合性が落ちた proof では評価しない (`evaluated: false`)。§6.3.1 |
| **session start token / serverNonce (ADR-0017)** | session/start が Turnstile 後に発行する ECDSA 署名トークン。`serverNonce` を root (`SHA256(fp ‖ localNonce ‖ serverNonce)`) に焼き、開始時刻をサーバアンカーする。完全オフライン捏造を封じる。Turnstile ゲート + root アンカー + 人間ゲートを兼ね、HMAC attestation の作成経路を置換 |
| **rootAnchored (ADR-0017)** | proof の root が serverNonce トークンでアンカーされているか。`sessionStartToken` 同梱で true。false (旧 proof / オフライン劣化) は warning、`requireRootAnchor` で受理ポリシーの違反 `root-anchor-missing`。exam の免除は束縛検証合格 (`examBindingVerified`) が条件 (#131) |
| **isTrusted / 合成打鍵 (ADR-0018)** | keyDown/keyUp の `data.isTrusted===false` = JS dispatch (拡張/ページスクリプト) の合成打鍵。keystroke data 経由で hash chain に焼かれ改ざん耐性あり。`automationAnalyzer` が数えて advisory signal。**限界**: CDP/ハード注入は isTrusted=true で捕捉不可 (部分的) |
| **(試験) 試験モード** | URL パス `/exam` で入る anti-AI-cheating モード (ADR-0011 でモードを path 分岐化、旧 `?exam=1` sticky を置換)。選んだ問題パッケージの作業スペース `/w/exam/…` で解錠して受ける (ADR-0063)。封印問題 + 監督コード + チェーン根束縛。ADR-0006〜0011 |
| **モード (casual/class/assignment/exam)** | URL パスで確定する動作モード (ADR-0011/0046)。`/` `/casual` `/class` `/assignment` `/exam` と、配布物の作業スペース `/w/class/…` (方針から class か assignment。§4.8)・`/w/exam/…` (exam。§4.7)。能力 (スクショ/封印/フルスクリーン等) はモード (と `.tcclass` の方針) が、storage 名前空間は入口または作業スペースが決める (§5.1)。proof に自己申告 `mode` を記録 |
| **入口 / `/`** | `/` と `/casual` は練習 (casual) のエディタを直接開く (ADR-0046。学生にモードを選ばせない)。`/class` `/assignment` `/exam` は教員が配る直リンクの入口。macOS の Safe Exam Browser で開くときは、どの URL も前に `/seb` を付けられる (`/seb/casual` など。文書の COEP だけが違い、モードと保存領域は同じ。#1049 / ADR-0064)。それ以外のパスは not-found 画面 (入口へのリンクだけ。エディタは初期化せず chunk も読まない) に落とし、タイポ (`/exsm` 等) を黙って練習にしない。ADR-0015 の 4 モード比較カードと「続きから」バッジは撤去した |
| **(練習) 練習モード / `/casual`** | 素のエディタ・お試し/個人・最低保証 (ADR-0015。表示名「練習/Demo」、内部 id/ルートは `casual`)。利用規約モーダルなし (同意は入口で一度)・画面共有は既定オフでバナーからオプトイン。Turnstile `#0` は維持。proof 整合は不変 |
| **モード表示** | エディタ titlebar に現在のモード名を出すだけ (ADR-0046)。別モードへ移るメニューは持たない (ADR-0015 のドロップダウンを撤去)。他モードのセッションへは配られたリンクで戻る |
| **(授業) 授業モード / `.tcclass`** | URL パス `/class` で入る封印なしモード (ADR-0014)。平文問題ファイル `.tcclass` (`{schema:'tcclass/1', classId, allowed, policy?, bundle}`、暗号・署名なし。`policy` は教員が決める方針 = #645) を読み込み問題表示 + N タブ展開。tier ① 自己申告 (root 束縛なし)。fullscreen は受動記録 (要求バナーなし) |
| **(試験) 封印問題パッケージ / `.tcexam`** | 出題者が Argon2id + AES-256-GCM で封印し ECDSA-P256 署名した問題ファイル。Moodle で事前配布 |
| **(試験) 監督コード / `startToken`** | T0 に監督が解禁する 8 文字 Crockford Base32 (40bit)。封印を解錠しチェーン根に焼かれる |
| **(試験) packageHash** | manifest の canonical core (− `{signature, publicKeyJwk}`) の SHA-256。root と `proof.exam` に束縛 |
| **(試験) 出題者鍵 / `examAuthorityKeys`** | 問題パッケージ署名鍵のレジストリ。cp 署名鍵 (`checkpointKeys`) と別系統・同型 |
| **(試験) genesis** | 試験モードでチェーン根を確定する瞬間 = 監督コード入力 = T0 |

### 定数一覧

| 定数 | 値 | 場所 |
|------|-----|------|
| `POSW_ITERATIONS` | 10000 | `version.ts` (legacy 1.2.0 の PoSW 反復数) |
| `POSW_ITERATIONS_V1` | 1000 | `specs/typingProofV1/constants.ts` (新仕様 `typing-proof@1` の PoSW 反復数。種の SHA-256 を 1 回目に数える。ファイルから読まない。§4.11。ADR-0045 / #611) |
| `DEFAULT_MAX_EVENTS_PER_CHECKPOINT` | 100 | `CheckpointManager.ts` |
| `DEFAULT_MAX_CHECKPOINT_INTERVAL_MS` | 10_000 | `CheckpointManager.ts` |
| `SIGNED_CHECKPOINT_FORMAT_VERSION` | 1 | `version.ts` |
| `SESSION_TTL_SECONDS` | 2_592_000 (30日) | `workers/src/checkpoint.ts` (`SESSION_TOKEN_MAX_AGE_MS` から決まる) |
| `RECORD_PROPAGATION_LIMIT_MS` | 3_600_000 (1時間) | `editor/src/services/SignedCheckpointService.ts` (`SESSION_RECORD_MISSING` を、伝播の遅れでなく記録の消失とみなす境目) |
| `SESSION_TOKEN_MAX_AGE_MS` | 2_592_000_000 (30日) | `shared/src/sessionStartToken.ts` (sessionStartToken の最大有効期間。sign 経路 = `workers/src/checkpoint.ts` だけが検査し、超過は 401 `TOKEN_EXPIRED`。検証器は見ない。#227) |
| `SESSION_MAX_CHECKPOINTS` | 50000 / (sessionId, tabId) 単位。名前は `SESSION_` だが per-tab。error code `SESSION_LIMIT_EXCEEDED` と合わせて互換のため据え置き | `workers/src/checkpoint.ts` |
| `MAX_TABS_PER_SESSION` | 64 | `workers/src/checkpoint.ts` (ADR-0027) |
| `WORKERS_FETCH_TIMEOUT_MS` | 10_000 | `editor/src/config/timeouts.ts` (Workers への 1 回の fetch の上限。verify-captcha / session/start / checkpoint/sign。超過は既存の失敗経路 = retry・degraded fallback・署名の backoff 再試行に合流。#324) |
| `PRE_EXPORT_VERIFICATION_BUDGET_MS` | 15_000 | `editor/src/config/timeouts.ts` (best-effort モード = exam / class (assignment は casual と同じくブロックし、`.tcclass` の方針が上書きする) の export 前認証全体の予算。超過は失敗 attestation を記録して ZIP を出す。casual には適用しない。#324) |
| `TAB_CREATE_VERIFICATION_BUDGET_MS` | 15_000 (`PRE_EXPORT_VERIFICATION_BUDGET_MS` と同じ値) | `editor/src/config/timeouts.ts` (casual/class/assignment のタブ作成時の認証全体 = Turnstile + session/start の予算。超過したら表示中のチャレンジも閉じ、失敗 attestation を #0 に記録して非アンカーで開始する。後から届いた token は root に使わず署名専用に回す。#375) |
| `STORAGE_PROBE_BYTES` | 209_715_200 (200MB) | `editor/src/services/StorageCapacityProbe.ts` (起動時の空き容量の試験で、セッション DB とは別の IndexedDB `typedcode-storage-probe` に書いて消す量。授業 3 時間の典型 約 90MB の約 2 倍。書けなければ警告し、続行は選べる。dev ビルドに限り `VITE_STORAGE_PROBE_BYTES` で上書きできる。#626) |
| `STORAGE_PROBE_TIMEOUT_MS` | 10_000 | `editor/src/services/StorageCapacityProbe.ts` (上の試験の上限時間。超えたら書き込みを abort して判定せずに起動を続ける。#626) |
| `POST_HOC_TOLERANCE_MS` | 60_000 | `signedCheckpoints.ts` (post-hoc 照合の許容差の絶対値。署名の遅れ = fetch タイムアウト 10s + backoff 1+2+4+8+16s + PoSW 待ち。#320) |
| `POST_HOC_TOLERANCE_RATIO` | 0.01 | `signedCheckpoints.ts` (許容差の相対値。単調時計とサーバ時計の進み方の差 = NTP slew 最大 0.05% の 20 倍。#320) |
| `MAX_ANCHOR_GAP_EVENTS` | 500 | `signedCheckpoints.ts` (ADR-0016) |
| `MAX_ANCHOR_GAP_SERVER_MS` | 50_000 | `signedCheckpoints.ts` (イベント時刻で説明できないサーバ時刻の空白の上限。ADR-0016 / #320) |
| `MAX_UNANCHORED_EVENT_SPAN_MS` | 50_000 | `signedCheckpoints.ts` (署名で挟まれていないイベントの時刻の幅の上限。#320) |
| `PROOF_FORMAT_VERSION` | '1.2.0' | `version.ts` (1.1.0 = exam root 式 ADR-0006、1.2.0 = session アンカー ADR-0017。いずれも加算的で後方互換) |
| `SESSION_TOKEN_FORMAT_VERSION` | 1 | `version.ts` (セッション開始トークン payload, ADR-0017) |
| `SHORT_ABSENCE_MS` | 5_000 | `monitoringEvidence.ts` (監視証拠の要約で「短い離脱」に数える長さの上限。ちょうどは含まない。表示だけで判定には使わない。#724) |
| `ABSENCE_CAPTURE_GRACE_MS` | 5_000 | `monitoringEvidence.ts` (復帰の後、この時間までの撮影を、その離脱に付いた撮影に数える。#724) |
| `DEFAULT_FOCUS_CAPTURE_LIMITS` | 最小間隔 2_000 ms・1 分 12 枚 | `editor/src/services/FocusCaptureLimiter.ts` (離脱の直後・復帰時の撮影の上限。定期撮影・共有開始時・離脱中の繰り返しには掛けない。根拠の実測は packages/editor/docs/pitfalls/storage-and-lifecycle.md。#724) |
| `COHORT_MIN_N` | 5 | `analysis/cohort.ts` (コホート基準の小 N ガード, ADR-0025) |
| `ANALYZER_TIMEOUT_MS` | 10_000 | `analysis/orchestrator.ts` (分析器 1 つあたりの期限。超過は `analyzerStatus` に `timeout` として残し、後から解決しても結果は捨てる。同期の無限ループは止まらない。ADR-0009、#301) |
| `MIN_DWELL_SAMPLES` | 30 | `typingPattern/dwellSamples.ts` (打鍵の規則性を語るのに要る dwell の試料数。`typing-pattern` 分析器はこれ未満で所見を出さず、`AnalysisReport.coverage` は不足を `insufficient` として出す。§8.2 / #721) |
| `KEYSTROKE_EDIT_WINDOW_MS` | 1_000 | `analysis/coverage.ts` (keyDown から、その打鍵が起こした編集とみなす最大の間隔 (ms)。実ブラウザの記録は 5 ms 以内。判定には使わない。§8.2 / #721) |
| `STORAGE_FORMAT_VERSION` | 1 | `version.ts` |
| `EXAM_PACKAGE_FORMAT_VERSION` | 1 | `version.ts` (`.tcexam` の formatVersion。`parseExamPackageManifest` は一致しない値を拒否する。§6.4。#223) |
| `EXAM_PROOF_VERSION` | 1 | `version.ts` (`proof.exam.examProofVersion`。`verifyExamBinding` は一致しない値を束縛失敗にする。欠落は 1 とみなす。§6.4。#223) |
| `EXAM_ROOT_BINDING` | 'v1' | `version.ts` (単一問題, ADR-0006) |
| `EXAM_ROOT_BINDING_V2` | 'v2' | `version.ts` (N問バンドル, root に problemContentHash を連結, ADR-0012)。現行 editor は新規 exam を v2 で焼く |
| Argon2id params (試験) | memKiB=65536 / iterations=3 / parallelism=1 | `make-exam-package.mjs` 既定 (manifest に保持し出題者が調整可) |
| 監督コード | 8 文字 Crockford Base32 (`I L O U` 除外, 40 bit) | ADR-0006 |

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

| Date | Phase | 概要 |
|------|-------|------|
| 2026-05-XX (PR #60) | hardening | 初期ハッシュ root バインド強化、content replay 必須化、PoSW iterations 強制、metadata 再計算、sampled 検証の単独成功不許可 |
| 2026-05-28 | Phase 1+1.5+6 | shared 型、ECDSA-P256 検証、公開鍵 registry、テスト |
| 2026-05-28 | Phase 2 | fast/audit/full モード + skipPosw を verifier に結線 |
| 2026-05-28 | Phase 3 | Workers `/api/checkpoint/sign` + `/api/checkpoint/public-keys` + KV |
| 2026-05-28 | Phase 4 | Editor の SignedCheckpointService + TabManager 配線 |
| 2026-05-28 | Phase 5 | 検証 UI (Anchoring カード、モードセレクタ) |
| 2026-05-29 | follow-up | fetch bind / dropdown UI / localKeys split |
| 2026-06-07 | 試験モード (ADR-0006, PR1–4) | 封印問題パッケージ (`.tcexam`, Argon2id + AES-256-GCM + ECDSA-P256) + 監督コードによるチェーン根束縛。`PROOF_FORMAT_VERSION` 1.0.0→1.1.0、`proof.exam` ブロック、`examOpened` イベント、`examAuthorityKeys` レジストリ、`verifyExamBinding` を verify-cli / verify(web) に配線。本仕様に「試験モード」(§4.7) + 検証 (§6.4) を反映 |
| 2026-06-09 | 授業モード (ADR-0014) | 平文 `.tcclass` (`tcclass/1`、暗号・署名なし) で問題を配布し `/class` で表示 + N タブ展開 (tier ① 自己申告、root 束縛なし)。受動的 fullscreen 記録 (要求バナーなし)。`/author` に未封印 `.tcclass` 生成を追加。proof 互換 (`PROOF_FORMAT_VERSION` 据え置き)。本仕様に「授業モード」(§4.8) を反映 |
| 2026-06-09 | 導線整理 (ADR-0015) | ルート `/` をモード選択ランディングに (`/casual` を明示ルート化、未知パスも入口へ → 黙 casual 事故を解消)。**4モードの比較カード** + 進行中セッションバッジ (`SessionDetector`) + **エディタ内モード切替ピル** (`ModeSwitcher`)。casual は利用規約モーダルなし + 画面共有オプトイン (既定オフ)、Turnstile `#0` 維持、表示名を「練習/Demo」に (id/ルートは不変)。`resolveRoute` / 能力 `promptScreenShareAtStart` を追加。proof 整合は不変 |
| 2026-06-12 | アンカー密度 (ADR-0016, Phase 7-B) | 署名 cp の **アンカー密度**を検証器のメトリクス化 (`SignedCheckpointsVerificationResult.density`)。`maxGapEvents` / `maxGapServerMs` / `firstAnchorLatency*` を計量し、保守的閾値 (cadence×5) 超で `sparse`。末尾 1 点アンカー (coverageRatio=1.0 でも偽造可) を検出。既定 warning、verify-cli `--require-anchor-density` で strict-fail。**非破壊** (proof フォーマット不変)。§6.2/§6.3/§10 を反映 |
| 2026-06-12 | root サーバアンカー (ADR-0017, Phase 7-A) | **`PROOF_FORMAT_VERSION` 1.1.0→1.2.0** (MIN_SUPPORTED 1.0.0 据置・後方互換)。session/start (Turnstile→ECDSA トークン) で casual/class の root を `SHA256(fp ‖ localNonce ‖ serverNonce)` にサーバアンカーし、完全オフライン捏造を封じる。proof に `sessionStartToken` + `rootAnchored` を加算。検証器は registry-only でトークン検証→serverNonce 込み root 再計算→token↔cp sessionId 突合。フォールバック (b): 不達なら `rootAnchored:false` で継続 (warning)。`requireRootAnchor` で strict-fail (exam 除外)。HMAC attestation の作成経路を session/start に統合。§4/§6.2/§6.3/§10 を反映 |
| 2026-06-12 | isTrusted 捕捉 (ADR-0018, Phase 7-C) | keyDown/keyUp の `KeystrokeDynamicsData.isTrusted` に**合成打鍵 (`!e.isTrusted`) のときだけ** `false` を載せる (keystroke data 経由で hash 済・**加算的**・honest 打鍵はバイト一致で hash 不変)。`automationAnalyzer` が untrusted 打鍵数を数えて advisory signal。**限界**: CDP/ハード注入は isTrusted=true で捕捉不可 (部分的)。§10 を反映 |
| 2026-06-12 | editor-assist 宣言 (ADR-0019, Phase 8-W0) | `environmentProbe` に **`editorAssist` 宣言** (`editor-assist/1`) を加算的に追加。Monaco の**解決済み**支援オプション (quickSuggestions / inlineSuggest / snippet / 括弧自動閉じ 等 13 項目) を起動時に正規化して焼き、「どの支援が有効な環境での記録か」をセッション間で比較可能にする。記録のみでポリシー判断はしない (別 ADR)。取得不可は null (graceful absence)。proof フォーマット非破壊・新イベント型なし。§4.1 を反映 |
| 2026-06-12 | 分析層の配線 (ADR-0009, Phase 8-W1) | shared の分析フレームワーク (`runAnalysis`) を **verify(web) と verify-cli の両方に配線**。verify は verificationWorker が検証後に実行し `AnalysisReportCard` で表示、**evidence (event index) クリックでシークバーの当該イベントへジャンプ**。CLI は evidence 表示 + `--analysis-json` (評価ハーネスの機械可読入口) を追加。すべて advisory で valid / exit code には不反映 (直交性維持)。proof フォーマット不変 |
| 2026-06-12 | 三層保証語彙 (ADR-0020, Phase 8-W2) | 保証を **整合性 (proven/failed) × 時刻アンカー (anchored/partial/unanchored/exam-t0) × 著述性 (常に advisory)** の三層として shared `deriveAssurance` で**実証拠のみから機械導出** (自己申告 `mode` 不使用 = ADR-0011 §6 消化)。verify は結果最上部にバッジ列 (+ mode 参考表示)、CLI は `--- Assurance ---` を出力。§1 の主張文言を三層に精密化 (overclaim 是正)。判定 (`verifyProofFile` の valid) は不変・proof フォーマット不変 |
| 2026-06-12 | プロセス要約 (Phase 8-W3 A/B) | shared `summarizeProcess` がイベント列から制作過程の**中立な要約** (挿入/削除・実行・編集停止・focus 喪失・外部入力 + 見どころの event index) を決定的に抽出。verify は `ProcessSummaryCard` (見どころ→シークバージャンプ)、CLI は `--- Process summary ---`。**再生強化 (W3-C)**: シークバーに再生モード (= 等間隔 / ×1 ×10 ×60 実時間比例) と**見どころマーカー** (moments をトラック上に色分け表示・クリックでシーク) を追加。中立な記述であって疑い指標ではない (疑いは ADR-0009 分析層)。proof 非焼込・フォーマット不変 |
| 2026-06-12 | 実行結果の捕捉 (ADR-0021) | `codeExecution` を **start / result の 2 イベント**に拡張 (新イベント型なし・加算的・旧 proof 互換)。result の outcome/exitCode/elapsedMs から `summarizeProcess` が **初の失敗実行 / 失敗からの初成功** (デバッグサイクル) を見どころ抽出。出力テキストは記録しない。§4.1 を反映 |
| 2026-06-12 | セルフレビュー (ADR-0022, Phase 8-W4A) | export 直前に**提出前セルフレビュー** (自分の ProcessSummary = 採点者と同じ要約 + 任意の振り返り)。ノートは新イベント型 **`reflectionNote`** としてチェーンに焼かれ改ざん検出つき。能力 `selfReview` (casual/class/assignment=on, **exam=off**)。検証経路は未知イベント型を拒否しないことを確認済みで `PROOF_FORMAT_VERSION` 1.2.0 据え置き。verify 要約カード/CLI に「本人の振り返り」を表示。§4.1 を反映 |
| 2026-06-12 | 分析器の実証評価 (ADR-0009, Phase 8-W5) | アナライザを `severity: 'review'` に昇格してよいかを**ラベル付きコーパスの実測で判断する評価ハーネス**。shared 純粋関数 `evaluateAnalysis` (`analysis/eval.ts`) が overall + 各 dimension の混同行列・閾値スイープ (precision/recall/F1/**FPR**)・FPR 上限下の推奨閾値、および headline の **genuineSignalRate** (本物が誤って signal を出す率) を算出。`analysisEvalCorpus.test.ts` が合成ラベル付きコーパス生成 (`GEN_FIXTURES=1`) と実データ評価 (`EVAL_CORPUS=<dir>`) を提供。**運用ゲート: 実測で FPR が許容内と示されるまで heuristic アナライザ (transcription-topology / focus-burst) を `review` に昇格させない** (現状 notice 据え置き)。収集プロトコル・同意・昇格基準は docs/analysis-eval-protocol.md。proof フォーマット不変・分析は advisory のまま (直交性維持) |
| 2026-06-12 | 分析プラットフォーム方針 (ADR-0023) | **TypedCode は判定器ではない**ことを明文化: 我々はデータ収集も閾値の焼き込みもせず、採点者/研究者が**自分のデータと自分の分析器**で判断できる**基盤**を提供 (ADR-0009/0020 の advisory 原則を製品方針へ昇華)。`Analyzer` 契約 (`AnalysisInput`=検証済み proof 全イベント列+fingerprint+`FullVerificationResult` / 返り `AnalysisSignal[]`) を**安定 public API** と位置づけ。verify-cli に **`--analyzer <module>` (反復可) / `--no-default-analyzers`** を追加し外部 ES モジュールの Analyzer を `runAnalysis` に差込み可能に (読込 I/O は CLI・分析ロジックは外部、`loadExternalAnalyzers` が契約検証+重複id拒否)。既定分析器は advisory プレースホルダ据え置き。W5 ハーネス/プロトコルを「各自がデータで検証する道具」に再フレーム。advisory のまま exit code 非干渉・proof フォーマット不変 |
| 2026-06-12 | データ最小化ティア (ADR-0024, 設計のみ) | 整合性検証は**全イベント必須** (チェーンが全打鍵を束ね redact 不可) だが、その全イベント列はソース全文・打鍵動態・fingerprint を含む。最小化は **proof の改変ではなく目的別の派生ティア**で行うと確定: **Tier F** (full proof = 全イベント+content+fingerprint、整合性検証/ソース採点/完全リプレイ、信頼された相手のみ) / **Tier A** (content-free = `ProcessSummary`+`AnalysisReport`+`AssuranceResult`、分析/研究/コホート) / **Tier S** (集計サマリ)。不変条件: 最小化は整合性アーティファクトを弱めない・同梱分析はソース平文なしで導出可能 (ソース依存分析は採点者 private)・fingerprint は Tier F 限定・派生ビューは単独で整合性検証不能と明記 (overclaim 防止)。検証可能な選択的開示 (content コミットメント) は将来 ADR。実装 (Tier A エクスポート) は follow-up。コード変更なし |
| 2026-06-12 | コホート基準 (ADR-0025, 設計のみ) | 1 件の過程要約は単独で読めない (「45分は速い?」はコホート分布に対してしか意味を持たない) → 採点者向けに **content-free なコホート基準**を定義。**我々は norms を配らない** (ADR-0023): 採点者が自分の Tier A 群 (ADR-0024) から計算する。Baseline = メトリクスごとの頑健統計 (中央値/IQR/n) + 各分析次元の base rate、**個票は保持しない**。Position = 提出物が各分布のどこか (percentile/IQR位置) を **advisory な triage** で提示。不変条件: **外れ値 ≠ 違反** (valid/exit code 非反映)・content-free で集約のみ (コホート内プライバシー)・記述的であって規範でない (IME/支援技術/速度の多様性は正当な外れ値・★6b と併読)・頑健統計+小N ガード+代表性の明示 (overclaim 防止)。実装 (`computeCohortBaseline`/`positionInCohort` 純関数・表示) は follow-up。コード変更なし |
| 2026-06-12 | 支援技術・IME 配慮ポリシー (★6b, docs のみ) | 分析・コホート基準が IME/支援技術の利用者を不当に不利にしないための運用方針 (`docs/accessibility-accommodation-policy.md`)。決定: ①支援技術/IME を自動的に不利に扱わない ②障害情報を収集しない・AT を自動検出して疑わない (配慮は教員が TypedCode 外で手配) ③捕捉層の実挙動を正直に開示。**正直な開示**: IME 合成 (`insertCompositionText` 等) は許可リストで `isPureTyping` を false にしない (リスクは分析層のみ)。一方 **`insertReplacementText` は禁止リストにあり、ディクテーション/自動修正/単語予測がこれを使うと `isPureTyping=false` になりうる** → `isPureTyping=false` はペースト不正とは限らず支援入力でもありえ、捕捉層は区別不能 (原理的曖昧性・検出で塞げない)。よって機械的にクロと読ませない。既知の偽陽性モード早見表 + 試験モードとの緊張 (運用で配慮手配) + 非目標 (`insertReplacementText` を AT 理由で緩めない = ペースト回避の穴)。ADR-0005/0009/0023/0025 と相互参照。コード変更なし |
| 2026-06-12 | Tier A エクスポート (ADR-0024 実装) | shared に **content-free な Tier A バンドル** `AnalysisBundle` (`analysis-bundle/1`) + `buildAnalysisBundle` を追加。`{ integrityValid, processSummary, analysis, assurance }` のみで **events / ソース / fingerprint を含まない** 派生ビュー。verify-cli `--analysis-bundle <out.json>` で全 proof 分を `{filename, ...bundle}` として出力 (コホート基準 ADR-0025 の入力フォーマット)。組み立ては shared 委譲・CLI は content-free な派生物を渡すだけ。バンドルは単独で整合性検証できない (Tier F で別途) ことを `integrityValid` の意味として明記。advisory・exit code 非干渉・proof フォーマット不変 |
| 2026-06-12 | コホート基準の実装 (ADR-0025 実装) | shared 純粋関数 `computeCohortBaseline(bundles)` / `positionInCohort(bundle, baseline)`。Tier A `AnalysisBundle[]` を入力に、メトリクス (durationMs/deletionRatio/pauseCount/reviewPriority 等 13 種) ごとの**頑健分布** (中央値/IQR/min/max/n) + 各次元の base rate (notable signal を出したバンドル割合) を算出。`CohortBaseline` は**集約のみ・個票非保持** (コホート内プライバシー)。`positionInCohort` は提出物の midrank percentile + IQR 単位の箱外距離を返す (五数要約からの近似 = 個票非保持の代償と明記)。`COHORT_MIN_N`=5 未満は `sufficient:false` で警告 (小N ガード)。**すべて advisory な triage で外れ値≠違反・valid/exit code 非干渉**。表示/CLI 面は follow-up。proof フォーマット不変 |
| 2026-06-13 | 打鍵動態を分析層へ統合 (ADR-0009 follow-up) | 旧 `TypingPatternCard` (verify の human/uncertain/suspicious 判定スコアゲージ) を廃止し、shared の新 `typingPatternAnalyzer` が `TypingPatternAnalyzer` の所見を **`keystroke-content-consistency` 次元の advisory signal** として `runAnalysis` (defaultAnalyzers) に折り込む。判定ゲージは持ち込まず issue ベースの手掛かりのみ (ADR-0023 非判定)。issue→signal の severity は **critical でも `notice` 止まり** (W5 ゲート: heuristic を review に上げない)。**打鍵動態サンプル (dwell) < 30 の proof では黙る** (★6b: ペースト主体/低打鍵を誤検知しないガード)。verify は ResultPanel のミニゲージ + TypingPatternCard + ResultDataService の個別呼び出し + index.html/CSS を撤去し AnalysisReportCard へ一本化。analyzer 単体テスト 3 件。proof フォーマット不変・valid 非干渉 |
| 2026-07-02 | sign の sessionStartToken 前提化 (#136, ADR-0027) | `/api/checkpoint/sign` はスキーマ検証直後・KV read より前に `sessionStartToken` を ECDSA 検証し、`token.payload.sessionId === input.sessionId` を要求する (`TOKEN_REQUIRED` / `TOKEN_INVALID` / `TOKEN_SESSION_MISMATCH` = 401)。tabId 連打には per-session のタブ台帳 (`MAX_TABS_PER_SESSION`) で蓋。§4.6 を反映 |
| 2026-08-05 | fast モードの overclaim 是正 (#214) | `fast` は PoSW の反復再計算をスキップする (§8.2) のに、web も CLI も決定的保証の語彙 (「検証成功 / 整合性: 証明済み」「Verification PASSED / Integrity: PROVEN」) で結果を出していた。`IntegrityLevel` に **`partial`** を追加し、`AssuranceInput.poswSkipped` (必須) から fast を `proven` に上げないよう `deriveAssurance` を変更 (temporal / provenance の意味は不変)。verify は整合性チップを warning 表示 + `TrustCalculator` に `posw` warning + タブ status も警告、verify-cli はヘッダ直下と Assurance に注記。**判定 (`verifyProofFile` の valid / exit code) と proof フォーマットは不変** — 表示の正直化であって fast を fail させる変更ではない。web↔CLI の一致は `webCliParity.test.ts` に fast/full の観点を追加して固定 |
| 2026-08-16 | exam time-box を advisory に (#220 / #272) | `verifyExamBinding` の `withinWindow=false` を総合 `valid` に合流させない (ADR-0013 に実装を合わせた)。§6.4 手順 6 を反映 |
| 2026-08-23 | 展開 DoS の実バイト予算 (#234 / #274) | ZIP 展開を、ヘッダの申告サイズでなく展開中に実際に出たバイト数 (`MAX_ZIP_TOTAL_UNCOMPRESSED`、エントリ数は `MAX_ZIP_ENTRIES`) で打ち切る (`fileProcessing/zipBudget.ts`)。proof フォーマット・検証判定は不変。本仕様の本文に記述の変更は無い |
| 2026-08-23 | package 指定時は exam ブロック無し proof も invalid (#218 / #275) | `--exam-package` (verify-cli) / 問題パッケージ読込 (verify Web) を指定したのに proof に `exam` ブロックが無い場合も束縛検証にかけ、invalid とする。§6.4 の配線を反映 |
| 2026-08-23 | registry 日時の fail-closed (#233 / #276) | registry entry の `validFrom` / `validUntil` / `revokedAt` が parse 不能な鍵を信頼しない (entry 単位)。§6.2 Layer 6 / §8.4 / §9.4 を反映 |
| 2026-10-21 | 棚卸し 9 件の実装 (#267 ほか / #318) | 検証側の PoSW 反復を `@noble/hashes` の同期 SHA-256 に変更 (#267)。タブ台帳を `tabs:{sessionId}` に分離し ID の文字種を `[A-Za-z0-9._-]` に制限 (#297)。§4.6 / §6.1 を反映し、§5.4 (マルチファイル形式) を削除 (#318) |
| 2026-11-01 | exam 識別子の照合 (#273 / #363) | `.tcexam` を渡したとき、proof 側の `examId` / `variant` (v1 は `problemId` も) を署名済み manifest と照合し、不一致なら束縛失敗とする。§6.4 手順 5 を反映 |
| 2026-11-01 | spec 同期 (#231) | 実装との乖離を是正: §3 に e2e、§4.4 の並列化記述、§4.6 / §7 / 用語集の per-(sessionId, tabId)、§5.1 の localStorage、§5.2 の ZIP 構成、§5.3 の欠落フィールド、§6.2 Layer 4 の internalPaste スキップ、§7.1 laundering 系 (#138 / #175 / #139)、§9.4 を registry ビルド時同梱の事実に修正 |
| 2026-11-02 | proof.json を整形しない仕様の明記と `__proto__` ガード (#417 / #341 v2) | §5.3 に「proof.json は整形 (キー順の変更・再シリアライズ) をせずに渡す」を明記し、`typingProofHash` 不一致の失敗メッセージにも整形が原因になりうる旨を添えた。構造検証 `verifyEventArrayStructure` が events 内の own property `__proto__` を invalid にする (`deterministicStringify` が落とすため足してもハッシュが変わらない malleability の封じ込め)。`PROOF_FORMAT_VERSION` 据え置き・proof 形式不変 |
| 2026-11-03 | sessionStartToken の最大有効期間 (#227) | `/api/checkpoint/sign` は `issuedAt` から `SESSION_TOKEN_MAX_AGE_MS` (30 日) を超えた token を 401 `TOKEN_EXPIRED` で拒否する (KV read より前)。検査は sign 経路だけで、検証器は age を見ない。§4.6 手順 2b と定数表を反映 |
| 2026-11-03 | テンプレートで入った文字数を分析層の advisory signal に (#416) | shared に `templateInjectionAnalyzer` (`template-injection`) を足した。`templateInjection` の `data.content.length` の合計 (テンプレートで入った文字数) と、`contentChange` の `insertedCharCount` の合計 (打った文字数) を `summaryParams` (`template` / `typed`) に載せる 1 件の signal を、テンプレート注入があるときだけ出す。`data.contentLength` は自己申告なので数えない。dimension は既存の `transcription-topology`、severity は `info` 固定で、`reviewPriority` と `notableSignals` は変えない (exam / class の正規 proof はすべて starter の templateInjection を持つため、notice にすると全員が上がる。量への閾値も置かない = ADR-0023)。`isPureTyping` の定義・検証結果・exit code・proof フォーマットは不変。verify の分析カード (`analysis.summary.templateInjection`、ja / en) と verify-cli の advisory 欄に出る |
| 2026-11-04 | 未署名の末尾と sessionId 不一致を temporal から外す (#295) | `deriveTemporal` は最後の署名 cp が最終イベントまで届いているかを見ておらず、先頭 1 イベントだけ署名して残りを書き足した proof が `anchored` になった。token と署名 cp の sessionId 不一致も `AssuranceInput` に入らず `anchored` だった。署名 cp の `coverage` に `unsignedTailEvents` / `terminalAnchored` を足し、`AssuranceInput` に必須の `signedCheckpoints.terminal` と `sessionTokenMismatch` を足して、`anchored` の条件に加えた (§6.2 Layer 6 / §6.3)。verify-cli と verify (Web) は最終署名の位置と未署名の末尾の件数を出す。**判定 (`verifyProofFile` の valid / exit code) と proof フォーマットは不変** |
| 2026-11-04 | 検証できない sessionStartToken を改ざんにしない (#329) | token の未登録 keyId・署名不正・`fingerprintHash` の不一致で `verifyInitialHashRoot` が `valid:false` を返し、`metadataValid=false` → integrity `failed` になっていた (古い registry の検証器で正直な proof が「改ざん」と出る)。root が `serverNonce` 込みの式で合えば root を有効のまま `rootAnchored=false` とし、理由を `rootAnchorFailure` で返して総合の `valid` だけを落とす (§6.2 Layer 1 / §6.3)。`serverNonce` を書き換えて root が合わない proof は従来どおり改ざん。**proof フォーマットは不変** |
| 2026-11-04 | JS / TS 実行の隔離 (ADR-0041, #290) | ユーザーの JS / TS を opaque origin の sandbox iframe (`allow-scripts` だけ) の中の Blob Worker で実行し、停止・タイムアウト (30 秒)・出力予算 (1,000,000 文字) の超過は iframe ごと除去して終わらせる。`codeExecution` の result の outcome に **`timeout`** を足した (加算的・`PROOF_FORMAT_VERSION` 据え置き)。`summarizeProcess` は timeout を失敗に数える。§4.1 を反映 |
| 2026-11-05 | 集計用 Tier S バンドル (ADR-0024 Amendment, #304) | shared に `toAggregateBundle` (`aggregate-bundle/1`) を足した。Tier A から数値とカテゴリだけを allowlist で 1 項目ずつ書き出し、`reflectionNotes`・分析器の `summary` / `summaryParams` / `evidence`・`analyzerId`・event index・ファイル名と、型に無い余分なフィールドを出さない (未知の列挙値は `other`、非有限数は `null`)。verify-cli `--aggregate-bundle <out.json>` で全 proof 分を出す (`filename` なし)。Tier A / Tier S の各要素に固定文言 `notice` (派生ビューで単独では検証できない) を足した (Tier A は追記のみで `analysis-bundle/1` 据え置き)。`computeCohortBaseline` / `positionInCohort` の入力を数値とカテゴリだけの `CohortBundleInput` に緩めた (計算は不変)。Tier A は授業内レビュー用で学外へ共有しないことを README に開示 (ファイル名は外さない)。proof フォーマット不変 |
| 2026-11-04 | 分析器の失敗・期限切れ・不正な出力を「手掛かりなし」と区別 (#301) | `AnalysisReport` に `analyzerStatus` (分析器ごとの `ok` / `failed` / `timeout` / `invalid-output`) を足した (`analyzerVersions` は互換のため残す。`analysis-bundle/1` は据え置き)。`runAnalysis` は分析器ごとに `ANALYZER_TIMEOUT_MS` (10 秒) の期限を付け、契約に合わない signal を捨てて `reviewPriority` に寄与させない。ok の分析器が 0 なら三層保証の著述性は「分析未実行」(null)。verify-cli は `Analysis unavailable: <id> (<status>)` 行、verify (Web) は分析カードの「分析不能」バッジ・注記で出す。検証結果 (`valid` / integrity) は変えない |
| 2026-11-05 | post-hoc と密度をイベント時刻 × サーバ時刻で測る (#320) | post-hoc は申告値の `clientTimestamp` の幅とサーバ時刻の幅の比で判定しており、`clientTimestamp` を署名時刻どおりに名乗った事後一括署名が `anchored` になった。ハッシュ対象のイベント時刻とサーバ時刻を任意の 2 点で照合し (許容差 `max(60s, 1%)`、検証済み token の `issuedAt` を基点に含む)、`temporal` に `eventSpanMs` / `maxEventLeadMs` を足した。密度の `sparse` は生のサーバ時刻ギャップをやめ、説明できない空白 (`maxUnexplainedGapServerMs`) と署名で挟まれていないイベント時刻の幅 (`maxUnanchoredEventSpanMs`) で見る (正直な無操作では立たない)。60s を超えて遅れて署名された正直な proof は temporal が `anchored` から `partial` に下がる。§6.2 Layer 6 / §7 / §8 / §10 を反映。**判定 (`verifyProofFile` の valid / exit code) と proof フォーマットは不変** |
| 2026-11-05 | fingerprint の収集を用途のあるコンポーネントに絞る (ADR-0044, #242) | `collectComponents` から `canvas` (描画結果の data URL) と `fonts` (フォント一覧) を外し、`webgl` を `unmaskedVendor` / `unmaskedRenderer` の 2 値にした (13 キー)。読むコードは `automationAnalyzer` の `webgl.unmaskedRenderer` だけで、root・流用検出・token 束縛は hash の等値比較で足りる。検証器は proof 同梱の components を再ハッシュするだけなので旧 proof (17 キー) はそのまま valid。`FingerprintComponents` は `canvas` / `fonts` を optional にし、新しく集める形は `CollectedFingerprintComponents`。proof 形式の番号は変えない |
| 2026-11-05 | PoSW の反復数の見直し (ADR-0045, #241) | 記録側のベンチ (`npm run bench:posw`) で、CPU 4 倍相当では処理が入力に追いつかないことを測り、反復数を 10000 から 1000 に下げると決めた (実装は #611。それまでは 10000)。§4.4 から「最低限の計算時間を強制」「10000 events なら最低 50 秒」を消し、PoSW は時間の証明ではなく逐次コストだと揃えた |
| 2026-11-06 | 入口からモード選択をなくす (ADR-0046 段階 1, #644) | `/` は練習のエディタを直接開き、ADR-0015 のランディング (4 モードの比較カード・「続きから」バッジ・`SessionDetector`) とエディタ内のモード切替ドロップダウンを撤去した。未知パスは not-found 画面 (`/` へのリンクだけ、エディタの chunk を読まない)。titlebar はモード表示だけ。練習で規約に未同意なら受動的な通知を出し、閉じるか規約モーダルで同意したら `termsAccepted` を記録する。`/class` `/assignment` `/exam` の直リンクと proof 形式は不変 |
| 2026-11-07 | 問題の入出力例 (ADR-0048, #648) | `ExamBundleProblem` に任意の `examples` (`{ name, stdin, stdout }` の配列) を足した。`.tcexam` / `.tcclass` に載り、editor の問題パネルに「動作確認の例」として表示する (判定しない・proof に記録しない)。`examples` を持たない問題の `problemContentHash` は不変。§4.9 を追加 |
| 2026-11-11 | 試験の封印 starter と templateInjection の照合 (#718) | `verifyExamBinding` が v2 の該当問題の starter と proof の `templateInjection` の `data.content` を比べ、不一致を束縛失敗 (`starter.status='mismatch'`) にする。v1 は `not-evaluated`。§6.4 手順 5b と脅威表を反映 |
| 2026-11-16 | fast の保証と改ざん検出の範囲を実際の検証に合わせる (#677) | §8.1 の「任意 1 ビットの改ざんを検出」は、ハッシュ・署名の対象外 (イベントの派生フィールド・`proof.signature`・自己申告の `mode` など) まで含むように読めた。対象 (`pickHashedEventFields` と `posw`、`typingProofData`、root の入力、cp の照合値と署名 payload) と対象外を列挙し、fast / full で同じであること、検証器が版で対象を切り替えないことを書いた。§8.2 は「PoSW の値だけを書き換える」(fast・full とも拒否) と「偽の PoSW のまま作り直す」(fast は通し、full だけが拒否) を分け、固定しているテストを示した。**判定 (`verifyProofFile` の valid / exit code)・proof フォーマット・verify-cli の `failedCheck` の値は不変** |
| 2026-11-16 | composition に対応付けて IME を分類する (#720) | editor の `OperationDetector` が CJK を含む複数文字の挿入を文字種だけで `insertFromComposition` にしていたのをやめ、Monaco の `onDidCompositionStart` / `End` と編集の範囲を対応付けた編集だけを composition 系にした (§4.1)。composition に対応しない直接挿入は `insertReplacementText` として既存の一括挿入の評価に掛かる。shared の判定式・`InputType` の値域・記録形式・`PROOF_FORMAT_VERSION` は不変 |
| 2026-11-16 | 試験の許可言語の照合 (#727) | `verifyExamBinding` が proof の自己申告 `language` を manifest の `allowed.languages` (v2 は該当問題の starter の言語も) と完全一致で照合し、外れたら束縛失敗 (`language.status='not-allowed'`) にする。許可言語が空なら `not-evaluated`。§6.4 手順 5c と脅威表を反映 |
| 2026-11-17 | 書き出す ZIP に授業・課題の問題文を入れる (#778) | §5.2 に `<base>_problem.md` (授業・課題で問題を読み込んだタブだけ。番号は proof と同じ。チェーン外の平文で検証器は読まない) を足し、§5.2.1 にソースの候補から問題文を外す規則を書いた。試験と練習には入れない。**proof JSON・ハッシュチェーン・`PROOF_FORMAT_VERSION` は不変** |
| 2026-11-18 | 教材フォルダの形式 (ADR-0051, #793) | §4.10 を追加。`/author` の正本を手元の教材フォルダにし、問題 (`tc-problem/1`)・ケース (`tc-cases/1`)・試験 (`tc-exam/1`) の YAML 定義、参照パスの規則、教員用検証の比較規則 (既定 trim / `exact`)、配布物 (`ExamBundleProblem`) への写像 (`public: true` のケースだけを `examples` に。ヒント・解答例・非公開ケースは配らない) を定めた。配布物の形・正準化・ハッシュは不変 |
| 2026-11-18 | 教材フォルダの定義ファイルの読み書き (#794) | §4.10 にケースの値の書き方 (読み直して変わる値だけ二重引用符) と、型を読み替えない規則を追記 |
| 2026-11-18 | 一括検証の基盤 (#802) | §4.10 の実行条件に、時間上限の正本の定数・数え始め (プログラムの開始から。コンパイルは数えない)・対話の実行には掛けないこと・Python の最後の式の値を出力に足さないことを追記 |
| 2026-11-19 | ケースファイルのフォーム (#798) | §4.10 に、フォームで編集した値の改行は LF になり、編集していない値の CRLF は変えないことを追記 |
| 2026-11-19 | 一括検証の画面 (#799) | §4.10 の実行条件に、コンパイルが終わらない解答は中止で抜けること・未保存の内容を対象にすること・ターミナルの実行と排他にすることを追記 |
| 2026-11-20 | `.tcclass` の方針 (#645) | §4.8 に任意の `policy` (`screenshots` / `fullscreenTracking` / `preExportBestEffort`。ある場合は全て boolean 必須、部分指定・型違いは拒否) を追加。方針が入口 (`/class` / `/assignment`) の能力より優先し、無い旧ファイルは入口の能力のまま。`/author` は「教室で実施」「持ち帰り」を選んで書き出す。schema・proof の形式は不変 |
| 2026-11-20 | 仕様別の検証の入口 (#809, ADR-0053) | §6.5 を追加: shared の `verifyProofBySpec` は版の完全一致で検証器を選び、いまは proof `1.2.0` だけを legacy の検証器 (`verifyProofFile`) で読む (1.0.0・1.1.0 などは `unsupported`)。対応状況・項目別の検査・保証範囲・鍵の信頼・受理を分けた結果と、legacy の制限 (版の未束縛など)・不具合修正時の扱いを記述。署名 cp・token・出題者鍵の検証結果に鍵の信頼状態 `keyStatus`、`verifyChain` に `failure`、`FullVerificationResult` に `chainFailure` などを加算 (既存の判定は不変)。§8.1 の「版で切り替えない」を、`verifyProofFile` と新しい入口の現状に合わせて直した。公式 Web / CLI の切り替えは #811 |
| 2026-11-20 | staging の鍵を本番の検証器・Worker が信頼しない (#321) | registry のエントリに `environment` (`production` / `staging`) を必須にし、localKeys は `development` にした。検証器は既定で production と development の鍵だけを時刻証拠に数え、staging の鍵の token・署名 cp は `rootAnchorUntrustedKey` / `untrustedKeys` を付けて「無い」扱いにする (整合性・総合の `valid` は落とさない)。staging を数えるのは verify-cli `--allow-staging-keys` と staging 用にビルドした verify だけ。Worker は署名鍵と同じ環境の鍵の token だけを受け付ける。§4.6 手順 2a / §6.2 Layer 1・6 / §8.4 / §9.1 を反映。**proof フォーマットと既存の鍵 ID は不変** |
| 2026-12-01 | 新仕様 typing-proof@1 の式 (#913、#810 段階 A、ADR-0053) | §4.11 を追加: 識別子 (`typing-proof@1`・`exam-package@1`・`session-token@1`・`signed-checkpoint@1`) と組み合わせ、正準化 C (RFC 8785 と同じ出力・入力の拒否)、ドメイン分離 hash `H(tag, body)`、root・PoSW (1,000 反復)・event・最終 hash・token / 署名 cp の payload と連鎖・問題パッケージの core と packageHash・言語の記録 `languageSet` (#731) の式、保証の限界。§4.4 と §10 に新仕様の反復数 1,000 を追記。式は shared の純関数と固定ベクタだけで、生成側と検証器の登録は #914。legacy 1.2.0 の形式と検証は変えていない |
| 2026-12-01 | 新仕様 typing-proof@1 の書き手と検証器 (#914、#810 段階 B、ADR-0053) | shared に書き手 (`TypingProof.initializeV1` / `recordLanguageSet` / `exportProofV1` / `attachSignedCheckpointV1`、§4.11)・exam-package@1 のファイル (§4.11)・`languageSet` の `EventType` (§4.1。許す型は仕様ごとの定数) を足し、`verifyProofBySpec` の registry に `typing-proof@1` を登録した (§6.5.1)。§5.3 に v1 の `proof.json` の形、§6.4 手順 5c に「許可言語は言語の履歴の全体で照合」、§6.5.3 に軸 `declarations`・`acceptedSpecs` と `spec-not-accepted`・`SPEC_RESULT_SCHEMA` 2、§8.1 に v1 では言語が束縛されることを追記。未署名 cp の `contentHash` は `SHA-256(UTF-8(C(data ?? null)))`、`fingerprintHash` は `SHA-256(UTF-8(C(fingerprint.components)))` (検証器が `fingerprint-mismatch` で照合する)。legacy 1.2.0 の構造検査は `languageSet` を持つ proof を構造不正にする (legacy の proof には現れない型で、凍結 proof の結論は変わらない)。legacy 1.2.0 の形式と `verifyProofFile` は変えていない。公式 Web / CLI・editor・workers はまだ使わない (#811・#916・#915) |
| 2026-12-01 | 許可言語の照合を申告値への照合と表示する (#911) | 1.2.0 の proof の `language` は申告値で、許可された値への書き換えを照合で検出できない (#731)。verify-cli の `Languages:` 行は FAIL にも `self-reported` の注記を付け、verify Web は行のラベルを「許可言語 (提出時の申告値)」/「Allowed language (self-reported)」にした。§6.4 手順 5c を反映。**判定 (`language.status`・束縛の `valid`)・proof フォーマットは不変** |
| 2026-12-07 | workers が新仕様の token と署名 cp を発行する (#915、#810 段階 C) | §4.11 に workers の発行経路を追記: `/api/session/start` の任意項目 `proofSpec` で `session-token@1` を選べ (省略は legacy)、`/api/checkpoint/sign` は token の種類と同じ仕様で署名する (食い違いは `SPEC_MISMATCH`)。legacy の発行は #916 まで併存し、省略時の応答と legacy 1.2.0 の形式は変えていない |
| 2026-12-07 | verify-cli が typing-proof@1 の proof と exam-package@1 を検証する (#933、#916 D1) | §6.5.5 を追加、§9.3 を更新: verify-cli は proof ごとに仕様を見分け、新仕様だけを `verifyProofBySpec` (registry の鍵を `trustedCheckpointKeyEnvironments` で絞って渡す) で検証して既存の出力へ写す。`--result-json` に `spec` と `languageHistory` を足し (既存の項目は変えない)、`--exam-package` は `exam-package@1` も読む。legacy の proof の検証と出力は変えない。新仕様の署名 cp には post-hoc の照合が無いので Timeline は `partial` で止める |
| 2026-12-07 | editor と作問画面の既定を typing-proof@1 / exam-package@1 に切り替える (#937、#916 D5) | editor の新しいタブと作問画面の出力の既定を新仕様にした (§4.4・§4.6・§4.11・§5.3)。切り替えた editor は legacy の token を新しく取らず、legacy の `.tcexam` を「作問画面で書き出し直す」と表示して開かない。復元した legacy のタブは legacy のまま記録を続け、手持ちの token が使える間だけ署名する (#916 の決定 3)。§4.4・§6.1・§6.2・§7・§8.2・用語集の反復数を仕様で分けて書いた (typing-proof@1 = 1000、legacy 1.2.0 = 10000)。legacy 1.2.0 の形式と検証、workers の legacy の発行 (撤去は #938) は変えていない |
| 2026-12-07 | typing-proof@1 の検証器が post-hoc の照合を返す (#939) | §4.11 に署名 cp の時刻の照合を追記し、§6.5.5 を直した: 検証器は legacy と同じ規則・同じ関数 (`computeTemporal`) で post-hoc を照合し、共通の結果の `detail.signedCheckpoints.temporal` に返す。verify-cli と verify (Web) はそれを写して、正直な新仕様の proof の Timeline を legacy と同じ基準で `anchored` にする (照合の無い結果だけ `partial` で止める安全網は残す)。規則・許容差・署名と連鎖の検査・proof の形式は不変 |
| 2026-12-12 | 仕様別の入口が信頼する鍵の環境を受け取る (#987、#811 段階 A) | `verifyProofBySpec` の `trust` に `checkpointKeyEnvironments` を必須で足し、範囲の外の環境の鍵の署名 cp・token を、typing-proof@1 でも legacy 1.2.0 と同じ「証拠が無い」(`not-applicable`。整合性は落とさない) にした。verify-cli と verify (Web) は鍵の一覧を絞らずに範囲を渡す。本番の検証器では、staging の鍵で署名された typing-proof@1 の proof が `signed-checkpoint-key-untrusted` の失敗から「有効・時刻アンカーなし」に変わる。§6.5.3 / §6.5.5 / §8.4 を反映、`SPEC_RESULT_SCHEMA` 3。未登録の鍵・壊れた署名・連鎖の切れの扱いと proof の形式は不変 |
| 2026-12-12 | 分析の材料の量を所見と分けて示す (#721 段 1) | §8.2 に `AnalysisReport.coverage` を追加: 打鍵の試料 (`not-evaluated` / `insufficient` / `sufficient`) と、挿入した文字数の根拠ごとの内訳 (打鍵・補完と括弧の補助・IME・別に記録されるもの・対応が取れない) を、ハッシュ対象に射影したイベントから数える。verify の分析カードと verify-cli の advisory の節に出し、`--analysis-json` と Tier A には `analysis` ごと載る。Tier S (`--aggregate-bundle`)・`--result-json`・exit code には入れない。**signal・`analyzerStatus`・`reviewPriority`・`isPureTyping` の規則・proof の形式は変えていない** |
| 2026-12-12 | 授業・課題の保存領域を配布物の作業スペースに分ける (#646、ADR-0062) | §4.8 に作業スペースの URL・方針の名前・mode の決め方・移動・改訂版の扱いを追加し、§5.1 に名前空間の表を足した。`proof.mode` は配布物の方針から決まる (以前は入口のパス)。proof・`.tcclass` の形式と検証の規則は変えていない。以前からあるモード別の保存領域は従来の URL でそのまま開く |
| 2026-12-12 | 短い離脱の撮影と、離脱と撮影の間隔の表示 (#724 の段 1) | 画面共有中は、離脱 (window blur) の直後と編集画面に戻ったとき (window focus) にも撮影する。`screenshotCapture` の `captureType` に `focusRegained` を足した (検証器は値を見ないので、仕様の版も旧い proof の検証も変わらない)。shared の監視証拠の要約に `observation` (離脱の回数・短い離脱・撮影の記録が付いていない離脱・撮影の間隔の最大) を足し、verify (Web) と verify-cli の `--- Monitoring ---`・`--result-json` の `monitoring.observation` に出す。受理の違反・総合判定・分析の優先度・終了コードは変えない |
| 2026-12-12 | 公式の検証器がすべての proof を仕様別の入口で検証する (#995、#811 段階 B) | verify-cli と verify (Web) が legacy 1.2.0 の proof も `verifyProofBySpec` に渡し、`verifyProofFile` の直接呼び出しと「束縛を検証済み」の申告をやめた (§6.3・§6.5・§6.5.5)。**検証規則を固定できていない版 (`1.0.0`・`1.1.0`) と未知の版 (`2.0.0` など) は、受理から拒否に変わる** (verify-cli の exit 0 → 1)。検査していないので整合性は `failed` ではなく、`IntegrityLevel` に足した `not-evaluated` になる。`--result-json` は対応していない入力にだけ `support` を足す。legacy 1.2.0 の判定・出力と proof の形式、`SPEC_RESULT_SCHEMA` は不変。`verifyProofFile` の従来のゲートの撤去は #811 に残る |
| 2026-12-12 | 自由利用の C / C++ で入力ファイルと生成物を扱う (#705、実行側は #992) | §5.1 に、入力ファイルと生成物をどこにも保存せず、証明・エクスポート ZIP・救出ファイルに入れず、イベントとしても記録しないことを追記した。授業・課題・試験では使えない。proof の形式・記録するイベント・検証の規則は変えていない |
| 2026-12-12 | 試験の保存領域を問題パッケージの作業スペースに分ける (#889、ADR-0063) | §4.7 に作業スペースの URL・入口でのファイルの検査と受け渡し・解錠の場所を追加し、§5.1 の名前空間の表に `-w:exam:…` を足した。封印・監督コード・root の束縛・proof と問題パッケージの形式・検証の規則は変えていない。以前の版で `/exam` に始めた試験は従来の URL で再開できる |
| 2026-12-14 | 古い版ゲートと `verifyProofFile` を shared の公開入口から外す (#1034、#811 段階 C) | `verifyProofFile` の入口の従来の版のゲート (下限の版と major の比較で受理する規則と、結果の `versionStatus`) を撤去し、版の判定を §6.5.1 の registry だけにした (§6.3)。`verifyProofFile` とその options (`examBindingVerified` を持つ) を shared の index から外し、試験の root アンカーの免除は入口が束縛を検証して合格したときだけにした (§6.3.1、ADR-0054 §1)。editor の export 後の自己検証も legacy 1.2.0 の proof を含めて `verifyProofBySpec` に通す。定数表から下限の版の定数を外した。利用者に見える変化は無い |
| 2026-12-17 | SEB 用の入口 `/seb/…` (#1049、ADR-0064 の Decision 6) | §5.1 に、入口の接頭辞 `/seb` を外した URL と同じ名前空間を使うことを追記した。用語集の「入口」にも足した。違うのは文書の COEP (`require-corp`) だけで、proof の形式・記録するイベント・検証の規則は変えていない |
| 2026-12-17 | 仕様別の検証の入口が中断とイベント数の上限を受け取る (#1060、#811 段階 D) | §6.5.6 を追加: `verifyProofBySpec` の `signal` は中断を `signal.reason` の reject で返し (結果にしない)、`limits.maxEvents` の超過は検証を始めずに `not-evaluated` と `notEvaluated.code: 'max-events-exceeded'` を返す。`SPEC_RESULT_SCHEMA` 4 (§6.5.3)。既定の上限は無く、どちらも渡さない公式の verify-cli・verify (Web)・editor の判定と出力は変わらない。検証の規則と proof の形式は不変 |
| 2026-12-18 | C の複数ソースの実行の記録とヘッダの名前 (#713、ADR-0066) | §4.1 の `codeExecution` の start に任意の `sources` (複数のソースをまとめた実行で、sandbox に置いたファイルの全部。入口が先頭。各要素は名前 `path` とそのファイルのタブの proof のチェーンの根 `chainRoot`) を足した。記録は入口のタブの proof だけ。export の ZIP のソース名は、言語 `c` で名前が `.h` で終わるタブ (ヘッダ) だけ言語の拡張子を足さない (`add.h` のまま。`withLanguageExtension`・`createExportNamer`)。検証側の照合 (#293) も同じ規則を読む。以前の版で `.h` と名付けた C のタブの ZIP (ソースは `foo.h.c`) は照合で警告 (`missing-source` と孤立ソース) になる。**`PROOF_FORMAT_VERSION`・ハッシュの式・検証の結論は不変** |
| 2026-12-19 | 署名の記録の保存期間と、記録が無いときの扱い (#1010) | KV の session record とタブ台帳の TTL を 7 日から 30 日 (`SESSION_TOKEN_MAX_AGE_MS` と同じ) にした。`/api/checkpoint/sign` は、`checkpointIndex > 0` なのに record が無いとき、新しい `firstSeenAt` で署名せず 409 `SESSION_RECORD_MISSING` を返す (§4.6)。署名 cp と proof の形式・検証の規則は変えていない |
