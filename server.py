
import gzip
import io
import os
import sys
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

# Serve this directory, no matter where the script was started from.
os.chdir(os.path.dirname(os.path.abspath(__file__)))

# Types worth compressing. The .data package and the .wasm binary are by far the
# biggest wins (the 37 MB package is mostly the evaluator + opening book).
COMPRESSIBLE_SUFFIXES = (
    '.data', '.wasm', '.js', '.css', '.html', '.txt', '.json', '.svg', '.map',
)
MIN_COMPRESS_BYTES = 1024

# path -> (mtime, size, gzipped bytes). Compressing pattern_evaluator.dat takes
# a moment, so never do it twice for the same file.
_gzip_cache = {}


def gzip_bytes(data):
  buf = io.BytesIO()
  # mtime=0 keeps the output byte-stable across runs.
  with gzip.GzipFile(fileobj=buf, mode='wb', compresslevel=6, mtime=0) as f:
    f.write(data)
  return buf.getvalue()


class WASMHandler(SimpleHTTPRequestHandler):
  # HTTP/1.1 so keep-alive works; we always send an exact Content-Length.
  protocol_version = 'HTTP/1.1'

  def end_headers(self):
    self.send_header("Cross-Origin-Opener-Policy", "same-origin")
    self.send_header("Cross-Origin-Embedder-Policy", "require-corp")
    self.send_header("Cache-Control", "no-store, must-revalidate")
    super().end_headers()

  def _gzipped_body(self):
    """Return gzipped bytes for the requested file, or None to serve it as-is."""
    if 'gzip' not in self.headers.get('Accept-Encoding', ''):
      return None
    path = self.translate_path(self.path)
    if not os.path.isfile(path) or not path.endswith(COMPRESSIBLE_SUFFIXES):
      return None
    stat = os.stat(path)
    if stat.st_size < MIN_COMPRESS_BYTES:
      return None

    key = (path, stat.st_mtime_ns, stat.st_size)
    body = _gzip_cache.get(key)
    if body is None:
      sys.stderr.write(f"compressing {os.path.basename(path)} ...\n")
      with open(path, 'rb') as f:
        body = gzip_bytes(f.read())
      _gzip_cache.clear()  # Only the current build is interesting.
      _gzip_cache[key] = body
      sys.stderr.write(
          f"  {stat.st_size / 1e6:.2f} MB -> {len(body) / 1e6:.2f} MB gzip\n")
    return body

  def _send_gzipped(self, body, head_only):
    self.send_response(200)
    self.send_header("Content-Type", self.guess_type(self.translate_path(self.path)))
    self.send_header("Content-Encoding", "gzip")
    self.send_header("Content-Length", str(len(body)))
    self.send_header("Vary", "Accept-Encoding")
    self.end_headers()
    if not head_only:
      self.wfile.write(body)

  def do_GET(self):
    body = self._gzipped_body()
    if body is None:
      return super().do_GET()
    self._send_gzipped(body, head_only=False)

  def do_HEAD(self):
    body = self._gzipped_body()
    if body is None:
      return super().do_HEAD()
    self._send_gzipped(body, head_only=True)


print("Serving on http://localhost:8080/index.html")
ThreadingHTTPServer(('localhost', 8080), WASMHandler).serve_forever()
