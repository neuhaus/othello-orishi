# Othello Orishi 織り師

A web version of the **analysis function of [Othello Sensei](https://github.com/borassi/othello-sensei)**.

Paste a game, let the WebAssembly Sensei engine analyze every position, and review
the result on the board, in the score graph, and in the per-player error counters.
It is deliberately analysis-only: no archive browser, no play-against-Sensei mode,
just the part that answers “where did this game go wrong?”.

![Othello Orishi showing a finished 60-move game](screenshot.png)

## Features

- **Full-game analysis** using Sensei's derivative-search engine and opening book.
  Analysis runs backwards from the last move, so the graph fills in as it goes.
- **Per-move evaluations on the board**: every legal move is scored; the best move
  is outlined in gold.
- **Score graph** for the whole game, with the same convention as Sensei:
  positive is Black, negative is White. Click or drag to jump to a move.
- **Cumulative error counters** for Black and White, calculated from the change in
  evaluation after each move. Both players share one card below the board, split
  into two halves, with the move controls underneath.
- **Navigation** with the mouse, the move list, the arrow keys, Home/End, or the
  back/forward buttons in that card. Right-clicking the board goes back one move.
- **Import** a move sequence (for example `e6f4c3c4…`), a board string with
  `X`/`O`/`-`, or a game with spaces/newlines. “Load & analyze” starts the analysis
  immediately.
- **Copy sequence** and **New game**.
- **Responsive** layout: the board and sidebar stack on phones. On short
  laptop screens the board shrinks with the viewport height, so the whole
  board, its score card and the evaluation stay on screen without scrolling.
- **Light and dark themes**: the palette follows the operating system
  (`prefers-color-scheme`); the board keeps its felt-green look in both.
- **Analysis options** in the burger menu at the top right: opening-book toggle,
  board evaluations, analysis time per position, automatic evaluation after
  each move, and continuous refinement until the position is solved or you
  stop it. Options are remembered in `localStorage`.

## Accessibility

- **Keyboard**: `Tab` reaches every control; a skip link jumps straight to
  analysis. `←` / `→` review moves, `Home` / `End` jump to the ends, `A`
  starts analysis, and `Escape` stops it. The burger button exposes the
  analysis options as a popover; `Escape` closes it and returns focus.
- **Screen readers**: the board is a labelled group of buttons; each square
  announces its coordinate, disc, last-move marker, legal/best status and (for
  legal moves) its evaluation. The move list has per-move labels and
  `aria-current`, and a polite live region announces the current position,
  turn, legal-move count and best move.
- **Score graph**: focusable with a text label, and the same information is
  available in the move list and live region. The analysis progress uses a real
  `progressbar` role with `aria-valuenow` / `aria-valuetext`.
- **Typography**: body text is 16px and no functional text is below 12px.
  Secondary text was lightened to meet WCAG AA contrast on the dark panels.
- **Focus and motion**: 3px gold focus rings on every interactive element,
  `prefers-reduced-motion` support, `prefers-contrast: more` overrides, and
  forced-colors styles for the board and discs.
- **Small screens**: at 320px the board remains fully visible, evaluations
  switch to fewer decimals, and controls wrap instead of overlapping.

## Run it locally

The engine uses WebAssembly threads, which need a cross-origin-isolated page.
The included `serve.json` gives [`serve`](https://github.com/vercel/serve) the
required `COOP`/`COEP` headers and lets it compress the engine bundle on the
fly:

```bash
cd othello-orishi
npx serve . -l 8080 --no-port-switching
```

Then open <http://localhost:8080/index.html>. Without `-l 8080`, `serve` uses
port 3000.

`serve.json` also serves `sensei_wasm_generated.data` as `text/plain` so
`serve` compresses the 37 MB binary; the engine loads it as an `ArrayBuffer` and
does not use the MIME type.

No build step is required to run the app: `index.html`, `app.js`, `styles.css`,
the rules helper and the prebuilt engine artifacts are all static files.

### Static hosting

`coi-serviceworker.js` installs a service worker that supplies the cross-origin
isolation headers on hosts where you cannot set them yourself (for example
Codeberg Pages). The page loads the engine through it.

`serve.json` is only read by `npx serve`. Other servers need the headers and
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

For Apache:

```apache
<Directory /var/www/othello-orishi>
    Header always set Cross-Origin-Opener-Policy "same-origin"
    Header always set Cross-Origin-Embedder-Policy "require-corp"
    AddType application/wasm .wasm
    AddType application/octet-stream .data
    AddOutputFilterByType DEFLATE application/octet-stream application/wasm \
        text/javascript text/css text/html
</Directory>
```

The `.data` file must be served as a binary type and should be compressed; it is
37 MB raw. If you deploy precompressed `.gz`/`.br` files, regenerate or remove
them after copying new engine artifacts — a stale compressed engine file is
served in preference to the new one and prevents the engine from starting.

For a server that would otherwise compress the 37 MB data package on every
request, `tools/precompress.sh` writes `.br` and `.gz` files next to the assets.
The Apache/nginx rules are the same ones described in the
[Othello XOT Trainer README](../othello-xot-trainer/README.md#serving-pre-compressed-files).

## Using the analysis page

1. Paste a game into the **Transcript** box. A sequence such as
   `e6f4c3c4d3d6…` works; so does a 64-character `X`/`O`/`-` board.
2. Press **Load & analyze**. Analysis starts from the last position and walks back.
3. Watch the score graph fill in. **Stop** interrupts; **Analyze game** starts over.
4. Click a bar in the graph, a move in the move list, or use `←` / `→` to review
   the game. The board shows all legal moves with their evaluations, the best one
   outlined in gold.
5. The error counters show the total error up to the displayed move. At the end
   of the game they show the full-game totals.

The page opens on the standard starting position and is ready for a transcript.
Paste a game anywhere on the page (or into the text box) and analysis starts
automatically; the box is focused on desktop once the engine is ready. The
**Example** button loads a short 19-move demo if you want to see the UI filled in
immediately. The engine can analyze any legal Othello position, including a full
60-move game.

## How it works

The browser talks to the same C++ engine as the Flutter app. The engine wrapper
is `sensei_api.js`; `app.js` only keeps the UI in sync with it.

- `onSetBoard` paints the bitboards returned by the engine.
- `onUpdateAnnotations` receives the current position's children, reads the
  analyzed main line, and updates the graph and counters.
- `getMainLine()` is a small Embind addition (see below) that returns the
  annotations along `next_state_primary` as plain JS objects. This is what makes
  the score graph and the error totals possible without exposing raw tree
  pointers to JavaScript.
- `isAnalyzing()` lets the UI distinguish the “start of an analysis step”
  callback from the final completion callback.

Analysis uses `SENSEI_EVALUATES` mode, `max_time_analysis` seconds per position,
and the bundled opening book. The error calculation follows Sensei's
`GlobalAnnotationState.getErrors`: compare each move's score with the previous
one; a drop is Black's error, a rise is White's.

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

The board-preview rules helper and the initial project structure were adapted
from the **Othello XOT Trainer** web client.
