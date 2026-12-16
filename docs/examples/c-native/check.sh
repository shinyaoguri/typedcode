#!/usr/bin/env bash
# 例題の模範解答と典型誤答をビルドして実行し、次を確かめる。期待どおりでなければ 0 以外で終わる。
#   - 模範解答: 警告なしでビルドでき、ふつうのビルドと Sanitizer 付きのビルドの両方で、全ケースに通る
#   - 典型誤答: 決めたケース (catch) で必ず落ちる。決めた別のケース (pass) には通る
#     (pass も見るのは、ビルドや実行のしかたの間違いで全部落ちたものを「誤答を見つけた」と数えないため)
#
# 使い方: bash docs/examples/c-native/check.sh     (別のコンパイラで試すなら、前に CC=gcc などを付ける)
# 生成物は一時フォルダに置き、場所を最後に表示する (消さない)。
set -u

here="$(cd "$(dirname "$0")" && pwd)" || exit 1
cc="${CC:-clang}"
tmp="${TMPDIR:-/tmp}"
work="$(mktemp -d "${tmp%/}/c-native.XXXXXX")" || exit 1

# TypedCode と同じ設定 (packages/code-runtime/src/executors/c/CExecutor.ts の C_COMPILE_FLAGS)
c_flags=(-std=c17 -Wall -Wextra -Wpedantic -Werror=implicit-function-declaration -O0)
# 未定義動作を見つけたら、その場で止めて 0 以外で終わらせる
san_flags=(-g '-fsanitize=address,undefined' -fno-sanitize-recover=all -fno-omit-frame-pointer)

problems=0
problem() {
  echo "  NG: $*"
  problems=$((problems + 1))
}

# build <出力> <plain|sanitize> <コンパイラの残りの引数...>
build() {
  local out="$1" kind="$2"
  shift 2
  if [ "$kind" = sanitize ]; then
    "$cc" "${c_flags[@]}" "${san_flags[@]}" "$@" -o "$out"
  else
    "$cc" "${c_flags[@]}" "$@" -o "$out"
  fi
}

bin=""    # 今調べている実行ファイル
ran=""    # 実行したケースの名前
failed="" # そのうち落ちたもの

# expect <ケース名> <終了コード> <標準出力> <標準入力> [引数...]
# $bin を 1 回実行し、終了コードと標準出力を比べる。標準エラー出力は、成功なら空、失敗なら空でないことだけを見る
# (メッセージの文面は採点しない)
expect() {
  local name="$1" want_code="$2" want_out="$3" input="$4" code ok=1
  shift 4
  printf '%b' "$input" >"$work/stdin"
  printf '%b' "$want_out" >"$work/want"
  # 終わらない誤答で止まらないよう、CPU 時間を 10 秒に限る。
  # 最後の exit は、異常終了したときに bash が出す「Abort trap」などの行を外側の 2>/dev/null に入れるため
  (
    ulimit -t 10
    "$bin" "$@" <"$work/stdin" >"$work/stdout" 2>"$work/stderr"
    exit $?
  ) 2>/dev/null
  code=$?
  [ "$code" -eq "$want_code" ] || ok=0
  cmp -s "$work/want" "$work/stdout" || ok=0
  if [ "$want_code" -eq 0 ]; then
    [ ! -s "$work/stderr" ] || ok=0
  else
    [ -s "$work/stderr" ] || ok=0
  fi
  ran="$ran $name"
  [ "$ok" -eq 1 ] || failed="$failed $name"
}

