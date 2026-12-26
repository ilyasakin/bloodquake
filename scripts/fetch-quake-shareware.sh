#!/usr/bin/env bash
set -euo pipefail

# Downloads the official Quake 1 Shareware v1.06 archive (quake106.zip),
# extracts ID1/PAK0.PAK from resource.1 (LHA), saves it to assets/pak0.pak,
# and verifies its canonical SHA-256 and PACK archive entries.
# Idempotent: skips download if a verified assets/pak0.pak is already present.

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
OUT_DIR="$REPO_ROOT/assets"
OUT_PAK="$OUT_DIR/pak0.pak"
EXPECTED_SHA256="35a9c55e5e5a284a159ad2a62e0e8def23d829561fe2f54eb402dbc0a9a946af"
EXPECTED_SIZE="18689235"
ZIP_URL="${QUAKE_SHAREWARE_URL:-https://archive.org/download/Quake_802/quake106.zip}"

sha256_of() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$1" | awk '{print $1}'
  else
    shasum -a 256 "$1" | awk '{print $1}'
  fi
}

verify_pak() {
  local path="$1"
  [ -f "$path" ] || return 1
  local size got
  size="$(wc -c < "$path" | tr -d ' ')"
  [ "$size" = "$EXPECTED_SIZE" ] || return 1
  got="$(sha256_of "$path")"
  [ "$got" = "$EXPECTED_SHA256" ] || return 1
  if command -v python3 >/dev/null 2>&1; then
    python3 - "$path" <<'PY'
import struct, sys

path = sys.argv[1]
with open(path, "rb") as f:
    header = f.read(12)
    if len(header) != 12:
        sys.exit(1)
    magic, dir_off, dir_len = struct.unpack("<4sII", header)
    if magic != b"PACK" or dir_len % 64 != 0:
        sys.exit(1)
    f.seek(dir_off)
    data = f.read(dir_len)
    if len(data) != dir_len:
        sys.exit(1)
    entries = set()
    has_wav = False
    for i in range(0, dir_len, 64):
        raw_name, off, sz = struct.unpack_from("<56sII", data, i)
        name = raw_name.split(b"\x00", 1)[0].decode("ascii", errors="replace").lower()
        entries.add(name)
        if name.startswith("sound/") and name.endswith(".wav"):
            has_wav = True
    required = {
        "gfx/palette.lmp",
        "gfx/colormap.lmp",
        "maps/start.bsp",
        "maps/e1m1.bsp",
        "progs/v_shot.mdl",
    }
    missing = required - entries
    if missing or not has_wav:
        sys.stderr.write(f"ERROR: pak0.pak missing entries: {sorted(missing)} has_wav={has_wav}\n")
        sys.exit(1)
PY
  fi
}

if verify_pak "$OUT_PAK"; then
  echo "Verified existing Quake 1 Shareware v1.06 PAK: $OUT_PAK ($EXPECTED_SIZE bytes, sha256=$EXPECTED_SHA256)"
  exit 0
fi

if [ -n "${QUAKE_CACHE_PAK:-}" ] && verify_pak "$QUAKE_CACHE_PAK"; then
  mkdir -p "$OUT_DIR"
  cp "$QUAKE_CACHE_PAK" "$OUT_PAK"
  echo "Copied verified Quake 1 Shareware v1.06 PAK from $QUAKE_CACHE_PAK -> $OUT_PAK"
  exit 0
fi

mkdir -p "$OUT_DIR"
TMP_DIR="$(mktemp -d "${TMPDIR:-/tmp}/quake106-fetch.XXXXXX")"
cleanup() {
  rm -rf "$TMP_DIR"
}
trap cleanup EXIT

echo "Downloading Quake 1 Shareware v1.06 (quake106.zip) from ${ZIP_URL}..."
curl -fsSL --max-time 180 "$ZIP_URL" -o "$TMP_DIR/quake106.zip"

echo "Extracting resource.1 from quake106.zip..."
if command -v bsdtar >/dev/null 2>&1; then
  bsdtar -xf "$TMP_DIR/quake106.zip" -C "$TMP_DIR"
elif command -v unzip >/dev/null 2>&1; then
  unzip -q "$TMP_DIR/quake106.zip" -d "$TMP_DIR"
else
  echo "ERROR: need bsdtar or unzip to extract quake106.zip" >&2
  exit 1
fi

RESOURCE1="$(find "$TMP_DIR" -iname "resource.1" | head -n 1)"
if [ -z "$RESOURCE1" ]; then
  echo "ERROR: resource.1 not found inside quake106.zip" >&2
  exit 1
fi

echo "Extracting ID1/PAK0.PAK from resource.1 (LHA)..."
mkdir -p "$TMP_DIR/lha"
if command -v bsdtar >/dev/null 2>&1; then
  bsdtar -xf "$RESOURCE1" -C "$TMP_DIR/lha" ID1/PAK0.PAK 2>/dev/null \
    || bsdtar -xf "$RESOURCE1" -C "$TMP_DIR/lha"
elif command -v lha >/dev/null 2>&1; then
  (cd "$TMP_DIR/lha" && lha xq "$RESOURCE1")
elif command -v 7z >/dev/null 2>&1; then
  7z x -y -o"$TMP_DIR/lha" "$RESOURCE1" >/dev/null
elif command -v unar >/dev/null 2>&1; then
  unar -q -o "$TMP_DIR/lha" "$RESOURCE1"
else
  echo "ERROR: need bsdtar, lha, 7z, or unar to extract LHA archive resource.1" >&2
  exit 1
fi

FOUND_PAK="$(find "$TMP_DIR/lha" -iname "pak0.pak" | head -n 1)"
if [ -z "$FOUND_PAK" ] || ! verify_pak "$FOUND_PAK"; then
  echo "ERROR: extracted pak0.pak failed SHA-256 or PACK verification (expected sha256=$EXPECTED_SHA256)" >&2
  exit 1
fi

mv "$FOUND_PAK" "$OUT_PAK"
echo "Saved verified Quake 1 Shareware v1.06 PAK: $OUT_PAK ($EXPECTED_SIZE bytes, sha256=$EXPECTED_SHA256)"
