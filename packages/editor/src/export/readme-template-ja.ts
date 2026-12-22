/**
 * README Template (Japanese)
 * Template for the README.ja.md file included in exported ZIP archives
 *
 * proof の仕様 (typing-proof@2 / typing-proof@1 / legacy 1.2.0) ごとに書き分ける (#937 / #1175)。値の材料は `readmeProofSpec.ts`
 */

import { README_MANIFEST_EXAMPLE } from './readmeManifestExample.js';
import {
  describedProofSpecs,
  formatIterations,
  formatPoswIterationsCell,
  formatProofFileLine,
  poswProofSpecs,
  README_POSW_ITERATIONS,
  type ReadmeProofSpec,
} from './readmeProofSpec.js';

export interface ReadmeTemplateParams {
  timestamp: string;
  totalFiles: number;
  totalScreenshots: number;
  sourceFiles: string[];
  proofFiles: string[];
  /** 同梱した問題文 (#778。授業・課題で問題を読み込んだタブだけ)。空・省略なら節を出さない */
  problemFiles?: string[];
  /** 同梱した教材の一覧と生成物 (#1258。授業・課題で教材のある問題のタブがあるときだけ)。空・省略なら節を出さない */
  attachmentFiles?: string[];
  /** 各 proof の仕様 (#937。`proofFiles` と同じ順)。省略なら typing-proof@1 と legacy を説明する */
  proofSpecs?: ReadmeProofSpec[];
}

