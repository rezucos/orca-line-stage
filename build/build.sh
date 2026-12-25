#!/bin/sh
# Builds vendor/ from the npm packages below. Needed only to update them or to add a language.
set -eu

MONACO=0.58.0
SHIKI=4.8.2
ESBUILD=0.28.2

build=$(cd "$(dirname "$0")" && pwd)
vendor="$build/../vendor"

# npm works in a temporary folder: Orca does not load plugins with thousands of files.
temp=$(mktemp -d)
trap 'rm -rf "$temp"' EXIT
cp "$build/monaco.js" "$build/highlighting.js" "$temp"
cd "$temp"

npm init -y > /dev/null
npm install --ignore-scripts --no-audit --no-fund --silent \
  "esbuild@$ESBUILD" "monaco-editor@$MONACO" \
  "shiki@$SHIKI" "@shikijs/langs@$SHIKI" "@shikijs/themes@$SHIKI" "@shikijs/monaco@$SHIKI"

mkdir -p "$vendor"
node node_modules/esbuild/bin/esbuild monaco.js highlighting.js \
  --bundle --minify --format=esm --target=chrome130 --legal-comments=none \
  --loader:.ttf=file --asset-names='[name]' --outdir="$vendor"

cp node_modules/monaco-editor/LICENSE "$vendor/monaco.LICENSE.txt"
cp node_modules/monaco-editor/ThirdPartyNotices.txt "$vendor/monaco.ThirdPartyNotices.txt"
cp node_modules/shiki/LICENSE "$vendor/highlighting.LICENSE.txt"
