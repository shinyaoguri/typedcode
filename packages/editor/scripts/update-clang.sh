#!/bin/bash
# Wasmer の最新版を調べて webc を取得する。公開と参照の更新は --publish のときだけ。
# 同じ版の再圧縮と手元の webc からの更新は README.md を参照。
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/../../.."
if [[ $# -gt 1 || ( $# -eq 1 && $1 != --publish ) ]]; then
  echo "Usage: $0 [--publish]" >&2
  exit 1
fi

VERSION=$(curl -fsS https://registry.wasmer.io/graphql \
  -H 'Content-Type: application/json' \
  -d '{"query":"{ getPackageVersion(name: \"syrusakbary/clang\") { version } }"}' |
  node -p 'JSON.parse(require("node:fs").readFileSync(0)).data.getPackageVersion.version')
CURRENT=$(node --input-type=module -e "import { CLANG_VERSION } from './packages/code-runtime/src/origins.ts'; console.log(CLANG_VERSION)")
echo "clang: $CURRENT -> $VERSION"
if [[ "$VERSION" == "$CURRENT" ]]; then
  echo "Already up to date."
  exit 0
fi

echo "https://wasmer.io/syrusakbary/clang で $VERSION の webc hash を確認してください。"
read -r -p "webc hash: " HASH
[[ "$HASH" =~ ^[a-zA-Z0-9_-]+$ ]] || exit 1
TEMP_DIR=$(mktemp -d)
trap 'rm -rf "$TEMP_DIR"' EXIT
curl -fsSL -o "$TEMP_DIR/clang.webc" "https://cdn.wasmer.io/webcimages/$HASH.webc"
node scripts/clang-asset.mjs "$VERSION" "$TEMP_DIR/clang.webc" "$@"
