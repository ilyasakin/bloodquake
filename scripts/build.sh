#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
export PATH="$HOME/.blood/bin:$PATH"

BLOOD_BIN="${BLOOD:-}"
if [ -z "$BLOOD_BIN" ]; then
  if [ -x "/Users/ilyasakin/.blood/bin/blood" ]; then
    BLOOD_BIN="/Users/ilyasakin/.blood/bin/blood"
  elif [ -x "$HOME/.blood/bin/blood" ]; then
    BLOOD_BIN="$HOME/.blood/bin/blood"
  else
    BLOOD_BIN="blood"
  fi
fi

BUILD_MODE=""
for arg in "$@"; do
  case "$arg" in
    --release)
      BUILD_MODE="--release"
      ;;
    --dev)
      BUILD_MODE="--dev"
      ;;
    -h|--help)
      echo "Usage: $0 [--release | --dev]"
      exit 0
      ;;
    *)
      echo "ERROR: unknown argument: $arg" >&2
      echo "Usage: $0 [--release | --dev]" >&2
      exit 1
      ;;
  esac
done

mkdir -p "$ROOT/dist" "$ROOT/web"
cd "$ROOT"

echo "Building native CLI -> dist/bloodquake (${BUILD_MODE:-default})"
if [ -n "$BUILD_MODE" ]; then
  "$BLOOD_BIN" build bloodquake.cli.main "$BUILD_MODE" -o "$ROOT/dist/bloodquake"
else
  "$BLOOD_BIN" build bloodquake.cli.main -o "$ROOT/dist/bloodquake"
fi

echo "Building zero-import Wasm -> dist/bloodquake.wasm (${BUILD_MODE:-default})"
if [ -n "$BUILD_MODE" ]; then
  BLOOD_WASM_LD="$ROOT/scripts/wasm-ld" \
    "$BLOOD_BIN" build bloodquake.wasm "$BUILD_MODE" \
    --target wasm32-unknown-unknown --emit cdylib \
    -o "$ROOT/dist/bloodquake.wasm"
else
  BLOOD_WASM_LD="$ROOT/scripts/wasm-ld" \
    "$BLOOD_BIN" build bloodquake.wasm \
    --target wasm32-unknown-unknown --emit cdylib \
    -o "$ROOT/dist/bloodquake.wasm"
fi

echo "Verifying zero Wasm host imports..."
node -e '
const fs = require("fs");
const wasmPath = process.argv[1];
const bytes = fs.readFileSync(wasmPath);
const mod = new WebAssembly.Module(bytes);
const imports = WebAssembly.Module.imports(mod);
const exportsList = WebAssembly.Module.exports(mod);
if (imports.length !== 0) {
  console.error("ERROR: dist/bloodquake.wasm must have 0 Wasm host imports, found " + imports.length + ":");
  for (const imp of imports) {
    console.error("  " + imp.module + "." + imp.name + " (" + imp.kind + ")");
  }
  process.exit(1);
}
console.log("Verified 0 Wasm host imports (" + exportsList.length + " exports) in " + wasmPath);
' "$ROOT/dist/bloodquake.wasm"

cp "$ROOT/dist/bloodquake.wasm" "$ROOT/web/bloodquake.wasm"
ls -lh "$ROOT/dist/bloodquake" "$ROOT/dist/bloodquake.wasm" "$ROOT/web/bloodquake.wasm"