export function generateReadmeJa(params: ReadmeTemplateParams): string {
  const { timestamp, totalFiles, totalScreenshots, sourceFiles, proofFiles } = params;

  const sourceFilesList = sourceFiles.map((f) => `- \`${f}\``).join('\n');
  const proofFilesList = proofFiles.map((f, i) => formatProofFileLine(f, params.proofSpecs?.[i])).join('\n');
  const problemSection = formatProblemSection(params.problemFiles ?? []);
  const attachmentSection = formatAttachmentSection(params.attachmentFiles ?? []);
  const specs = describedProofSpecs(params.proofSpecs);
  // PoSW を持つ仕様の proof が無い ZIP (typing-proof@2 だけ) では、PoSW の説明と反復数を出さない (#1175)
  const poswSpecs = poswProofSpecs(specs);
  const hasPosw = poswSpecs.length > 0;
  const plusPosw = (index: string): string => (hasPosw ? ` + PoSW[${index}]` : '');

  return `# TypedCode 証明アーカイブ

## 概要

このアーカイブには、TypedCodeからエクスポートされたタイピング証明データが含まれています。TypedCodeは、すべての編集操作を改ざん耐性のあるハッシュチェーンに記録するコードエディタです（署名チェックポイントがある場合はサーバ署名による時刻アンカリングも付く）。正確な保証範囲は後述の「証明できること / できないこと」を参照。

**生成日時:** ${timestamp}
**ソースファイル数:** ${totalFiles}
**スクリーンショット数:** ${totalScreenshots}

---

## アーカイブの内容

### ソースファイル
${sourceFilesList}

### 証明ファイル
${proofFilesList}
${problemSection}${attachmentSection}
### スクリーンショット
- \`screenshots/\` - 定期的な画面キャプチャ
- \`screenshots/manifest.json\` - スクリーンショットのメタデータとハッシュマッピング

---

## ハッシュチェーンのアーキテクチャ

TypedCodeは、記録されたイベントの整合性を保証するために、暗号学的ハッシュチェーン（ブロックチェーンに類似）を使用しています。

### 仕組み

\`\`\`
Event[0] ─┐
          ├─► Hash[0] = SHA-256(Event[0]${plusPosw('0')})
          │
Event[1] ─┼─► Hash[1] = SHA-256(Event[1] + Hash[0]${plusPosw('1')})
          │
Event[2] ─┼─► Hash[2] = SHA-256(Event[2] + Hash[1]${plusPosw('2')})
          │
   ...    │
          │
Event[N] ─┴─► Hash[N] = SHA-256(Event[N] + Hash[N-1]${plusPosw('N')})
\`\`\`

各イベントのハッシュは以下に依存します：
1. **イベントデータ** - 実際の操作（キーストローク、カーソル移動など）
2. **前のハッシュ** - 直前のイベントのハッシュ
${formatPoswDependency(specs)}
### なぜ改竄が困難なのか

| 攻撃シナリオ | 失敗する理由 |
|-------------|-------------|
| 単一イベントの改竄 | そのイベントのハッシュが変わり、以降すべてのハッシュが無効化 |
| イベントの挿入/削除 | チェーンの連続性が破壊される |
| チェーン全体の再計算 | ${hasPosw ? '全イベント分の PoSW を順に計算し直す必要がある。それだけで防げるわけではないが、' : '計算し直すこと自体は防げないが、'}署名済みチェックポイントがあれば、作り直したチェーンはサーバーが署名したハッシュと一致しない |
| タイムスタンプの偽造 | 隣接イベントとの順序と、署名済みチェックポイントのサーバー時刻で照合される${hasPosw ? ' (PoSW は時刻の根拠にならない)' : ''} |

---

## イベントタイプ一覧

ハッシュチェーンには以下のイベントが記録されます：

### 編集イベント
| イベントタイプ | 説明 |
|--------------|------|
| \`contentChange\` | テキストの挿入、削除、置換 |
| \`contentSnapshot\` | 定期的なコンテンツ全体のスナップショット |
| \`cursorPositionChange\` | カーソル移動 |
| \`selectionChange\` | テキスト選択範囲の変更 |
| \`externalInput\` | ペーストまたはドロップ操作（フラグ付き） |

### 入力イベント
| イベントタイプ | 説明 |
|--------------|------|
| \`keyDown\` | キー押下（タイミングデータ付き） |
| \`keyUp\` | キー離上（押下時間付き） |

### 環境イベント
| イベントタイプ | 説明 |
|--------------|------|
| \`visibilityChange\` | タブの表示状態（アクティブ/非アクティブ） |
| \`focusChange\` | ウィンドウのフォーカス状態 |
| \`windowResize\` | ブラウザウィンドウサイズの変更 |
| \`networkStatusChange\` | オンライン/オフライン状態 |

### 画面キャプチャイベント
| イベントタイプ | 説明 |
|--------------|------|
| \`screenShareStart\` | 画面共有の開始 |
| \`screenShareStop\` | 画面共有の終了 |
| \`screenshotCapture\` | スクリーンショット撮影（ハッシュを記録） |

### 認証イベント
| イベントタイプ | 説明 |
|--------------|------|
| \`humanAttestation\` | Cloudflare Turnstileによる人間検証 |
| \`preExportAttestation\` | エクスポート前の検証 |
| \`termsAccepted\` | 利用規約への同意 |

### 言語イベント
| イベントタイプ | 説明 |
|--------------|------|
| \`languageSet\` | 言語の決定と変更（${specs.includes('typing-proof@2') ? 'typing-proof@1 と typing-proof@2' : 'typing-proof@1'} の proof だけ。検証器はここから言語の履歴を導く） |

${specs.includes('typing-proof@2') ? typingProofV2EventsBlock() : ''}---

## スクリーンショット検証

スクリーンショットは定期的にキャプチャされ、そのハッシュがチェーンに記録されます。

### キャプチャのトリガー
- **定期**: 30秒ごと
- **離脱** (\`focusLost\`): ウィンドウがフォーカスを失った直後と、失っている間は5秒ごと。直後の画像には、切り替わる前の画面が写っていることがあります
- **復帰** (\`focusRegained\`): 編集画面に戻ったとき。戻ったときの画面で、離脱中に見ていた画面ではありません
- **手動**: ユーザーによるトリガー（将来の機能）

### 保存形式
- **形式**: JPEG（容量を抑えるため画質を落としています）
- **場所**: ZIPファイル内の\`screenshots/\`フォルダ
- **命名規則**: \`screenshot_000000_TIMESTAMP.jpg\`。TIMESTAMP は撮影の時刻（UTC）です。番号はいつも 000000 です。同じ時刻の撮影が重なると、2つ目から末尾に\`_2\`、\`_3\`…が付きます

### マニフェストファイル（\`screenshots/manifest.json\`）

マニフェストはスクリーンショットファイルの一覧です。証明ファイルのイベントとは\`imageHash\`で対応します：

\`\`\`json
${README_MANIFEST_EXAMPLE}
\`\`\`

\`eventSequence\`はいつも 0 で、使いません。1枚の画像は、開いていたタブそれぞれの証明に記録され、イベントの番号は証明ごとに違うので、1つの番号では対応を表せません。

### 検証プロセス

1. マニフェストファイルを読み込む
2. 各エントリについて：
   - \`filename\`で画像ファイルを特定
   - 画像のSHA-256ハッシュを計算
   - マニフェストの\`imageHash\`と比較
   - 証明ファイルから、\`screenshotCapture\`のイベントのうち\`data.imageHash\`がエントリの\`imageHash\`と同じものを探す。少なくとも1つの証明に見つかります

---

## 証明ファイルの構造

${formatProofStructureSection(specs)}
---

## 検証手順

### 手動検証

1. **ハッシュチェーンの整合性**
   - イベント#0から開始
   - 各イベントについて計算: \`SHA-256(event_data + previous_hash${hasPosw ? ' + posw' : ''})\`
   - 保存されている\`hash\`値と比較

2. **スクリーンショット検証**
   - 各画像ファイルのSHA-256を計算
   - マニフェストの\`imageHash\`と照合
   - 証明イベントの\`data.imageHash\`と照合

3. **コンテンツ検証**
   - すべての\`contentChange\`イベントを再生
   - 最終結果を\`content\`フィールドと比較

### 自動検証

TypedCodeの検証ページにアクセスし、証明JSONファイルをアップロードすると自動検証が行われます。

---

## セキュリティに関する考慮事項

### 証明できること
- 改ざん耐性: エクスポート後に、記録イベントのハッシュ対象の値 (種別・時刻・入力内容・位置など) を書き換えると SHA-256 ハッシュチェーン${hasPosw ? ' / PoSW ' : ''}の検証が失敗する (表示用の説明文など、ハッシュ対象外のフィールドの書き換えは検出しない)
- エクスポートされた最終コードが記録された編集列と一致する（content replay）
- 時刻アンカリング（署名チェックポイントがある場合のみ）: チェーンがサーバ署名時刻に存在していたこと

### 証明できないこと
- タイピングした人物の身元（fingerprint は環境の識別であり個人ではない）
- 人間（スクリプトではない）がイベントを生成したこと（合成/注入イベントも同じく valid になる。挙動分析は advisory のみ）
- コードがオリジナルである（他から転記・打ち写しされていない）こと（リアルタイム転写は対象外）
- 外部からの支援が使用されていないこと

> 注: 「ピュアタイピング」と Turnstile 認証は読み手の判断材料であって暗号的保証ではない（認証は proof 検証時に再検証されない）。暗号的に保証されるのは改ざん耐性と、署名チェックポイントがある場合の存在時刻のみ。

### プライバシーに関する注意
- すべてのデータはブラウザ内にローカル保存
- コード・打鍵内容・個人情報はサーバーへ送信しない
- サーバーへ送るのは、人間確認のための Turnstile トークンと、時刻証明のためのセッション ID・端末 fingerprint のハッシュ・ハッシュチェーンの値と時刻だけ
- スクリーンショットはエクスポートしたZIPにのみ含まれる
- デバイスフィンガープリントはハッシュ化（復元不可）

---

## 技術仕様

| 項目 | 仕様 |
|-----|-----|
| ハッシュアルゴリズム | SHA-256 |
${hasPosw ? `| PoSW反復回数 | ${formatPoswIterationsCell(poswSpecs)} |\n` : ''}| スクリーンショット形式 | JPEG（画質を落としたもの） |
| スクリーンショット間隔 | 30秒 |
| 離脱中の撮影間隔 | 5秒 |
| ストレージ | IndexedDB（ローカル） |

---

## ライセンス

この証明アーカイブはTypedCodeによって生成されました。
詳細は以下をご覧ください: https://github.com/shinyaoguri/typedcode

---

*このREADMEはエクスポート時に自動生成されました。*
`;
}

