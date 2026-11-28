#!/bin/sh
#
# Pre-compress the static assets so the web server never compresses anything at
# request time. Writes a .br and a .gz next to each file; with the Apache config
# in README.md ("Serving pre-compressed files") those are served directly.
#
# Re-run after changing any asset, including after tools/trim_wasm_assets.py.
# Stale .br/.gz files would otherwise be served in place of the new original.
#
# Needs the brotli CLI for .br files (Debian: apt install brotli). Without it
# only .gz files are written, which still covers every browser.

set -eu
cd "$(dirname "$0")/.."

# Below ~1 KB compression is not worth an extra request-time stat().
MIN_BYTES=1024

if command -v brotli >/dev/null 2>&1; then
  HAVE_BROTLI=1
else
  HAVE_BROTLI=0
  echo "note: brotli not found, writing only .gz files" >&2
fi

file_size() {
  wc -c < "$1" | tr -d ' '
}

# Everything a browser fetches. The .data package dominates the total.
find . -maxdepth 1 -type f \
     \( -name '*.data' -o -name '*.wasm' -o -name '*.js' -o -name '*.css' \
        -o -name '*.html' -o -name '*.txt' -o -name '*.json' -o -name '*.svg' \) \
     | sort | while read -r f; do
  size=$(file_size "$f")
  [ "$size" -lt "$MIN_BYTES" ] && continue

  # -n keeps no filename/timestamp, so output is stable across runs.
  gzip -9 -n -c "$f" > "$f.gz"
  line=$(printf '%-32s %8s -> gz %8s' "${f#./}" "$size" "$(file_size "$f.gz")")

  if [ "$HAVE_BROTLI" = 1 ]; then
    # Quality 11 is slow but runs once, not per request.
    brotli -q 11 -f -o "$f.br" "$f"
    line="$line  br $(file_size "$f.br")"
  fi
  echo "$line"
done

echo
echo "Done. Deploy the .br/.gz files alongside the originals."
