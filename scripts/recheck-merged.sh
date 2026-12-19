#!/usr/bin/env bash
# PR を新しい main に重ねた形で、check:fast と同じ検査を回し直す (#1155 / ADR-1155)。
#
# なぜ要るか: main の ruleset は PR に main の最新化を求めないので、必須チェックは「分岐した時点の
# main + PR」で通ればマージされる。互いを知らない 2 本の PR がそれぞれ緑でも、合わさった main は
# 誰も検査していない (#755 と #760 は、合わさって main の test を赤にした)。merge-recheck
# ワークフローが main の push のたびに、開いている PR ごとにこのスクリプトを回す。
#
# 判定:
#   - PR を main に merge できない (衝突) → 対象外 (GitHub がマージを止める)。終了コード 0
#   - 重ねた形で検査がすべて通る → 0
#   - 落ちた検査がある → main だけで同じ検査を回し直す。
#       main だけでも落ちる検査は main 自身の故障で、PR のせいにしない (main の CI が赤くなる)。
#       main だけなら通る検査が 1 つでもあれば、この PR が組み合わせで壊している → 1
#   - 使い方の誤り・git の失敗 → 2
#
# e2e は回さない。揺れで PR を止めないため。検査の一覧はここに持たず、package.json の
# `check:fast` を ` && ` で分けて 1 つずつ回す (一覧を二重に持つとずれる)。
#
# 使い方 (リポジトリのチェックアウトの上で。作業ツリーは書き換わる):
#   scripts/recheck-merged.sh <main の SHA> <PR の head (SHA か ref)>
# ワークフローでは、merge で PR 側の版に書き換わらないよう一時ディレクトリへ写してから起動する。
set -uo pipefail

if [ $# -ne 2 ]; then
  echo "使い方: scripts/recheck-merged.sh <main の SHA> <PR の head>" >&2
  exit 2
fi
main_sha=$1
pr_head=$2

# いまの作業ツリーの check:fast を 1 行 1 コマンドで出す。
list_checks() {
  node -e '
    const { scripts } = JSON.parse(require("node:fs").readFileSync("package.json", "utf8"));
    const checks = (scripts["check:fast"] ?? "").split(" && ").map((c) => c.trim()).filter(Boolean);
    if (checks.length === 0) { console.error("package.json に check:fast が無い"); process.exit(1); }
    console.log(checks.join("\n"));
  '
}

summary() {
  if [ -n "${GITHUB_STEP_SUMMARY:-}" ]; then
    printf '%s\n' "$@" >>"$GITHUB_STEP_SUMMARY"
  fi
}

# 依存を入れる。レジストリの一時障害で PR を止めないよう、1 度だけやり直す。
install() {
  npm ci --include=optional || npm ci --include=optional
}

# 引数の検査 (コマンド) を回し、落ちたものを FAILED に入れる。途中で止めず最後まで回す。
run_checks() {
  FAILED=()
  local c
  for c in "$@"; do
    echo "::group::$c"
    if bash -c "$c"; then
      echo "::endgroup::"
    else
      echo "::endgroup::"
      echo "NG: $c"
      FAILED+=("$c")
    fi
  done
}

git checkout -q -f --detach "$main_sha" || exit 2
if ! git -c user.name=merge-recheck -c user.email=merge-recheck@users.noreply.github.com \
  merge -q --no-edit --no-ff "$pr_head"; then
  git merge --abort 2>/dev/null
  echo "::notice::main と衝突するので検査しない (GitHub がマージを止める)"
  summary "衝突: main (\`${main_sha:0:7}\`) に merge できないので検査していない"
  exit 0
fi
merged_lock=$(git rev-parse HEAD:package-lock.json)

if ! install; then
  FAILED=(install)
else
  listed=$(list_checks) || exit 2
  checks=()
  while IFS= read -r line; do checks+=("$line"); done <<<"$listed"
  run_checks "${checks[@]}"
fi
if [ ${#FAILED[@]} -eq 0 ]; then
  echo "OK: main (${main_sha:0:7}) と合わせても検査はすべて通る"
  summary "OK: main (\`${main_sha:0:7}\`) と合わせても検査はすべて通る"
  exit 0
fi
merged_failed=("${FAILED[@]}")

# main だけで回し直し、main 自身の故障を PR のせいにしない。
git checkout -q -f --detach "$main_sha" || exit 2
if [ "$(git rev-parse HEAD:package-lock.json)" != "$merged_lock" ] || [ "${merged_failed[0]}" = install ]; then
  if ! install; then
    echo "::notice::main だけでも依存を入れられない。main 自身の故障として PR のせいにしない"
    summary "main だけでも依存を入れられないので判定しない"
    exit 0
  fi
fi
blamed=()
if [ "${merged_failed[0]}" = install ]; then
  # 重ねた形では依存を入れられず、main だけなら入る (上で確かめた)
  blamed=(install)
else
  run_checks "${merged_failed[@]}"
  for c in "${merged_failed[@]}"; do
    on_main=0
    for m in ${FAILED[@]+"${FAILED[@]}"}; do
      if [ "$m" = "$c" ]; then on_main=1; fi
    done
    if [ "$on_main" = 0 ]; then blamed+=("$c"); fi
  done
fi

if [ ${#blamed[@]} -eq 0 ]; then
  echo "::notice::落ちた検査 (${merged_failed[*]}) は main だけでも落ちる。main 自身の故障として PR のせいにしない"
  summary "main だけでも落ちる: ${merged_failed[*]} (PR のせいにしない)"
  exit 0
fi

echo "::error::main (${main_sha:0:7}) と合わせると落ち、main だけなら通る検査: ${blamed[*]}"
# shellcheck disable=SC2016 # バッククォートは Markdown のコード (展開しない)
summary "## 新しい main と合わせると落ちる検査" "" \
  "main (\`${main_sha:0:7}\`) だけなら通るが、この PR と合わせると落ちる:" "" \
  "$(printf -- '- `%s`\n' "${blamed[@]}")" "" \
  "(\`install\` は依存の導入 = \`npm ci\`)"
exit 1
