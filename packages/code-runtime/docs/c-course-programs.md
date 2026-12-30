# packages/code-runtime — C の代表教材で確かめた関数と書式

授業の演習で書く形の C のプログラムを、実物の clang (Wasmer) で毎晩動かしている (#1291)。ここには、その教材で動くことを確かめた関数と書式と、確かめていない範囲を置く。`C_COMPILE_FLAGS`・clang の配信物・`@wasmer/sdk` を変えるときと、「この関数は動くか」を調べるときに読む。

- **教材と期待する表示の正本**: [`packages/e2e/tests/helpers/cCoursePrograms.ts`](../../e2e/tests/helpers/cCoursePrograms.ts)。dev サーバ (`code-execution-c-course-programs.spec.ts`) と本番ビルド (`production-build.spec.ts`) の `@nightly` が同じ表を回す
- **見ること**: 固定のフラグ (`C_COMPILE_FLAGS`) で警告が 1 つも出ない、終了コード 0 の success で終わる、ターミナルの表示が 1 行も違わない
- **「確かめた」の意味**: 教材に書いた使い方と値で、期待どおりに動いた。その関数の仕様の全部 (境界値・エラー・ロケール) を確かめたという意味ではない
- 教材を足したら、下の表も同じ変更で直す

## 確かめたもの

| 分野 | 教材での使い方 | 関数・マクロ |
|---|---|---|
| 再帰 | 階乗・最大公約数・2 進表示・ハノイの塔 | `putchar`・`printf` |
| 構造体 | 構造体の配列、入れ子、ポインタ渡し (`->`)、値で返す、代入での複製、指示付き初期化子、`enum`・`typedef` | `printf` |
| 動的なメモリ | 伸びる配列、連結リストの作成・反転・解放、2 次元の表 | `malloc`・`realloc`・`calloc`・`free`・`puts`・`EXIT_SUCCESS` (確保に失敗したときの `exit`・`EXIT_FAILURE`・`stderr` への `fprintf` は、コンパイルとリンクだけ) |
| 文字列 | 連結・検索・比較・分割・整形 | `strlen`・`strcpy`・`strcat`・`strncat`・`strcmp`・`strncmp`・`strchr`・`strrchr`・`strstr`・`strtok`・`strcspn`・`memset`・`memcpy`・`memcmp`・`snprintf` (切り詰めと戻り値) |
| 文字 | 数える・大文字と小文字の入れ替え | `isalpha`・`isdigit`・`isspace`・`isupper`・`toupper`・`tolower` |
| 標準入力 | 案内を出して 1 行ずつ読み、EOF (Ctrl+D) まで続ける | `fgets`・`sscanf` (`%d %d`)・`strtol` (数でない行の判定) |
| 数値計算 | ニュートン法・台形公式 (関数ポインタ)・平均と標準偏差 | `sqrt`・`pow`・`hypot`・`fabs`・`sin`・`cos`・`tan`・`acos`・`atan2`・`exp`・`log`・`log10`・`floor`・`ceil`・`round`・`fmod` |
| 並べ替えと探索 | 整数と構造体、昇順と降順、見つからない場合 | `qsort`・`bsearch`・`strcmp` |
| 型の上限 | 値の表示 | `INT_MAX`・`INT_MIN`・`UINT_MAX` |

`printf` の書式:

| 種類 | 確かめた書式 |
|---|---|
| 整数 | `%d` `%u` `%ld` `%lld` `%llu` `%zu` `%x` `%X` `%#x` `%o` |
| 浮動小数点 | `%f` `%e` `%E` `%g` `%G` (`double`) |
| 文字・文字列 | `%c` `%s` `%%` |
| 幅・精度・フラグ | `%5d` `%-5d` `%05d` `%+d` `% d` `%08X` `%8.3f` `%-8.1f` `%08.2f` `%.0f` `%.3g` `%8s` `%-8s` `%.3s` `%*d` `%.*f` |

数値は、上の書式で出した桁までが一致する。それより下の桁は、数学関数の実装でネイティブと違うことがある。

## ほかの検査が見ているもの

| 内容 | 検査 (`packages/e2e/tests/`) |
|---|---|
| `scanf`・`getchar`・`feof` と、端末の行入力・EOF | `code-execution-c-python.spec.ts` |
| `fopen`・`fscanf`・`fprintf`・`fread`・`fwrite` (入力ファイルと生成物) | `code-execution-c-files.spec.ts` |
| `argc` / `argv` | `code-execution-c-args.spec.ts` |
| `setvbuf`・`fflush` と stdout の順序 | `code-execution-c-stdout.spec.ts` |
| `clock`・`nanosleep` | `code-execution-c-clock.spec.ts` |
| 警告・エラーの診断と規格 (実行ボタンの `-Wall` と、試験の C17 の厳密モード) | `code-execution-c-flags.spec.ts`・`code-execution-c-diagnostics.spec.ts` |
| 複数のソース | `code-execution-c-multi-source.spec.ts` |
| 関数の中の 4 MB の配列・5,000 段の再帰と、スタックを使い切ったとき・0 での割り算・`abort` の説明 | `code-execution-c-limits.spec.ts` |

## 確かめていないもの

使えないという意味ではない。必要になったら教材に足して確かめる。

- `rand` / `srand`・`time` / `strftime` など、値が実行ごとに変わるもの
- `long double` (`%Lf`)・`%a`・`%p`・`%n`、`scanf` での浮動小数点の読み取り
- `strncpy`・`memmove`・`strtod`・`strtoul`・`atoi`・`abs` / `div`、上の表に無い `math.h` の関数、`NAN` / `INFINITY` の表示
- `<complex.h>`・`<wchar.h>`・`<locale.h>`・`<setjmp.h>`・`<stdatomic.h>`、可変長配列、可変長引数の関数の定義
- 日本語などのマルチバイト文字の処理
- `<signal.h>`・スレッド・プロセスなど、この環境に無いもの ([docs/c-native-environment.md](../../../docs/c-native-environment.md) の対応表)
- C++