/**
 * 問題文の節 (#778)。証明の対象外であることを書く。問題文が 1 つも無ければ空文字 (節を出さない)。
 */
function formatProblemSection(problemFiles: readonly string[]): string {
  if (problemFiles.length === 0) return '';
  const list = problemFiles.map((f) => `- \`${f}\``).join('\n');
  return `
### 問題文（証明の対象外）
授業・課題で読み込んだ問題の問題文です。配布ファイルの問題文の写しで、ハッシュチェーンにも証明ファイルにも含まれず、検証では読みません。
${list}
`;
}

/**
 * 教材の一覧と生成物の節 (#1258)。証明の対象外の自己申告で、採点側が配布物の原本と照合することを書く。無ければ空文字。
 */
function formatAttachmentSection(attachmentFiles: readonly string[]): string {
  if (attachmentFiles.length === 0) return '';
  const list = attachmentFiles.map((f) => `- \`${f}\``).join('\n');
  return `
### 授業の添付（証明の対象外）
\`attachments.json\` は、教材のある問題のタブごとに、受け取った教材の名前・大きさ・SHA-256 と、最後の実行の生成物の一覧を書いたものです。\`outputs/<ソースの名前>/\` は、その実行の生成物です（合計 5 MiB まで。入り切らなかった分は一覧にだけ載ります）。どちらもエディタの自己申告で、ハッシュチェーンにも証明ファイルにも含まれません。採点側は配布物（.tcclass）の原本と照合しますが、その結果は証明の合否を変えません。生成物が、提出したソースとは別の版のソースの実行から出たものかどうかは、一覧の \`sourceSha256\` で分かります。
${list}
`;
}

