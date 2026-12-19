# ADR-0066: C の複数ソースは、入口のタブが選んだタブの集合を 1 つのプログラムにする

- **Status**: Accepted (実装は #713)
- **Date**: 2026-12-18
- **Deciders**: shinyaoguri (方針は #713 の 2026-12-10 の決定)
- **PR / Commit**: (#713 を閉じる PR)

## Context

タブはそれぞれ独立したソースと proof を持ち、C の実行は表示中のタブの内容を sandbox の `main.c` に置いて、利用者の翻訳単位 1 つ (と stdout の支援コード。#709) をコンパイルしていた。`#include "add.h"` は `fatal error` になり、`add.c` の関数を `main.c` から呼ぶとリンクできない。授業で教える分割コンパイルと独自のヘッダは、ネイティブの環境でしか試せなかった (`docs/c-native-environment.md`)。

2026-12-10 に方針を決めた: 最初の対象は自由利用のエディタだけ。明示的に選んだファイル集合を 1 つのプログラムとしてまとめてコンパイルする。既存の独立タブを自動で一つにまとめない。授業・課題・試験の配布と提出の単位は #646・#715 の後の段階に分ける。

決める必要があったのは次の細部:

1. 集合を何で持ち、どこで選ばせるか
2. ヘッダをタブとしてどう名付け、export の ZIP にどう書き出すか
3. sandbox への置き方と、診断をどのタブのマーカーにするか
4. 1 回の実行の start / result をどのタブの proof に記録するか (#698 のタブ間混入を戻さない)

## Considered Options

### 集合の持ち方

#### Option A: 開いている C のタブを全部リンクする
- Pros: 選ぶ操作が要らない
- Cons: 別の課題の `main.c` が混ざり、`main` の重複でリンクに落ちる。決定 (既存の独立タブを自動でまとめない) に反する

#### Option B: `#include` をたどって自動で集める
- Pros: 選ぶ操作が要らない
- Cons: どの `.c` がヘッダの定義を持つかはソースから決まらない (`add.h` の定義が `add.c` にあるとは限らない)。暗黙の規則が増え、Issue のスコープ外 (自動依存解決)

#### Option C: 入口のタブごとに、一緒にコンパイルするタブを明示して選ぶ (採用)
- Pros: 決定のとおり明示的。入口ごとに持つので、同じタブを別の課題の入口から使い回せる。タブの ID で持てば改名しても同じタブを指す
- Cons: 選ぶ UI が要る。入口ではないタブで「実行」を押すと、そのタブだけの実行になる (リンクに落ちる)

### ヘッダの名前

#### Option A: 新しい言語 ID (`c-header` など) を足す
- Cons: 言語は `languageSet` として proof のチェーンに載り、試験の許可言語・言語の選択・Monaco の言語・ZIP の拡張子の表のすべてに波及する

#### Option B: 言語は `c` のまま、名前が `.h` で終わるタブをヘッダとする (採用)
- Pros: 変えるのは名前の規則 1 か所 (`withLanguageExtension`)。editor の表示・ZIP の名前・検証側の照合 (#293) が同じ関数を読むので食い違わない
- Cons: 以前の版で C のタブに `foo.h` と名付けて書き出した ZIP (ソースは `foo.h.c`) は、新しい検証器で `missing-source` と孤立ソースの警告になる (failure にはならない)

### sandbox への置き方

#### Option A: 入口は今までどおり `main.c` に置き、選んだファイルだけ自分の名前で置く
- Cons: 入口の診断が `main.c:3:5` と出てタブの名前と合わない。選んだタブに `main.c` があると入口と衝突する

#### Option B: 複数ソースの実行では、入口も自分の名前で `/workspace/<名前>` に置く (採用)
- Pros: 診断の実ファイル名がタブの名前と一致し、「ファイル名 → タブ」の表でマーカーを付けるタブを決められる。ZIP のソースをそのまま並べればネイティブでも同じ名前でビルドできる
- Cons: 単一ファイルの実行と置き方が違う。そこで、集合を選んでいない実行は今までどおり `main.c` に置き、診断・記録・ターミナルの出力まで変えない

### 実行の記録

#### Option A: 集合のすべてのタブの proof に start / result を記録する
- Cons: 選んだタブはそのタブで実行したわけではない。1 回の実行が複数のチェーンに載り、どの proof の打鍵とどの実行が対応するかが曖昧になる。#698 で塞いだ「表示中ではないタブへの記録」を集合の分だけ増やす

#### Option B: 入口のタブの proof にだけ記録し、使ったファイルを start に載せる (採用)
- Pros: 1 回の実行は 1 つのチェーンにだけ載る (#698 と同じ所有タブ)。start の `data.sources` (入口が先頭) から、提出 ZIP の中でどのソースが 1 つのプログラムだったかを復元できる (各要素の持ち方は次の小節)。加算的な欄なので `PROOF_FORMAT_VERSION` は据え置き (ADR-0021 の timeout と同じ扱い)
- Cons: `sources` は使ったファイルを指すだけで、そのときの内容のハッシュは持たない (選んだタブの内容は、それぞれのタブの proof が証明する)

### `sources` の各要素で、ZIP の中のファイルをどう指すか

#### Option A: sandbox に置いた名前だけ
- Pros: 短い。ターミナルの `$ Sources` の行と同じ
- Cons: ZIP の中のファイルを決められない。export は重名に `_1` を付ける (`createExportNamer`) ので、同じセッションで同じ名前の集合 (`main.c`・`add.c`・`add.h`) を 2 つ実行すると ZIP は `main.c` と `main_1.c` などになり、2 つ目の start の名前は 1 つ目の集合を指す。実行後に改名したときも、名前は ZIP のどのファイルとも合わない。重名がありうることは、集合をタブの ID で選ばせる理由でもある

#### Option B: 名前と、そのファイルのタブの ID
- Pros: 集合を選ぶ単位 (タブの ID) と同じ
- Cons: proof にタブの ID が載るのは署名済みチェックポイントの payload だけで、署名が届かなかったタブ (オフライン・短いヘッダ) の proof には無い。ZIP から引けない場合が残る

#### Option C: 名前 (`path`) と、そのファイルのタブの proof のチェーンの根 (`chainRoot`) (採用)
- Pros: 根 (`typingProofData.initialEventChainHash` = event #0 の `previousHash`) は legacy と typing-proof@1 のどちらの proof にも必ずあり、hash に入っている。ZIP の中で `chainRoot` が一致する proof を探し、その proof と対になるソース (#293 の照合) を引けば、名前の重なりや改名に関係なく 1 つのプログラムだったファイルが決まる
- Cons: 記録が長くなる (1 ファイルにつきハッシュ 1 つ)。根を得られないタブ (初期化の前) では `chainRoot` を省き、そのファイルは名前でしか引けない。根の指す proof を ZIP に入れなかった (タブを閉じてから export した) ときは引けない

## Decision

自由利用 (casual) だけで、入口の C のタブ (`.c`) ごとに、一緒にコンパイルするほかの C のタブ (`.c` / `.h`) をタブの ID で選ばせる (ターミナルの見出しの「ソース」ボタン)。選んだ実行は、開始時に入口と選んだタブの内容と名前を複製して固定し、全部を自分の名前で `/workspace/` に置いて、`.c` を 1 回の clang の呼び出しでコンパイル・リンクする。診断は開始時に固定した「ファイル名 → タブ」の表でそのタブのマーカーにし、start / result は入口のタブの proof にだけ記録して、start に使ったファイル (`sources`。各要素は名前 `path` と、そのファイルのタブの proof のチェーンの根 `chainRoot`) を載せる。ヘッダは言語 `c` のまま `.h` で終わる名前のタブとし、表示と ZIP の名前をその名前のままにする。ヘッダのタブは入口にならず、選んだ集合が残ったまま入口のタブを `.h` に改名したときは、その集合を無視して従来の単一ファイルの実行にする (選んだ集合は消さず、`.c` に戻すとまた効く)。

## Consequences

### Positive
- 独自のヘッダと分割コンパイルを、打鍵の証明を残したまま TypedCode の中で試せる
- 集合を選ばない実行 (単一ファイル・授業・課題・試験・`/author`) は今までと同じ置き方・診断・記録のまま
- 提出 ZIP のソースは同じ名前で並ぶので、ネイティブでもそのままビルドできる

### Negative / Trade-offs
- 選んだ集合はタブの ID でモード別の localStorage に持つ (引数 #712 と同じ)。proof にも ZIP にも、選んだ「設定」は入らない (実行ごとの `sources` だけが入る)
- 入口ではないタブで実行すると、そのタブだけの実行になる。ヘッダ (`.h`) のタブで実行したときも、残っている選択を使わずにそのタブだけの実行になる
- 以前の版で `.h` と名付けた C のタブの ZIP は、照合で警告が出る

### Follow-ups / 残課題
- 授業・課題・試験の配布物での複数ファイルの指定と、その提出の単位 (#646・#715 の後)
- C++ の複数ソース
- サブフォルダ・`#include` の検索パスの指定

## References

- `packages/code-runtime/src/executors/files/programSources.ts` (名前の検査)
- `packages/code-runtime/src/executors/c/CExecutor.ts` (`buildClangArgs`・sandbox への置き方)
- `packages/code-runtime/src/execution/CodeExecutionController.ts` (複製・診断の振り分け・記録)
- `packages/shared/src/fileProcessing/exportNaming.ts` (`isCHeaderFilename`・`withLanguageExtension`・重名に `_1` を付ける `createExportNamer`)
- `packages/shared/src/types/events.ts` (`CodeExecutionEventData.sources` と `CodeExecutionSource`)
- ADR-0021 (実行結果の記録)、#698 (所有タブへの記録)、#741 (所有タブのマーカー)、#709 (stdout の支援コード)、#705 / #992 (入力ファイル)、#712 (引数)
- #713
