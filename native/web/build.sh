#!/usr/bin/env bash
# 枠なしのシールの読み（native/detect）を WebAssembly にして public/cube-read.wasm に置く（gitignore。CI と GitHub Pages は
# .github/workflows/web-read.yml が作り、wasm-opt で小さくする）。swift 6.1 のコンパイラが要る:
#   docker run --rm -v "$PWD:/w" swift:6.1-noble /w/native/web/build.sh
set -euo pipefail
cd "$(dirname "$0")"
SDK=6.1-RELEASE-wasm32-unknown-wasi
URL=https://github.com/swiftwasm/swift/releases/download/swift-wasm-6.1-RELEASE/swift-wasm-6.1-RELEASE-wasm32-unknown-wasi.artifactbundle.zip
SUM=7550b4c77a55f4b637c376f5d192f297fe185607003a6212ad608276928db992
swift sdk list | grep -q "^$SDK" || swift sdk install "$URL" --checksum "$SUM"
swift build -c release --swift-sdk "$SDK" --product CubeWeb -Xcc -msimd128 -Xswiftc -Xcc -Xswiftc -msimd128 -Xswiftc -Ounchecked -Xlinker --strip-debug
mkdir -p ../../public
cp .build/release/CubeWeb.wasm ../../public/cube-read.wasm
ls -l ../../public/cube-read.wasm