/** 「各イベントのハッシュは以下に依存します」の PoSW の行 (#1175)。PoSW を持つ仕様の proof が無ければ出さない */
function formatPoswDependency(specs: readonly ReadmeProofSpec[]): string {
  if (poswProofSpecs(specs).length === 0) return '';
  const exception = specs.includes('typing-proof@2') ? '。typing-proof@2 の proof には無い' : '';
  return `3. **Proof of Sequential Work (PoSW)** - 各イベントに課す逐次のハッシュ計算 (作業時間や打鍵時刻の証明ではない${exception})\n`;
}

/**
 * 証明ファイルの構造の節 (#937)。入っている仕様ごとに例を書く。仕様は proof ごとに決まり、ファイルの
 * `kind` と `specVersion` (typing-proof@1 / @2) か、`version` (legacy 1.2.0) で見分ける。
 */
function formatProofStructureSection(specs: readonly ReadmeProofSpec[]): string {
  return [formatProofStructureIntro(specs), ...specs.map(proofStructureBlock)].join('\n');
}

function formatProofStructureIntro(specs: readonly ReadmeProofSpec[]): string {
  if (specs.length === 1) return '各`*_proof.json`には以下が含まれます：\n';
  if (specs.includes('typing-proof@2')) {
    return '各`*_proof.json`の形式は proof ごとに決まり、次のどれかです。typing-proof@1 と typing-proof@2 は `kind: "typing-proof"` と、版を表す `specVersion` を、legacy 1.2.0 は `version: "1.2.0"` を持ちます。検証器は proof ごとに形式を見分けて検証します。\n';
  }
  return '各`*_proof.json`の形式は proof ごとに決まり、次のどちらかです。typing-proof@1 は `kind: "typing-proof"` を、legacy 1.2.0 は `version: "1.2.0"` を持ちます。検証器は proof ごとに形式を見分けて検証します。\n';
}

function proofStructureBlock(spec: ReadmeProofSpec): string {
  switch (spec) {
    case 'typing-proof@2':
      return typingProofV2Block();
    case 'typing-proof@1':
      return typingProofV1Block();
    case 'legacy':
      return legacyBlock();
  }
}

/** typing-proof@2 の proof にだけ記録するイベント (#1143) */
function typingProofV2EventsBlock(): string {
  return `### typing-proof@2 の proof だけのイベント
| イベントタイプ | 説明 |
|--------------|------|
| \`searchPerformed\` | コードの検索（検索語とその出どころ、検索の条件） |
| \`replacePerformed\` | コードの置換（検索語と置換の文字列、それぞれの出どころ、一致した数） |
| \`screenshotFailed\` | 撮影できなかったことと、その理由 |
| \`checkpointReceived\` | サーバーの署名を受け取ったこと（どのチェックポイントの署名か、受け取った署名のハッシュ） |
| \`sebAbsent\` | Safe Exam Browser で受ける指定の試験を、Safe Exam Browser の外で開いたこと（開くたびに記録） |

`;
}

