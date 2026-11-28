/*
 * Minimal Othello rules in plain JS.
 *
 * Used to paint a real XOT position on screen immediately, before the ~5 MB
 * WASM engine has finished loading. Squares are numbered exactly like the
 * Sensei engine (engine/board/bitpattern.h):
 *
 *   square = (7 - file) + (8 - rank) * 8      file a..h = 0..7, rank 1..8
 *
 * so a position computed here can be handed straight to the engine's square
 * indices and to the same DOM squares the engine drives.
 */

export const EMPTY = 0;
export const BLACK = 1;
export const WHITE = 2;

/** Sensei square index for a file (a=0..h=7) and rank (1..8). */
export function toIndex(file, rank) {
  return (7 - file) + (8 - rank) * 8;
}

/** File (a=0..h=7) of a Sensei square index. */
export function fileOf(index) {
  return 7 - (index % 8);
}

/** Rank (1..8, 1 = top row) of a Sensei square index. */
export function rankOf(index) {
  return 8 - Math.floor(index / 8);
}

/** "f5" -> square index. Returns -1 for anything unparseable. */
export function parseMove(move) {
  const file = move.charCodeAt(0) - 97;       // 'a'
  const rank = move.charCodeAt(1) - 48;       // '0'
  if (file < 0 || file > 7 || rank < 1 || rank > 8) return -1;
  return toIndex(file, rank);
}

const DIRECTIONS = [
  [-1, -1], [0, -1], [1, -1],
  [-1, 0],           [1, 0],
  [-1, 1],  [0, 1],  [1, 1]
];

/** The standard opening position: d4/e5 white, e4/d5 black, black to move. */
export function initialCells() {
  const cells = new Uint8Array(64);
  cells[toIndex(3, 4)] = WHITE;  // d4
  cells[toIndex(4, 4)] = BLACK;  // e4
  cells[toIndex(3, 5)] = BLACK;  // d5
  cells[toIndex(4, 5)] = WHITE;  // e5
  return cells;
}

/** Discs the given move would flip, or an empty array if the move is illegal. */
export function flipsFor(cells, index, color) {
  if (index < 0 || cells[index] !== EMPTY) return [];
  const other = color === BLACK ? WHITE : BLACK;
  const file = fileOf(index);
  const rank = rankOf(index);
  const flips = [];

  for (const [df, dr] of DIRECTIONS) {
    const line = [];
    let f = file + df;
    let r = rank + dr;
    while (f >= 0 && f <= 7 && r >= 1 && r <= 8) {
      const i = toIndex(f, r);
      if (cells[i] === other) {
        line.push(i);
      } else {
        // Only a line of opponent discs closed by our own disc flips.
        if (cells[i] === color) flips.push(...line);
        break;
      }
      f += df;
      r += dr;
    }
  }
  return flips;
}

export function legalMoves(cells, color) {
  const moves = [];
  for (let i = 0; i < 64; i++) {
    if (cells[i] === EMPTY && flipsFor(cells, i, color).length > 0) moves.push(i);
  }
  return moves;
}

/**
 * Replays a move sequence ("f5d6c4...") from the opening position.
 * Returns { cells, blackTurn, moves } or null if a move is illegal.
 */
export function positionAfter(sequence) {
  const cells = initialCells();
  let color = BLACK;
  const moves = [];

  for (let i = 0; i + 1 < sequence.length; i += 2) {
    const index = parseMove(sequence.slice(i, i + 2).toLowerCase());
    const flips = flipsFor(cells, index, color);
    if (flips.length === 0) return null;

    cells[index] = color;
    for (const f of flips) cells[f] = color;
    moves.push(index);

    // Skip the opponent if they have nothing to play, like the engine does.
    const other = color === BLACK ? WHITE : BLACK;
    color = legalMoves(cells, other).length > 0 ? other : color;
  }

  return { cells, blackTurn: color === BLACK, moves };
}
