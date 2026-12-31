# C をネイティブ環境で補う (macOS の Apple clang)

TypedCode の C だけでは扱えない内容 (デバッガ・Sanitizer・一部の OS API、授業の配布物での分割コンパイル) を、学生が自分の Mac で補うための手順と、2 つの環境の違いの表です。授業を受け持つ教員と、自分の Mac にコンパイラを入れる学生に向けて書いています (#716)。

- **基準の環境**: macOS の Apple clang (Xcode Command Line Tools)。学生が自分で入れます
- **確かめた環境**: 2026-12-17、macOS 27.2.1 (26B131)、arm64 (Apple シリコン)、Apple clang 21.0.0 (clang-2100.5.3.3)
- **確かめていないもの**: Intel Mac、GNU gcc、導入で出るダイアログの操作。[最後の節](#確かめた範囲)にまとめました

学生は「[つまずきやすい所](#つまずきやすい所)」から「[Sanitizer](#sanitizer-で調べる)」までを順に、教員は「[環境差の対応表](#環境差の対応表)」と「[打鍵証明に含まれない範囲](#打鍵証明に含まれない範囲)」を先に読んでください。

## つまずきやすい所

- **`gcc` と打っても、動くのは Apple clang です。** GNU gcc を別に入れていなければ、macOS の `gcc` は Apple clang の別名です。教科書の gcc と、警告の文面や使えるオプションが違うことがあります
- **`hello` ではなく `./hello` と打ちます。** `command not found: hello` は、今いるフォルダを探していないという意味です
- **`-o` を忘れると `a.out` ができます。** 古い `hello` を実行して「直したのに変わらない」と思いやすい所です
- **警告が出ても、実行ファイルはできます。** 「動いたから正しい」とは限りません。警告を 0 件にしてから実行します
- **`long` の大きさが違います。** TypedCode は 4 バイト、64 ビットの macOS は 8 バイトです。どちらも標準のとおりで、学生の間違いではありません
- **TypedCode で最後まで動いたプログラムが、Mac では落ちることがあります** (逆もあります)。多くは未定義動作で、直すのはプログラムの側です。[Sanitizer](#sanitizer-で調べる) で場所を探します
- **Mac で直したコードを TypedCode に貼り付けないでください。** 外部からの貼り付けとして証明に残ります。[打鍵証明に含まれない範囲](#打鍵証明に含まれない範囲)を先に読んでください

## 導入

ターミナル (アプリケーション → ユーティリティ → ターミナル) を開いて、次を打ちます。

```bash
xcode-select --install
```

ダイアログが出たら「インストール」を選び、終わるまで待ちます。もう入っていれば、その旨のメッセージが出ます。Xcode を入れてある Mac では、Xcode に付属の clang が使えます。

OS を更新した後に `xcrun: error: invalid active developer path` と出たら、同じコマンドで入れ直します。

> ダイアログの「インストール」を押すところは確かめていません。開発者ツールの無い macOS に同じ道具を別の方法で入れて、この後の節が通ることは確かめました ([確かめた範囲](#確かめた範囲))。

## 版の確認

```bash
clang --version
gcc --version
sw_vers
```

確かめた Mac では、`clang --version` も `gcc --version` も次の同じ内容でした (3 行目以降は省略)。

```text
Apple clang version 21.0.0 (clang-2100.5.3.3)
Target: arm64-apple-darwin27.2.0
```

`gcc --version` に `Apple clang` とあれば、別名です。質問するときは、この出力と `sw_vers` の出力を添えてください。

## ビルドと実行

次を `hello.c` として保存します。警告を見るために、わざと 2 か所おかしくしてあります。

```c
#include <stdio.h>

int main(void) {
    int unused;
    long n = 3;
    printf("hello %d\n", n);
    return 0;
}
```

TypedCode と同じ設定 (値の正本は [`compileFlags.ts`](../packages/code-runtime/src/executors/c/compileFlags.ts) の `C_COMPILE_FLAGS`) でビルドして、実行します。

```bash
clang -Wall hello.c -o hello
./hello
echo $?
```

`echo $?` は、直前のプログラムの終了コード (`main` が返した値) です。

同じなのは打つ指定です。言語の規格と最適化は、どちらもコンパイラの既定のままです (今の版では、GNU 拡張のある C17 と、最適化なし)。コンパイラの版 (TypedCode は Clang 22.1.6)、作るもの (TypedCode は 32 ビットの WebAssembly)、標準ライブラリは違います。

### 複数のファイルに分ける

[例題の count-lines](examples/c-native/README.md#count-lines-ファイルの行数-分割コンパイル) の 3 つのファイル (`main.c`・`lines.c`・`lines.h`) を同じフォルダに置いて、`.c` を並べます。`.h` は並べません。

```bash
clang -Wall main.c lines.c -o count-lines
./count-lines main.c
```

`lines.c` を渡し忘れると、コンパイルは通り、リンクで `Undefined symbols ... "_count_lines"` と出ます。宣言 (`.h`) はあるのに本体が無い、という意味です。

## 警告を読む

上の `hello.c` をビルドすると、次の警告が出ます。

```text
hello.c:6:26: warning: format specifies type 'int' but the argument has type 'long' [-Wformat]
    6 |     printf("hello %d\n", n);
      |                   ~~     ^
      |                   %ld
hello.c:4:9: warning: unused variable 'unused' [-Wunused-variable]
```

- `hello.c:6:26` は、ファイル名・行・桁です。その下に、直し方の候補 (`%ld`) が出ます
- `[-Wformat]` は警告の種類で、調べるときの言葉になります
- **上から 1 件ずつ直します。** 1 つの間違いが、後ろの行の警告やエラーを増やすことがあります
- 書式と型が合わない `printf` は未定義動作です。たまたま `3` と表示されても、正しいプログラムではありません
- `error:` は、実行ファイルができていないことを示します。`call to undeclared function` は、多くの場合 `#include` の書き忘れです

## LLDB で止めて見る

[wrong-off-by-one.c](examples/c-native/scores/wrong-off-by-one.c) を `scores.c` として保存して使います。点数を 5 個入れたときだけ、配列の外を読む誤答です。デバッガで見るには `-g` を付けます。

```bash
clang -Wall -g scores.c -o scores
echo '10 20 30 40 50' > input.txt
lldb ./scores
```

`(lldb)` と出たら、1 行ずつ打ちます。

```text
breakpoint set --file scores.c --line 46
process launch --stdin input.txt
frame variable
next
breakpoint modify --condition 'i == count' 1
continue
print i
print count
quit
```

最後の `print` はどちらも `5` です。`scores` の添字は 0〜4 なので、46 行目が配列の外を読もうとしていると分かります。`quit` で確認を求められたら `y` と答えます。

| 打つもの | 短い形 | すること |
|---|---|---|
| `breakpoint set --name main` | `b main` | `main` の先頭で止める |
| `run` | `r` | 始める (入力をファイルから渡すなら `process launch --stdin ファイル`) |
| `next` / `step` / `finish` | `n` / `s` | 次の行へ / 関数の中へ入る / 今の関数を終わりまで進める |
| `continue` | `c` | 次に止まる所まで進める |
| `frame variable` | `v` | 今の関数の変数を全部見る |
| `print 式` | `p 式` | 式の値を見る |
| `bt` | | どこから呼ばれてここに来たかを見る。落ちたプログラムでは最初に打つ |

引数を渡すときは `lldb -- ./add 2 3` のように書きます。初めて使うときに、開発者ツールの許可のためにパスワードを求められることがあります (確かめた Mac では出ませんでした)。GDB の手順は、ここでは扱いません。

## Sanitizer で調べる

AddressSanitizer (ASan) はメモリの使い方の誤りを、UndefinedBehaviorSanitizer (UBSan) は符号付き整数のオーバーフローなどの未定義動作を、**実行した範囲で**見つけます。TypedCode のコンパイルの設定は変えられないので、ネイティブ環境で使います。

```bash
clang -Wall -g -fsanitize=address,undefined -fno-omit-frame-pointer scores.c -o scores-san
echo '80 90' | ./scores-san
echo '10 20 30 40 50' | ./scores-san
```

1 回目は正しい答えが出て、何も報告されません。2 回目は、次の行を含む報告を出して止まります。

```text
scores.c:46:13: runtime error: index 5 out of bounds for type 'int[5]'
SUMMARY: AddressSanitizer: stack-buffer-overflow scores.c:46 in main
```

報告は長いので、まず自分のファイル名と行番号 (`scores.c:46`) を探します。UBSan だけが見つけた誤りでは、報告の後も実行が続きます。その場で止めて 0 以外で終わらせるには、`-fno-sanitize-recover=all` を足します。

確かめた Mac での結果です。

| 誤り | 見つけたもの |
|---|---|
| 配列の外の読み書き (自動変数・`malloc` の領域) | ASan (自動変数の配列は UBSan も) |
| `free` した後の書き込み | ASan |
| 文字列リテラルの書き換え | ASan (`BUS` として止まる) |
| `NULL` の読み取り、0 での整数の割り算、符号付き整数のオーバーフロー | UBSan |
| 終わらない再帰 | ASan (`stack-overflow`)。コンパイル時にも `-Winfinite-recursion` の警告が出る |
| `malloc` した領域を初期化せずに読む | **どちらも報告しない** |
| `free` の忘れ | **どちらも報告しない**。macOS では `leaks` を使う (下) |

**報告が無いことは、誤りが無いことを意味しません。** 調べるのは実行した道筋だけで、上の例のように、入力を変えないと出ない誤りがあります。初期化していない領域を調べる MemorySanitizer (`-fsanitize=memory`) は、macOS の Apple clang では使えません (`unsupported option`)。

メモリの解放忘れは、Sanitizer を付けずにビルドしたもので調べます。次を `leak.c` として保存します。

```c
#include <stdio.h>
#include <stdlib.h>

int main(void) {
    char *p = malloc(100);
    if (p == NULL) return 1;
    p[0] = 'a';
    printf("%c\n", p[0]);
    p = NULL;
    return 0;
}
```

```bash
clang -Wall -g leak.c -o leak
leaks --atExit -- ./leak
```

`1 leak for 112 total leaked bytes` のような行と、`malloc` した行 (`leak.c:5`) が出ます。大きさは確保した大きさとは一致しません。

## 環境差の対応表

### 授業の内容と、学ぶ環境

| 授業で扱う場面 | TypedCode | ネイティブ | どちらで学ぶか |
|---|---|---|---|
| 変数・制御・関数・配列・構造体・ポインタ・再帰・`malloc` | 使える | 使える | TypedCode |
| 型の大きさ・オーバーフロー | 使える (32 ビット) | 使える (64 ビット) | **両方**で動かして比べる |
| 配列の外・解放後の使用などの誤り | 書けるが、止まるとは限らない | Sanitizer で場所が分かる | **ネイティブ** |
| 標準入力・出力とバッファリング | 使える (出力はすぐ出る) | 端末とパイプで出方が違う | 基本は TypedCode、バッファリングはネイティブ |
| ファイルの読み書き | 自由利用は画面から入力を渡して生成物を受け取れる。授業・課題は配布物の入力ファイル (教材) を読み、生成物は提出 ZIP に入る (ADR-0715)。試験では使えない | 使える | 基本は TypedCode、実行をまたぐもの・追記はネイティブ |
| `argv` | 使える (「引数」ボタン) | 使える (シェルから) | 読み方は TypedCode、シェルの展開はネイティブ |
| 独自のヘッダ・分割コンパイル | 自由利用だけ使える (「ソース」ボタンで一緒にコンパイルするタブを選ぶ。#713)。授業・課題・試験では使えない | 使える | 自由利用なら TypedCode、授業・課題・試験は**ネイティブ** |
| プロセス (`fork`・`exec`・`system`)・`mmap` | **使えない** | 使える | **ネイティブ** |
| スレッド (`pthread`)・`signal` と `raise`・`pipe` | **使えない** | 使える | **ネイティブ** |
| デバッガ・Sanitizer | 無い | 使える | **ネイティブ** |
| C++ の `<iostream>`・`<string>`・`<vector>` | 使える。例外 (`try`・`throw`) は使えない (#573) | 使える (`clang++ -std=c++17`) | 基本は TypedCode、例外はネイティブ |

TypedCode で記録できるのは Chromium 系のブラウザ (Chrome・Edge など) だけです (#596)。Safari と Firefox は起動時に止まります。例外の Safe Exam Browser で C と C++ を実行するには、URL の前に `/seb` を付けた入口 (`/seb/class` など) から開きます (#1049)。教員は授業・課題の配布物 (`.tcclass`) に入力ファイル (教材) を同梱でき、学生の C と C++ の実行がそれを読みます。最後の実行の生成物は、書き出した ZIP の `outputs/<ソースの名前>/` に入ります (合計 5 MiB まで)。採点側は `typedcode-verify <ZIP> --class-package <配布物>` で、学生の ZIP の教材の一覧 (`attachments.json`) が配布物の原本と合うかを照合できます。一覧は学生のエディタの自己申告で、照合は参考の表示です。証明の合否は変えません (ADR-0715)。試験の問題パッケージ (`.tcexam`) には入力ファイルを同梱できません。

### 値と動作の違い

「確認」の欄は、値の根拠です。書いていない組み合わせは確かめていません。

- **実**: ネイティブは冒頭の Mac で実行した値。TypedCode は、製品と同じコンパイラ (`@yowasp/clang` 22.0.0-git20695-13 の clang 22.1.6。配信物は `clang-bundle-22.0.0-git20695-13-…`) と引数・支援コードを、`@wasmer/sdk` 0.19.1 の Node 版で実行した値 (2026-12-18。ブラウザで確かめた値ではありません)
- **E2E**: ブラウザでの動作を、リポジトリの E2E (`packages/e2e/tests/`) が固定している
- **コード**: リポジトリのコードと文書から読み取った

「区分」の欄は、標準で保証される点 (**標準**)、環境ごとに違ってよい点 (**実装依存**。標準の用語の処理系定義・未規定と、標準 C の範囲の外をまとめた呼び方)、**未定義動作**の区別です。

#### 型の大きさ

同じソースを両方で動かして比べます。

```c
#include <stdio.h>

int main(void) {
    printf("%zu %zu %zu %zu\n", sizeof(int), sizeof(long), sizeof(void *), sizeof(size_t));
    return 0;
}
```

TypedCode は `4 4 4 4`、確かめた Mac は `4 8 8 8` です。

| 式 | TypedCode | ネイティブ | 確認 |
|---|---|---|---|
| `sizeof(int)` | 4 | 4 | 実 |
| `sizeof(long)` | **4** | **8** | 実 |
| `sizeof(long long)` | 8 | 8 | 実 |
| `sizeof(void *)`・`sizeof(size_t)` | **4** | **8** | 実 |
| `sizeof(double)` | 8 | 8 | 実 |
| `sizeof(long double)` | **16** | **8** | 実 |
| `char` の符号 | あり | あり | 実 |

- **標準**: `sizeof(char)` は 1。`int` は 16 ビット以上、`long` は 32 ビット以上、`long long` は 64 ビット以上
- **実装依存**: 上の値そのもの、`char` の符号、構造体のすき間 (`struct { char c; long l; }` は TypedCode で 8、ネイティブで 16)
- **未定義動作**: 符号付き整数のオーバーフロー。書式と型の合わない `printf`
- **授業で**: 大きさを決め打ちせず `sizeof` と `%zu` で書く。`INT_MAX` を超える値は、TypedCode の `long` に入らない。`strtol("3000000000", ...)` は TypedCode では `ERANGE` になり、ネイティブでは成功する (実)。両方で動く書き方は [add の模範解答](examples/c-native/add/solution.c) にある

#### 配列の外・無効なポインタ

どれも**未定義動作**です。下は「止まったかどうか」を 1 回ずつ見たもので、毎回そうなる保証はありません。表示された値は載せません。採点や期待値に使わないでください。

| 誤り | TypedCode | ネイティブ (Sanitizer なし) | ネイティブ (Sanitizer あり) | 確認 |
|---|---|---|---|---|
| 配列の 1 つ外の読み書き | 止まらなかった | 止まらなかった | 報告して止まった | 実 |
| `free` した後の書き込み | 止まらなかった | 止まらなかった | 報告して止まった | 実 |
| `NULL` の読み取り | **止まらなかった** | `Segmentation fault` | 報告して止まった | 実 |
| 文字列リテラルの書き換え | **止まらなかった** | `Bus error` | 報告して止まった | 実 |
| 0 での整数の割り算 | 実行時エラー | **止まらなかった** | 報告した | 実 |
| 終わらない再帰 | 実行時エラー | `Segmentation fault` | 報告して止まった | 実、E2E (`code-execution-c-limits.spec.ts`) |

- **標準**: 配列の最後の要素の 1 つ後ろを指すポインタは作ってよい。それを通した読み書きはできない
- **授業で**: 「動いた」を正しさの根拠にしない。TypedCode の実行時エラーの説明 (`array index out of range, invalid pointer, …` など) は候補で、原因を調べた結果ではない (コード)

スタックの大きさは、どちらも 8 MiB です (TypedCode は [`memoryLimits.ts`](../packages/code-runtime/src/executors/c/memoryLimits.ts) の値。macOS は既定の値)。関数の中の配列は、合わせてこの大きさまで置けます。再帰の深さは TypedCode のほうが浅く、引数 1 つの関数でおよそ 1 万段です (ブラウザの上限。Chromium で確かめた値で、関数の引数と変数が多いほど浅くなります)。

プログラムが使えるメモリは、TypedCode では大域の配列・スタック・`malloc` を合わせて 1 GiB までです。超える `malloc` は `NULL` を返し、ターミナルに理由が 1 回だけ出ます。macOS にはこの上限がありません。

#### バッファリング

| 場面 | TypedCode | ネイティブ | 確認 |
|---|---|---|---|
| 改行の無い `printf("name? ")` の後の `fgets` | 入力の前に出る | 端末では、入力の前に出た | TypedCode: E2E (`code-execution-c-stdout.spec.ts`)、ネイティブ: 実 |
| 改行の無い `printf` の後に、計算や待ちが続く | すぐ出る | 端末でも、**終わるまで出ない** | TypedCode: コード、ネイティブ: 実 |
| 改行のある `printf` の後に `SIGKILL` で終わる | 書けない (`<signal.h>` が使えない。[OS API](#os-api-と時計)) | 端末では出る。パイプにつなぐと**消える** | 実 |
| `printf` (stdout) と `fprintf(stderr, ...)` の順 | 2 つの流れの順は保証されない | 端末では書いた順。1 つのパイプにまとめると stderr が先に出た | ネイティブ: 実 |

- **標準**: `fflush(stdout)` を呼べば、たまっている出力を送り出す。`exit` と `main` からの `return` でも送り出す
- **実装依存**: 何を端末 (対話的な装置) とみなすか、`_Exit` や `abort` で、たまっている出力を送り出すかどうか
- **授業で**: 入力を促す文字列の後には `fflush(stdout);` を書く。落ちるプログラムを `printf` で調べるときは `stderr` に出すか、`fflush` する。出なかった行の手前で落ちたとは限らない
- TypedCode は、実行のたびに `stdout` のバッファを無くす支援コードを足しています (#709)。`setvbuf(stdout, NULL, _IOFBF, n)` と書いても、バッファは付きません (E2E)

#### ファイル

| 場面 | TypedCode | ネイティブ | 確認 |
|---|---|---|---|
| 入力ファイルを渡す・生成物を取り出す | 自由利用だけ。エクスプローラーの「入力ファイル」に足して渡し、プログラムが書いたファイルを受け取る。書いたファイルは次の実行からも読める (授業・課題では、毎回配られた教材だけから始まる) | そのままのフォルダを使う | TypedCode: E2E (`code-execution-c-run-files.spec.ts`) |
| 前の実行で書いたファイル | **残らない** (実行ごとに新しい) | 残る | TypedCode: E2E (`code-execution-c-files.spec.ts`)、ネイティブ: 実 |
| 無いファイルを `"r"` で開く | `NULL` | `NULL` | 実 |
| `"w"` で書き、`"a"` で追記する | 正しい | 正しい | 実 |
| 長い内容を `"w"` で**短く**書き直し、続けて `"a"` で追記する | **間に NUL が入る** (#1000) | 正しい | 実 |

- **標準**: `"a"` で開いたファイルへの書き込みは、必ずそのときの終わりに付く。`fopen` は失敗すると `NULL` を返す
- #1000 は **TypedCode の側の制約**で、学生の間違いではありません。先に `remove()` してから作り直せば起きません
- **実装依存**: 相対パスの起点、使える名前、テキストファイルの最後の行に改行が要るか、`errno` の数値。`errno` は `ENOENT` などの名前か `perror` の文面で扱い、数値を比べない
- **未定義動作**: `fopen` の結果を確かめずに `NULL` を `fgetc` などに渡す

#### プログラムの引数 (`argv`)

| 場面 | TypedCode | ネイティブ | 確認 |
|---|---|---|---|
| `argv[0]` | `main` | 打ったとおりの文字列 (`./args` など) | 実 |
| 空白を含む引数 | 1 つの欄が、そのまま 1 つの引数 | 引用符で囲む (`"a b"`) | 実、E2E (`code-execution-c-args.spec.ts`) |
| `*.c` や `$HOME` | **展開しない** | シェルが展開する。`'*.c'` と囲めば展開しない | 実 |

- **標準**: `argc` が 1 以上なら `argv[0]` はプログラムの名前を表し、`argv[1]` からが引数。`argv[argc]` は `NULL`
- **実装依存**: `argv[0]` の具体的な文字列。展開はシェルの働きで、C の機能ではない
- **未定義動作**: 引数の数を確かめずに `argv[argc]` を文字列として読む。`int` に収まらない文字列を `atoi` に渡す

#### 分割コンパイル

| 場面 | TypedCode | ネイティブ | 確認 |
|---|---|---|---|
| `#include "lines.h"` (自作のヘッダ) | 自由利用で、名前が `.h` の C のタブを「ソース」で選べば読める。選ばなければ `fatal error: 'lines.h' file not found` | 同じフォルダに置けば読める | TypedCode: E2E (`code-execution-c-multi-source.spec.ts`)、ネイティブ: 実 |
| 複数の `.c` をまとめる | 自由利用で、「ソース」で選んだタブを 1 回でコンパイル・リンクする (#713)。選ばなければタブごとに独立したプログラムになる | `clang main.c lines.c -o ...` | TypedCode: E2E、ネイティブ: 実 |
| 定義が無い関数を呼ぶ | `wasm-ld: error: ... undefined symbol: add` | `Undefined symbols for architecture arm64: "_add"` | TypedCode: E2E、ネイティブ: 実 |
| 同じ関数を 2 つのファイルで定義する | `wasm-ld: error: duplicate symbol: add` | `duplicate symbol '_add' in:` | TypedCode: E2E、ネイティブ: 実 |

- **標準**: 翻訳単位ごとに翻訳し、外部結合の名前でつなぐ
- **未定義動作**: 外部結合の同じ名前に定義が 2 つある、または使っているのに定義が無い。多くの処理系はリンクエラーで知らせるが、標準はそれを求めていない
- 診断は、そのファイルのタブの行に示される。ターミナルの診断のファイル名はタブの名前と同じ
- 授業・課題・試験の配布物では、一緒にコンパイルする複数のソースをまだ指定できない (配布物に同梱できるのは入力ファイルだけ。複数のソースの配布は #713 の続きで、ADR-0715 の残課題)。そこで同じ課題を TypedCode で書かせるなら、1 つのファイルにまとめる

#### OS API と時計

`fork` などは標準 C ではなく POSIX の機能で、あるかどうかは環境によります。TypedCode のプログラムは WASI (`wasm32-wasip1`) の上で動き、スレッド・シグナル・プロセスを持ちません。**多くはコンパイルかリンクの段階で止まり**、実行してから失敗するのは `pthread_create` だけです。標準 C の `signal` と `raise` も、`<signal.h>` を取り込んだ時点でエラーになります。下は小さい例を 1 つずつ動かした結果で、API の全体の対応を示すものではありません。

| 機能 | TypedCode | ネイティブ | 確認 |
|---|---|---|---|
| `pthread_create` / `pthread_join` | 取り込めてリンクも通るが、`pthread_create` が `ENOTSUP` で失敗した | 動いた | 実 |
| `signal` と `raise` (自分で送る) | `<signal.h>` がエラーになる (`wasm lacks signal support`) | 動いた | 実 |
| `pipe` (1 つのプロセスの中) | 宣言されない (`call to undeclared function 'pipe'`) | 動いた | 実 |
| `fork` と `waitpid` | `<sys/wait.h>` が無い。`fork` も宣言されない | 動いた | 実 |
| `system("echo ...")` | リンクエラー (`undefined symbol: system`。`system(NULL)` も同じ) | 動いた | 実 |
| `mmap` | `<sys/mman.h>` がエラーになる (`WASI lacks a true mmap`) | 動いた | 実 |
| `<threads.h>` (C11 の任意の機能) | 取り込めるが、`thrd_create` などがリンクエラー | **ヘッダが無い** | 実 |
| `clock()` で測る時間 | 実際に過ぎた時間 (眠っている間も進む。#714) | CPU を使った時間 | 実、E2E (`code-execution-c-clock.spec.ts`) |

- **標準**: `signal` と `raise`、`clock`、`system` があること (TypedCode には `signal`・`raise`・`system` が無い)
- **実装依存**: `system` に渡した文字列の扱い、`clock()` の始点と刻み
- **未定義動作**: 2 つのスレッドが同じ変数を、ロックや atomic なしで同時に読み書きする (データ競合)
- **採点の基準にしないもの**: `rand()` の列、アドレス、プロセス ID、`errno` の数値、実行時間。環境が違えば変わります

## 打鍵証明に含まれない範囲

**Mac のエディタで書いた過程、`clang` でのビルド、実行、LLDB や Sanitizer の結果は、TypedCode の打鍵証明に一切含まれません。** 証明が示すのは、TypedCode のエディタで記録した編集の列です。プログラムが正しいことも、証明とは別の話です ([証明が守るものと守らないもの](system-spec.md#8-信頼保証と限界-重要))。

| | 証明に入るか |
|---|---|
| TypedCode での打鍵・貼り付け・編集 | 入る |
| TypedCode での実行の開始と、結果 (成功か失敗か・終了コード・かかった時間) | 入る |
| TypedCode の端末に打った行 | 入る (文字列は表示用の説明で、改ざんの検出の対象ではない) |
| TypedCode での実行の**出力**、渡した引数、入力ファイル、生成物 | **入らない** |
| ネイティブ環境での編集・ビルド・実行・デバッグ | **入らない** |
| Mac で直したコードを TypedCode に貼り付けた場合 | 外部からの貼り付けとして残る。どう直したかは残らない |

### 提出物を分ける

課題を出すときに、次の 3 つを別のものとして指定してください。1 つで他を兼ねることはできません。

| 提出物 | 示すもの | 示さないもの | 出し方の例 |
|---|---|---|---|
| **ソース** | 最終的なプログラム | どう書いたか、動くかどうか | TypedCode で書いたものは書き出した ZIP (ソースと証明が入る)。ネイティブで書いたものは `.c` と `.h` |
| **テスト結果** | その環境・その入力での動作 | 他の環境や入力での正しさ、本人が実行したこと | 実行したコマンド・入力・出力・終了コードと、`clang --version`・`sw_vers` の出力を書いたテキスト |
| **操作の記録** | 書いた過程、調べた過程 | プログラムの正しさ | TypedCode で書いた分は証明。ネイティブの分は学生の自己申告 (直す前と後のソース、Sanitizer の報告、気づいたことのメモ) |

- **打鍵の過程を評価する課題**は、TypedCode で書かせる。ネイティブ環境は調べるために使い、分かったことを基に TypedCode で自分の手で直させる
- **OS API の課題**と、授業・課題・試験で出す**分割コンパイルの課題** (配布物に複数のソースを指定できるのは #713 の続きの後。入力ファイルは同梱できる) は、ネイティブで書かせ、証明を求めない
- テスト結果は、教員の側で提出されたソースをビルドし直して確かめる。学生のテキストは書き換えられる

## 例題

[docs/examples/c-native/](examples/c-native/README.md) に、3 つの問題と、模範解答、典型誤答があります。次のコマンドで全部をビルドして確かめられます。

```bash
bash docs/examples/c-native/check.sh
```

| 例題 | 扱うこと | TypedCode で動かせるか |
|---|---|---|
| scores | 入力の検査、配列の境界、整数の割り算 | 動かせる |
| add | `argv`、`strtol`、オーバーフロー | 動かせる (「引数」ボタン) |
| count-lines | ファイル、分割コンパイル、`char` と `EOF` | 自由利用なら動かせる (「ソース」で 3 つのタブを選び、読ませるファイルをエクスプローラーの「入力ファイル」、その名前を「引数」で渡す) |

出力の一致だけでなく、境界値 (0 個・ちょうど上限・`INT_MAX`) と異常な入力 (文字・空・無いファイル) を必ず含めてください。たとえば `wrong-off-by-one.c` は、5 個ちょうど入れないと誤りが出ず、Sanitizer なしでは見逃すことがあります。

## 確かめた範囲

| | 確かめ方 |
|---|---|
| 版の確認・ビルド・警告・LLDB・Sanitizer・`leaks` | 冒頭の Mac で、この文書のコマンドを実行した (2026-12-17) |
| 開発者ツールの無い状態からの導入 | GitHub Actions の macOS 27.0.1 (26A434、arm64) から Xcode と Command Line Tools を外し、`softwareupdate` で Command Line Tools 27.3 を入れて、「版の確認」から「Sanitizer」までのコマンドと `check.sh` を実行した (2027-01-01、#1277)。clang は冒頭の Mac と同じ版 |
| 例題 | `check.sh` を実行した。Xcode に付属の clang と、Command Line Tools の clang (同じ版) の両方で通った |
| 対応表の TypedCode 側の「実」 | 製品と同じコンパイラ (clang 22.1.6) を Node で実行した (2026-12-18)。ブラウザでは実行していない |

次は確かめていません。

- `xcode-select --install` で出るダイアログの操作 (コマンドがインストールを要求するところまでは確かめた)、買ったばかりの Mac での導入、OS を更新した後の入れ直し
- Intel Mac。`sizeof(long double)` や、未定義動作の現れ方は違うことがあります
- GNU gcc (Homebrew などで入れたもの)。Homebrew では `gcc-<版>` という名前で入り、`gcc` だけでは Apple clang のままです。警告の文面、使えるオプション、Sanitizer の対応は違うことがあります
- Windows と Linux (この文書では扱いません)
