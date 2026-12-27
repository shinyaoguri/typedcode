# @typedcode/structure-history

書いた過程の記録から、C のプログラムの構造がどう変わったかと、いつ実行して何を直したかを取り出す試作です (#1022)。TypedCode のアプリには組み込んでいません。

出すのは「どの構造が、どのイベントで、何回目の実行の後に、どう変わったか」という事実だけです。点数や判定は出しません。プログラムは実行せず、外へも送りません。

## 試す

エディタが書き出した ZIP か、証明の JSON を渡します。

```bash
npm run show -w @typedcode/structure-history -- /絶対パス/提出物.zip
# 言語の記録が無い以前の形式 (安定版 v1 系) の証明
npm run show -w @typedcode/structure-history -- /絶対パス/提出物.zip --language c
```

```text
検証の結論: accepted
  …
  #68–93 main > for — 書いた: 初期化 int i = 1; / 条件 i < n / 更新 i++
1 回目の実行 #152 (failure、終了コード 1、構文の誤りあり、#154 で解消)
  #154 main > 式の文 — 構文の誤りを直した: printf("%d\n", sum) → printf("%d\n", sum);
2 回目の実行 #155 (success、終了コード 0)
  #157 main > for — 変えた: 条件 i < n → i <= n
3 回目の実行 #158 (success、終了コード 0)
```

`#` の後の数は、記録のイベントの番号 (`proof.events` の添字。0 始まり) です。検証ページの再生では、番号に 1 を足した位置が、そのイベントを反映した直後の本文になります。

## コードから使う

```ts
import { analyzeStructureHistory, loadCParser } from '@typedcode/structure-history';
import { verifyAndOpenReplay } from '@typedcode/verifier/replay';

const parser = await loadCParser();
const opened = await verifyAndOpenReplay(proof, verifyOptions);
if (opened.status === 'opened') {
  const history = analyzeStructureHistory(opened.replay, parser);
  if (history.structure.status === 'analyzed') console.log(history.structure.changes);
}
```

文字列はすべて記録の中のもので未信頼です。表示するときは無害化してください (`formatStructureHistory` は制御文字を見える形にします)。

## 依存

| パッケージ | 用途 |
|---|---|
| `@typedcode/verifier` | 記録の検証と再生 |
| `web-tree-sitter` | 構文解析の本体 (WASM) |
| `tree-sitter-c` | C の文法。同梱の `.wasm` だけを使う (ネイティブ版のビルドは要らない) |

## 関連

- [docs/report.md](docs/report.md): 効果・費用・判別できなかった例・採否の推し
- [AGENTS.md](AGENTS.md): 触るときの決まり