function typingProofV2Block(): string {
  return `### typing-proof@2

言語の決定と変更（\`languageSet\`）と、編集の原因の申告（\`contentChange\` の \`edit\`）をハッシュチェーンに記録し、形式の識別子（\`kind\`・\`specVersion\`）を最初と最後のハッシュに結び付けます。

\`\`\`json
{
  "kind": "typing-proof",
  "specVersion": 2,
  "mode": "casual",
  "language": "c",
  "typingProofHash": "最終証明ハッシュ...",
  "typingProofData": {
    "initialEventChainHash": "チェーンの起点...",
    "finalEventChainHash": "チェーンハッシュ...",
    "finalContentHash": "コンテンツハッシュ...",
    "fingerprintHash": "デバイスフィンガープリント...",
    "nonce": "ランダムノンス...",
    "metadata": { "totalEvents": 1234, "pasteEvents": 0, "dropEvents": 0, "...": "..." }
  },
  "proof": {
    "totalEvents": 1234,
    "finalHash": "最終イベントハッシュ...",
    "startTime": 1705312200000,
    "endTime": 1705315800000,
    "events": [
      {
        "sequence": 0,
        "type": "humanAttestation",
        "hash": "イベント0のハッシュ...",
        "previousHash": "チェーンの起点...",
        "data": { ... }
      },
      { "sequence": 1, "type": "languageSet", "data": { "language": "c" }, ... },
      { "sequence": 2, "type": "contentChange", "edit": { "kind": "...", "group": 1, "replacementSource": null }, ... },
      ...
    ]
  },
  "fingerprint": { "hash": "デバイスハッシュ...", "components": { ... } },
  "checkpoints": [ ... ],
  "filename": "example.c",
  "content": "// ソースコード..."
}
\`\`\`
`;
}

function typingProofV1Block(): string {
  return `### typing-proof@1

言語の決定と変更（\`languageSet\`）をハッシュチェーンに記録し、形式の識別子（\`kind\`・\`specVersion\`）を最初と最後のハッシュに結び付けます。PoSW の反復回数は ${formatIterations('typing-proof@1')} です。

\`\`\`json
{
  "kind": "typing-proof",
  "specVersion": 1,
  "mode": "casual",
  "language": "c",
  "typingProofHash": "最終証明ハッシュ...",
  "typingProofData": {
    "initialEventChainHash": "チェーンの起点...",
    "finalEventChainHash": "チェーンハッシュ...",
    "finalContentHash": "コンテンツハッシュ...",
    "fingerprintHash": "デバイスフィンガープリント...",
    "nonce": "ランダムノンス...",
    "metadata": { "totalEvents": 1234, "pasteEvents": 0, "dropEvents": 0, "...": "..." }
  },
  "proof": {
    "totalEvents": 1234,
    "finalHash": "最終イベントハッシュ...",
    "startTime": 1705312200000,
    "endTime": 1705315800000,
    "events": [
      {
        "sequence": 0,
        "type": "humanAttestation",
        "hash": "イベント0のハッシュ...",
        "previousHash": "チェーンの起点...",
        "posw": { "iterations": ${README_POSW_ITERATIONS['typing-proof@1']}, "nonce": "...", "intermediateHash": "...", "computeTimeMs": 5 },
        "data": { ... }
      },
      { "sequence": 1, "type": "languageSet", "data": { "language": "c" }, ... },
      ...
    ]
  },
  "fingerprint": { "hash": "デバイスハッシュ...", "components": { ... } },
  "checkpoints": [ ... ],
  "filename": "example.c",
  "content": "// ソースコード..."
}
\`\`\`
`;
}

function legacyBlock(): string {
  return `### legacy 1.2.0

従来の形式です（切り替えより前に記録を始めたタブの proof）。PoSW の反復回数は ${formatIterations('legacy')} です。\`language\` はハッシュにも署名にも入らない申告値です。

\`\`\`json
{
  "version": "1.2.0",
  "typingProofHash": "最終証明ハッシュ...",
  "typingProofData": {
    "finalContentHash": "コンテンツハッシュ...",
    "finalEventChainHash": "チェーンハッシュ...",
    "deviceId": "デバイスフィンガープリント...",
    "metadata": { "totalEvents": 1234, "pasteEvents": 0, "dropEvents": 0, "...": "..." }
  },
  "proof": {
    "totalEvents": 1234,
    "finalHash": "最終イベントハッシュ...",
    "startTime": 1705312200000,
    "endTime": 1705315800000,
    "signature": "SHA-256 ハッシュ...",
    "events": [
      {
        "sequence": 0,
        "type": "humanAttestation",
        "hash": "イベント0のハッシュ...",
        "previousHash": "チェーンの起点...",
        "posw": { "iterations": ${README_POSW_ITERATIONS.legacy}, "nonce": "...", "intermediateHash": "...", "computeTimeMs": 50 },
        "data": { ... }
      },
      ...
    ]
  },
  "fingerprint": { "hash": "デバイスハッシュ...", "components": { ... } },
  "filename": "example.js",
  "content": "// ソースコード...",
  "language": "javascript"
}
\`\`\`
`;
}
