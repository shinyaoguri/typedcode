#!/bin/bash
# npm の @yowasp/clang の最新版を調べ、tarball から clang の bundle を作る。公開と参照の更新は --publish のときだけ。
# 同じ版の再圧縮と手元の tarball からの更新は README.md を参照。
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/../../.."
if [[ $# -gt 1 || ( $# -eq 1 && $1 != --publish ) ]]; then
  echo "Usage: $0 [--publish]" >&2
  exit 1
fi

VERSION=$(npm view @yowasp/clang version)
CURRENT=$(node --input-type=module -e "import { CLANG_VERSION } from './packages/code-runtime/src/origins.ts'; console.log(CLANG_VERSION)")
echo "clang: $CURRENT -> $VERSION"
if [[ "$VERSION" == "$CURRENT" ]]; then
  echo "Already up to date."
  exit 0
fi

TEMP_DIR=$(mktemp -d)
trap 'rm -rf "$TEMP_DIR"' EXIT
# npm が registry の integrity を照合する。install scripts は動かさない
FILE=$(npm pack "@yowasp/clang@$VERSION" --pack-destination "$TEMP_DIR" --ignore-scripts --json |
  node -p 'JSON.parse(require("node:fs").readFileSync(0))[0].filename')
node scripts/clang-asset.mjs "$VERSION" "$TEMP_DIR/$FILE" "$@"