# 例題ごとのケース。境界値と異常入力を含む
cases_scores() {
  expect two 0 'count=2 max=90 average=85.0\n' '80 90\n'
  expect no-final-newline 0 'count=2 max=90 average=85.0\n' '80 90'
  expect fraction 0 'count=3 max=90 average=81.7\n' '80 90 75\n'
  expect one-zero 0 'count=1 max=0 average=0.0\n' '0\n'
  expect one-hundred 0 'count=1 max=100 average=100.0\n' '100\n'
  expect full-five 0 'count=5 max=50 average=30.0\n' '10 20 30 40 50\n'
  expect too-many-six 1 '' '10 20 30 40 50 60\n'
  expect empty 1 '' ''
  expect below-range 1 '' '-1\n'
  expect above-range 1 '' '101\n'
  expect not-a-number 1 '' '80 abc\n'
  expect trailing-letters 1 '' '80x\n'
  expect huge 1 '' '99999999999999999999999999\n'
  expect very-long-word 1 '' '0000000000000000000000000000000000000001\n'
}
cases_add() {
  expect small 0 '5\n' '' 2 3
  expect negative 0 '-5\n' '' -2 -3
  expect int-max 0 '2147483647\n' '' 2147483646 1
  expect int-min 0 '-2147483648\n' '' -2147483647 -1
  expect mixed-limits 0 '-1\n' '' 2147483647 -2147483648
  expect sum-overflow 1 '' '' 2147483647 1
  expect sum-underflow 1 '' '' -2147483648 -1
  expect arg-over-int 1 '' '' 2147483648 0
  expect arg-over-long 1 '' '' 99999999999999999999999999 0
  expect trailing-letters 1 '' '' 12abc 3
  expect not-a-number 1 '' '' abc 3
  expect empty-string 1 '' '' '' 3
  expect one-arg 1 '' '' 2
  expect three-args 1 '' '' 1 2 3
}
cases_count_lines() {
  printf 'a\nb\nc\n' >"$work/three.txt"
  printf 'a\nb' >"$work/no-final-newline.txt"
  printf '\n' >"$work/one-newline.txt"
  printf 'a\n\377\nb\n' >"$work/byte-ff.bin"
  : >"$work/empty.txt"
  mkdir -p "$work/folder"
  expect three 0 '3\n' '' "$work/three.txt"
  expect no-final-newline 0 '2\n' '' "$work/no-final-newline.txt"
  expect one-newline 0 '1\n' '' "$work/one-newline.txt"
  expect empty-file 0 '0\n' '' "$work/empty.txt"
  expect byte-ff 0 '3\n' '' "$work/byte-ff.bin"
  expect missing-file 1 '' '' "$work/missing.txt"
  expect folder 1 '' '' "$work/folder"
  expect no-args 1 '' ''
}

# has <空白区切りの並び> <名前>
has() {
  case " $1 " in
    *" $2 "*) return 0 ;;
    *) return 1 ;;
  esac
}

# solution <例題> <ソース...>
solution() {
  local task="$1" kind
  shift
  for kind in plain sanitize; do
    echo "模範解答 $task ($kind)"
    bin="$work/$task-solution-$kind" ran="" failed=""
    if ! build "$bin" "$kind" -Werror "$@"; then
      problem "ビルドできない (模範解答は警告も不可)"
      continue
    fi
    "cases_$task"
    if [ -n "$failed" ]; then
      problem "落ちたケース:$failed"
    else
      echo "  OK: $(echo "$ran" | wc -w | tr -d ' ') ケースすべてに通った"
    fi
  done
}

# wrong <例題> <plain|sanitize> <pass のケース> <catch のケース> <ソース... 誤答のファイルを最後に>
# 未定義動作の誤答は sanitize で調べる (ふつうのビルドの結果は何になってもおかしくないので、判定に使わない)
wrong() {
  local task="$1" kind="$2" pass="$3" catch="$4" name
  shift 4
  name="$(basename "${!#}" .c)"
  echo "典型誤答 $task/$name ($kind)"
  bin="$work/$task-$name" ran="" failed=""
  if ! build "$bin" "$kind" "$@"; then
    problem "ビルドできない"
    return
  fi
  "cases_$task"
  if ! has "$ran" "$pass" || ! has "$ran" "$catch"; then
    problem "ケース名の間違い: $pass / $catch"
    return
  fi
  has "$failed" "$catch" || problem "$catch で落ちるはずが、通った"
  ! has "$failed" "$pass" || problem "$pass には通るはずが、落ちた"
  echo "  落ちたケース:${failed:- なし}"
}

if ! "$cc" --version >"$work/version" 2>&1; then
  echo "$cc を実行できません。コンパイラを入れてください (docs/c-native-environment.md)" >&2
  exit 1
fi
if command -v sw_vers >/dev/null; then
  echo "macOS $(sw_vers -productVersion) ($(sw_vers -buildVersion)), $(uname -m)"
else
  uname -srm
fi
head -n 1 "$work/version"
echo

cd "$here" || exit 1
solution scores scores/solution.c
wrong scores plain no-final-newline two scores/wrong-feof.c
wrong scores plain two fraction scores/wrong-integer-division.c
wrong scores sanitize two full-five scores/wrong-off-by-one.c
solution add add/solution.c
wrong add plain small trailing-letters add/wrong-atoi.c
wrong add sanitize small sum-overflow add/wrong-overflow.c
solution count_lines count-lines/main.c count-lines/lines.c
wrong count_lines plain three no-final-newline count-lines/main.c count-lines/wrong-newline-only.c
wrong count_lines plain three byte-ff count-lines/main.c count-lines/wrong-char-eof.c

echo
echo "生成物: $work"
if [ "$problems" -ne 0 ]; then
  echo "期待と違う結果が $problems 件ありました"
  exit 1
fi
echo "すべて期待どおりです"
