#!/usr/bin/env bash
set -eu
cd "$(dirname "$0")"
mkdir -p dist
GOOS=js GOARCH=wasm go build -mod=readonly -ldflags="-s -w" -o dist/lux.wasm ./core
cp "$(go env GOROOT)/lib/wasm/wasm_exec.js" node_modules/@ffmpeg/core/dist/esm/* src/* dist/
node_modules/.bin/esbuild src/media.js --bundle --format=esm --outfile=dist/media.js
(cd dist && zip -q -FS ../lux-chrome.zip ./*)
