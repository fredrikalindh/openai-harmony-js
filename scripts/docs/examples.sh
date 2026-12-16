#!/usr/bin/env bash
# Packs this package, installs it into a scratch project and checks the docs' code examples there.
# Usage: bash scripts/docs/examples.sh [--update]   (--update rewrites the docs' output blocks)
# Needs Node 22.18 or later, which runs TypeScript by stripping its types.
set -euo pipefail
root=$(cd "$(dirname "$0")/../.." && pwd)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
(cd "$root" && npm run build --silent > /dev/null && npm pack --silent --ignore-scripts --pack-destination "$work" > /dev/null)
cd "$work"
npm init -y > /dev/null
npm install --silent --no-audit --no-fund "$work"/openai-harmony-js-*.tgz
node "$root/scripts/docs/check-examples.mjs" "$@"
