#!/usr/bin/env python3
"""Strip unused assets from the emscripten preload package.

The Sensei build (engine/wasm/CMakeLists.txt) preloads the whole assets/ tree
with `--preload-file`, which bundles ~13 MB the web analysis page never touches:

  assets/archive/  Thor game database (12.9 MB) - not used by Orishi
  assets/xot/      XOT opening lists  (0.3 MB)  - not used by Orishi
  assets/icons/    Flutter app icons  (0.07 MB) - unused on the web

This rewrites sensei_wasm_generated.data to keep the pattern evaluator and the
opening book, and patches the `{files:[...],remote_package_size:...}` metadata
in sensei_wasm_generated.js with the new offsets. Both the older
`loadPackage({...})` form and the current Emscripten form are supported.

The engine tolerates the missing directories: Book's constructor creates an
empty book (CreateFileIfNotExists / CreateEmptyFileWithDirectories) and Thor
iterates with GetAllFiles, which returns nothing for a missing directory.

Re-run after copying fresh build artifacts from othello-sensei. Idempotent:
running it twice is a no-op.

Usage: python3 tools/trim_wasm_assets.py [--dry-run]
"""

import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
JS = ROOT / "sensei_wasm_generated.js"
DATA = ROOT / "sensei_wasm_generated.data"

# Prefixes of packaged files to keep. Everything else is dropped.
KEEP = ("/assets/pattern_evaluator.dat", "/assets/book/")

FILES_RE = re.compile(r'\{files:\[(.*?)\],remote_package_size:(\d+)\}', re.S)
ENTRY_RE = re.compile(r'\{filename:"([^"]+)",start:(\d+),end:(\d+)\}')


def main() -> int:
    dry_run = "--dry-run" in sys.argv

    js = JS.read_text(encoding="utf-8", errors="surrogateescape")
    match = FILES_RE.search(js)
    if not match:
        print("error: could not find the loadPackage metadata in", JS.name)
        return 1

    entries = [(f, int(a), int(b)) for f, a, b in ENTRY_RE.findall(match.group(1))]
    if not entries:
        print("error: no file entries in the loadPackage metadata")
        return 1

    old_size = int(match.group(2))
    data = DATA.read_bytes()
    if len(data) != old_size:
        print(f"error: {DATA.name} is {len(data)} bytes, metadata says {old_size}")
        return 1

    kept = [e for e in entries if e[0].startswith(KEEP)]
    if not kept:
        print("error: KEEP matched nothing; refusing to write an empty package")
        return 1
    if len(kept) == len(entries):
        print("Nothing to strip - package already trimmed.")
        return 0

    new_data = bytearray()
    new_entries = []
    for name, start, end in kept:
        new_entries.append((name, len(new_data), len(new_data) + (end - start)))
        new_data += data[start:end]

    dropped = len(data) - len(new_data)
    print(f"keeping {len(kept)}/{len(entries)} files, "
          f"{len(data) / 1e6:.2f} MB -> {len(new_data) / 1e6:.2f} MB "
          f"(-{dropped / 1e6:.2f} MB)")
    for name, start, end in new_entries:
        print(f"  kept {(end - start) / 1e6:7.2f} MB  {name}")

    if dry_run:
        return 0

    files_js = ",".join(
        f'{{filename:"{name}",start:{start},end:{end}}}' for name, start, end in new_entries
    )
    js = (js[:match.start()]
          + f"{{files:[{files_js}],remote_package_size:{len(new_data)}}}"
          + js[match.end():])

    DATA.write_bytes(bytes(new_data))
    JS.write_text(js, encoding="utf-8", errors="surrogateescape")
    print(f"wrote {DATA.name} and patched {JS.name}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
