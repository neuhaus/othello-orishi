# Othello Orishi 織り師

Want to quickly analyse a match of othello? Orishi is a web version of the **analysis function 
of [Othello Sensei](https://github.com/borassi/othello-sensei)**.

Paste a game, let the WebAssembly Sensei engine analyze every position, and review
the result on the board, in the score graph, and in the per-player error counters.

![Othello Orishi showing a finished 60-move game](screenshot.png)

## Features

- **Full-game analysis** using Sensei's derivative-search engine and opening book.
  Analysis runs backwards from the last move, so the graph fills in as it goes.
- **Per-move evaluations on the board**, the best moves is written in gold.
- Check out the **score graph** for the whole game.
- **Cumulative error counters** for Black and White.
- **Import** a move sequence (for example `e6f4c3c4…`) or a board string with
  `X`/`O`/`-`.
- **Light and dark themes**
- Should work fine on **small screens**
- This app strives to be highly **accessible**.

## Run it locally

The engine uses WebAssembly threads, which need a cross-origin-isolated page.
The included `serve.json` gives [`serve`](https://github.com/vercel/serve) the
required `COOP`/`COEP` headers and lets it compress the engine bundle on the
fly:

```bash
cd othello-orishi
npx serve . --no-port-switching
```

Then open <http://localhost:3000/index.html>.

No build step is required to run the app.

### Static hosting

MIME types themselves. For nginx serving the app under `/othello-orishi/`:

```nginx
location /othello-orishi/ {
    root /var/www;
    try_files $uri $uri/ =404;

    add_header Cross-Origin-Opener-Policy same-origin always;
    add_header Cross-Origin-Embedder-Policy require-corp always;

    types {
        application/wasm wasm;
        application/octet-stream data;
    }

    gzip on;
    gzip_types application/wasm application/octet-stream
               text/javascript text/css text/html application/json image/svg+xml;
}
```

For Apache, enable the modules once (names and packages vary by distribution;
on Debian/Ubuntu):

```bash
sudo a2enmod headers mime rewrite deflate
# Optional, only for on-the-fly Brotli:
# sudo apt install libapache2-mod-brotli && sudo a2enmod brotli
sudo systemctl reload apache2
```

Put this in the site's `<Directory>` block (or an `.htaccess` with
`AllowOverride All`):

```apache
<Directory /var/www/othello-orishi>
    Require all granted

    # Needed for SharedArrayBuffer and wasm threads.
    Header always set Cross-Origin-Opener-Policy "same-origin"
    Header always set Cross-Origin-Embedder-Policy "require-corp"

    AddType application/wasm .wasm
    AddType application/octet-stream .data

    # gzip on the fly; this uses mod_deflate, not mod_brotli.
    AddOutputFilterByType DEFLATE application/wasm application/octet-stream \
        text/javascript text/css text/html application/json image/svg+xml
</Directory>
```

Use `tools/precompress.sh` to precompress the big data file with gzip and brotli.

```apache
<Directory /var/www/othello-orishi>
    Require all granted

    RewriteEngine On
    RewriteCond %{HTTP:Accept-Encoding} br
    RewriteCond %{REQUEST_FILENAME} !\.br$
    RewriteCond %{REQUEST_FILENAME}.br -f
    RewriteRule ^(.*)$ $1.br [L]

    RewriteCond %{HTTP:Accept-Encoding} gzip
    RewriteCond %{REQUEST_FILENAME} !\.gz$
    RewriteCond %{REQUEST_FILENAME}.gz -f
    RewriteRule ^(.*)$ $1.gz [L]

    AddEncoding br .br
    AddEncoding gzip .gz
    AddType application/wasm .wasm
    AddType application/octet-stream .data

    <FilesMatch "\.(br|gz)$">
        # Never compress what is already compressed.
        SetEnv no-gzip 1
        SetEnv no-brotli 1
        # Apache maps .br to the Breton language by default; clear that so a
        # screen reader does not act on it.
        Header always unset Content-Language
    </FilesMatch>

    <FilesMatch "\.(html|css|js|txt|json|svg|wasm|data)(\.(br|gz))?$">
        Header append Vary Accept-Encoding
    </FilesMatch>

    Header always set Cross-Origin-Opener-Policy "same-origin"
    Header always set Cross-Origin-Embedder-Policy "require-corp"
</Directory>
```

## Rebuilding the engine

The checked-in `sensei_wasm_generated.{js,wasm,data}` were built from
`othello-sensei` with two small additions, kept in
[`tools/sensei-web-bindings.patch`](tools/sensei-web-bindings.patch):

- `getMainLine()` — returns the analyzed main line as annotation objects.
- `isAnalyzing()` — exposes whether the engine is in analysis mode.

The patch also makes the `ui` library static for the WebAssembly target. With
recent Emscripten versions a `SHARED` library produces a separate `libui.so`
side module; the web app needs the single-file engine.

It loads the pattern evaluator and opening book on the main thread. Emscripten
proxies filesystem reads from pthreads through the main thread, which is
especially slow in Firefox; doing the initialisation on the main thread keeps
startup responsive.

It also makes a move played on the board the new primary line. Without that the
web UI kept reporting the previously analysed line, so entering moves manually
lost the evaluations of the earlier ones.

With an Emscripten SDK available (for example at `~/src/emsdk`):

```bash
cd ../othello-sensei
git apply ../othello-orishi/tools/sensei-web-bindings.patch
source ~/src/emsdk/emsdk_env.sh
emcmake cmake -S engine -B build -DANDROID=FALSE -DCMAKE_BUILD_TYPE=Release
cmake --build build --target wasm_bindings --parallel
```

Copy `installers/wasm/sensei_wasm_generated.{js,wasm,data}` into this directory,
then trim the preload package to the evaluator and book:

```bash
python3 tools/trim_wasm_assets.py
```

`trim_wasm_assets.py` keeps `/assets/pattern_evaluator.dat` and
`/assets/book/`, drops the unused Thor archive, XOT lists and icons, and rewrites
the Emscripten package offsets. It is idempotent.

## Credits

The engine, pattern evaluator, opening book and the original analysis concepts
are by **Michele Borassi** and the **[othello-sensei](https://github.com/borassi/othello-sensei)**
project. This repository is a web front end for that work and is distributed
under the same Apache 2.0 license; see [LICENSE](LICENSE).
