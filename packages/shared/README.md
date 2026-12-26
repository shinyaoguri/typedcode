# @typedcode/shared

TypedCode のコアライブラリ。型定義・暗号証明エンジン・検証ロジック・デバイスフィンガープリンティングを提供します。

## インストール

ワークスペース内で利用されるため、エディタ・検証アプリ・CLI から `@typedcode/shared` として import します。

```typescript
import { TypingProof, Fingerprint } from '@typedcode/shared';
import type { FingerprintComponents, StoredEvent, ExportedProof } from '@typedcode/shared';
```

## 構成

### TypingProof

ハッシュチェーンと Proof of Sequential Work (PoSW) を司るエンジン。モジュラ構成でハッシュ・PoSW・チェックポイント・統計を内部で分担しています。検証はしません (検証は下の「仕様別の検証」)。

```typescript
const proof = new TypingProof();
await proof.initialize(fingerprintHash, fingerprintComponents);

// イベントを記録
await proof.recordEvent({
  type: 'contentChange',
  inputType: 'insertText',
  data: 'a',
  description: 'Character input',
});

// 証明データをエクスポート
const exported = await proof.exportProof(finalContent);

// 検証は TypingProof ではなく仕様別の入口で行う (下の「仕様別の検証」)。editor の export 後の自己検証も同じ入口
const result = await verifyProofBySpec(
  { ...exported, content: finalContent, language: 'c' },
  {
    mode: 'fast',
    trust: {
      checkpointKeys: CHECKPOINT_PUBLIC_KEYS,
      checkpointKeyEnvironments: trustedCheckpointKeyEnvironments({ allowStaging: false, allowBeta: false }),
      examAuthorityKeys: EXAM_AUTHORITY_KEYS,
    },
    evaluationTime: new Date().toISOString(),
  }
);
```

**主なメソッド:**

| メソッド | 説明 |
|--------|-------------|
| `initialize(hash, components)` | フィンガープリントで初期化 |
| `recordEvent(event)` | イベントを記録しハッシュチェーンを進める |
| `recordHumanAttestation(data)` | 人間認証を event #0 として記録 |
| `exportProof(content)` | 証明データをエクスポート |
| `isAllowedInputType(type)` | 許可された入力タイプか |
| `isProhibitedInputType(type)` | 禁止された入力タイプか |
| `getStats()` | イベント統計を取得 (種別の集計のため全イベントを読む) |
| `getRecordingStatus()` | 件数・現在のハッシュ・PoSW 待ちの件数を、イベントを走査せずに取得 (打鍵のたびに読む表示用。#1080) |
| `getTypingStatistics()` | タイピング固有の統計を取得 |
| `reset()` | チェーンとストレージをリセット |

### Fingerprint

ブラウザフィンガープリントの収集とハッシュ化 (ブラウザには何も書き込まない)。

```typescript
// 構成要素を収集
const components = await Fingerprint.collectComponents();

// ハッシュを生成
const hash = await Fingerprint.generate();
```

**収集するデータ:**
- ブラウザ: userAgent, language, languages, platform
- ハードウェア: hardwareConcurrency, deviceMemory, maxTouchPoints
- 画面: width, height, colorDepth, devicePixelRatio
- 環境: timezone, timezoneOffset, cookieEnabled, doNotTrack
- GPU: WebGL の unmasked vendor / renderer (ヘッドレス検出に使う)

canvas の描画結果とフォント一覧は集めない (旧 proof には入っている)。キーごとの理由は [ADR-0044](../../docs/adr/0044-fingerprint-collection-scope.md)

### ファイル処理

証明ファイル (JSON / ZIP) の解析と判定。

```typescript
import {
  parseJsonString,
  parseZipBuffer,
  isProofFile,
  isProofFilename,
  extractFirstProofFromZip,
} from '@typedcode/shared';

// JSON を解析
const proof = parseJsonString(jsonContent);

// ZIP を解析
const proof = await parseZipBuffer(arrayBuffer);
```

### 検証関数

proof 全体の検証は、下の仕様別の入口 `verifyProofBySpec` で行う。legacy 1.2.0 の検証器の中身 `verifyProofFile` は shared の内部で、公開しない (#1034)。

```typescript
import { verifyChain, verifyPoSW } from '@typedcode/shared';

// チェーンのみ検証 (記録中の proof なら proof.events を渡す)
const chainResult = await verifyChain(events, onProgress, { skipPosw: false });

// PoSW のみ検証
const poswResult = await verifyPoSW(previousHash, eventDataString, event.posw);
```

#### 仕様別の検証 (`verifyProofBySpec`)

proof の版から検証器を 1 つだけ選び、対応状況・項目別の検査・保証範囲・鍵の信頼・受理を分けた結果を返す入口 (#809。規則は [system-spec §6.5](../../docs/system-spec.md))。信頼する鍵・時刻の証拠に数える鍵の環境・評価時刻は必ず渡す (既定の registry や既定の範囲に落とさない)。鍵の一覧は環境で絞らずに渡す (範囲の外の環境の鍵の証拠は、失敗ではなく「証拠が無い」になる。#987)。legacy の proof `1.2.0` と新仕様 `typing-proof@1`・`typing-proof@2` を読み、それ以外の版・仕様は検査せずに `unsupported` を返す。公式 Web / CLI はすべての proof をこの入口で検証する (#995)。結果の型名は内部用で、公開名は #811 で確定する。

```typescript
import {
  verifyProofBySpec,
  trustedCheckpointKeyEnvironments,
  CHECKPOINT_PUBLIC_KEYS,
  EXAM_AUTHORITY_KEYS,
} from '@typedcode/shared';

const result = await verifyProofBySpec(JSON.parse(proofJson), {
  mode: 'full',
  trust: {
    checkpointKeys: CHECKPOINT_PUBLIC_KEYS,
    checkpointKeyEnvironments: trustedCheckpointKeyEnvironments({ allowStaging: false, allowBeta: false }),
    examAuthorityKeys: EXAM_AUTHORITY_KEYS,
  },
  evaluationTime: '2026-11-20T00:00:00.000Z',
  examPackage: undefined, // exam の proof なら .tcexam を JSON.parse した値
});
result.support.status; // 'supported' | 'unsupported' | 'malformed'
result.integrity; // checks から導く: fail があれば 'failed'、not-checked があれば 'partial'、他は 'proven' (未対応は 'not-evaluated')
result.checks.posw; // { status: 'pass' | 'fail' | 'not-checked' | 'not-applicable', code? }
```

## 型定義

### EventType

エディタ上のあらゆる操作 (コンテンツ変更、カーソル、入力、ウィンドウ、認証、実行、キャプチャ、セッション) をカバーする union 型。**唯一の真実は [`src/types/events.ts`](src/types/events.ts) の定義**。 union は全仕様の和集合で、仕様ごとに許す型は [`src/specs/eventTypes.ts`](src/specs/eventTypes.ts) の定数 (`LEGACY_1_2_0_EVENT_TYPES` / `TYPING_PROOF_V1_EVENT_TYPES`)。言語の記録 `languageSet` (#731) は新仕様 typing-proof@1 の proof だけが持つ (legacy 1.2.0 の書き手は記録を拒否し、仕様別の入口は持つ 1.2.0 の proof を構造不正にする)。

### InputType

W3C InputEvent の `inputType` に対応する union 型。許可リスト (`ALLOWED_INPUT_TYPES`) と禁止リスト (`PROHIBITED_INPUT_TYPES`) は [`src/typingProof/InputTypeValidator.ts`](src/typingProof/InputTypeValidator.ts) を参照。判定方針の根拠は [docs/adr/0005-input-type-policy.md](../../docs/adr/0005-input-type-policy.md)。

- `insertFromInternalPaste` (同一エディタ内のコピー＆ペースト) は許可される
- `insertFromPaste` などの外部入力は禁止 (ピュアタイピング判定 NG)

### 主要な型

```typescript
import type {
  StoredEvent,            // ハッシュチェーン付きで記録されたイベント
  ExportedProof,          // 単一ファイル証明形式
  VerificationResult,     // 検証結果
  CheckpointData,         // ハッシュチェーン中間点
  PoSWData,               // Proof of Sequential Work データ
  HumanAttestationData,   // 人間認証データ
  FingerprintComponents,  // ブラウザフィンガープリント構成要素
  SignedCheckpointEnvelope, // 署名済みチェックポイント
} from '@typedcode/shared';
```

## テスト

```bash
npm run test
npm run test:coverage
```

## 依存関係

版は各パッケージの `package.json` を参照してください (README には書き写しません)。

| パッケージ | 用途 |
|---------|---------|
| @noble/hashes | PoSW 検証の同期 SHA-256 反復、試験パッケージの Argon2id |
| jszip | 証明 ZIP の展開 |
| fast-check | 改ざん検出の性質テスト (devDependency) |

## 技術仕様

### ハッシュチェーンアルゴリズム

```
h_0 = SHA-256(fingerprint || random)
PoSW_i = iterate(SHA-256, h_{i-1} || event_i, POSW_ITERATIONS)
h_i = SHA-256(h_{i-1} || JSON(event_i) || PoSW_i)
```

上は legacy 1.2.0 の式。`typing-proof@1` と `typing-proof@2` の式は [system-spec §4.11・§4.12](../../docs/system-spec.md) にあり、`typing-proof@2` は PoSW を持たない。

- 各イベントのハッシュは前イベントのハッシュを含み、改ざん不能な鎖を形成
- JSON シリアライズはキー順序を決定的にし、再計算可能にする

### Proof of Sequential Work (PoSW)

legacy 1.2.0 と `typing-proof@1` では、各イベントごとに前ハッシュ + nonce を起点に SHA-256 を反復計算し、Web Worker で実行する。反復数は形式ごとに `POSW_ITERATIONS` (legacy 1.2.0) と `POSW_ITERATIONS_V1` (`typing-proof@1`) で決まる。作り直しの計算は短い時間で済み、偽造を防ぐ根拠にはならないため、`typing-proof@2` では外した ([ADR-0068](../../docs/adr/0068-threat-model-and-drop-posw.md))。

定数の値、タイムアウト、nonce サイズなどの仕様は [docs/system-spec.md §4.4](../../docs/system-spec.md) を参照。

### チェックポイントシステム (ハイブリッドトリガ)

直前 cp からの経過 **イベント数 (`DEFAULT_MAX_EVENTS_PER_CHECKPOINT`)** または **経過時間 (`DEFAULT_MAX_CHECKPOINT_INTERVAL_MS`)** のいずれかが先に成立した時点で cp を作成する。`typing-proof@2` の間隔はこれより広く、[`src/typingProof/writerSpecs.ts`](src/typingProof/writerSpecs.ts) の表が持つ。評価は `recordEvent` 呼び出し時のみで、無入力中は cp は作られない。エクスポート時には最終イベント位置に cp が強制生成される。

サーバ署名 (ECDSA-P256) が付与された cp は時刻アンカリングの本体として機能し、後付けの改ざんを困難にする。

設計判断の根拠は [docs/adr/0001-hybrid-checkpoint-trigger.md](../../docs/adr/0001-hybrid-checkpoint-trigger.md) と [docs/adr/1330-widen-v2-checkpoint-interval.md](../../docs/adr/1330-widen-v2-checkpoint-interval.md)、署名方式は [docs/adr/0002-signed-checkpoints-with-ecdsa-p256.md](../../docs/adr/0002-signed-checkpoints-with-ecdsa-p256.md) を参照。

### 検証ステップ

1. **初期ハッシュ**がフィンガープリントハッシュと一致する
2. **シーケンス番号**が連続している (0, 1, 2, ...)
3. **タイムスタンプ**が単調増加している
4. **previousHash** が各イベントで計算値と一致する
5. **PoSW** が各イベントで、その形式の反復数として有効である (PoSW を持つ形式だけ)
6. **署名済みチェックポイント** (任意) のサーバ署名と連結ハッシュが一貫している

### ピュアタイピング判定

以下を満たす場合のみ「ピュアタイピング」と判定:
- `insertFromPaste` イベントなし
- `insertFromDrop` イベントなし
- その他の禁止入力タイプを含まない

注: `insertFromInternalPaste` (同一エディタセッション内のコピー＆ペースト) はピュアタイピング判定を破らない。詳細は [docs/adr/0005-input-type-policy.md](../../docs/adr/0005-input-type-policy.md)。

### 定数

すべての公開定数の **唯一の真実** はソースコード:

- バージョン定数 (`PROOF_FORMAT_VERSION`, `STORAGE_FORMAT_VERSION`, `POSW_ITERATIONS`): [`src/version.ts`](src/version.ts)
- チェックポイントトリガ (`DEFAULT_MAX_EVENTS_PER_CHECKPOINT`, `DEFAULT_MAX_CHECKPOINT_INTERVAL_MS`): [`src/typingProof/CheckpointManager.ts`](src/typingProof/CheckpointManager.ts)
- 集計表は [docs/system-spec.md §定数一覧](../../docs/system-spec.md)

`CheckpointManager.CHECKPOINT_INTERVAL` は `DEFAULT_MAX_EVENTS_PER_CHECKPOINT` の deprecated エイリアスとして維持されている (後方互換)。

## i18n

日本語と英語に対応した `I18nService` を提供します。

```typescript
import { I18nService, type SupportedLocale } from '@typedcode/shared';

const i18n = new I18nService(translations);  // ロケール自動検出
const text = i18n.t('common.cancel');
i18n.setLocale('en');
```
