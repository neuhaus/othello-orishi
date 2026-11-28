/*
 * Othello Orishi — web analysis controller.
 *
 * The heavy lifting (evaluation of positions, the opening book, the search)
 * is done by Michele Borassi's Othello Sensei engine compiled to WebAssembly.
 * This file only keeps the game tree's presentation in sync with the engine:
 * it paints the board, follows analysis progress, and draws the score graph.
 */

import {
  BLACK,
  WHITE,
  initialCells,
  parseMove,
  flipsFor,
  legalMoves,
  toIndex,
  fileOf,
  rankOf,
} from './othello_rules.js';

const PASS_MOVE = 64;
const NO_MOVE = 255;
const SETUP_MOVE = 66;

// As in Sensei's "Highlight distance from best move" preference: every move
// within this many disks of the best evaluation gets the best-move colour.
const BEST_MOVE_DELTA = 1.0;

// A short, fully legal game used as the first thing on screen. It is long
// enough to show errors and a graph, short enough to analyze in a few seconds.
const SAMPLE_SEQUENCE = 'c4c5c6c3d3e3f5b5e2f3d2e6g2c7a5g5e7f1e1';

const compactFormatter = new Intl.NumberFormat('en-US', {
  notation: 'compact',
  maximumFractionDigits: 1,
});

const $ = (id) => document.getElementById(id);

// Add ?debug=1 to log where engine startup time goes.
const DEBUG = new URLSearchParams(window.location.search).has('debug');
const bootAt = performance.now();
const debugSeen = new Set();
function debugTime(label, extra) {
  if (!DEBUG) return;
  console.info(`[orishi] ${label}: ${Math.round(performance.now() - bootAt)} ms`, extra ?? '');
}

const els = {
  board: $('board'),
  boardLive: $('board-live'),
  engineStatus: $('engine-status'),
  engineStatusText: $('engine-status-text'),
  engineStatusElapsed: $('engine-status-elapsed'),
  btnAnalyze: $('btn-analyze'),
  btnStop: $('btn-stop'),
  btnSettings: $('btn-settings'),
  settingsMenu: $('settings-menu'),
  btnFirst: $('btn-first'),
  btnUndo: $('btn-undo'),
  btnRedo: $('btn-redo'),
  btnLast: $('btn-last'),
  btnLoad: $('btn-load'),
  btnCopy: $('btn-copy'),
  btnNew: $('btn-new'),
  btnExample: $('btn-example'),
  sequenceInput: $('sequence-input'),
  sequenceMeta: $('sequence-meta'),
  moveList: $('move-list'),
  evalBig: $('eval-big'),
  evalBadge: $('eval-badge'),
  bestMove: $('best-move'),
  toMove: $('to-move'),
  factMove: $('fact-move'),
  empties: $('empties'),
  blackCount: $('black-count'),
  whiteCount: $('white-count'),
  blackError: $('black-error'),
  whiteError: $('white-error'),
  playerBlack: $('player-black'),
  playerWhite: $('player-white'),
  progress: $('analysis-progress'),
  progressText: $('progress-text'),
  progressPercent: $('progress-percent'),
  progressFill: $('progress-fill'),
  statPositions: $('stat-positions'),
  statSpeed: $('stat-speed'),
  statTime: $('stat-time'),
  statAnalyzed: $('stat-analyzed'),
  graphCanvas: $('score-graph'),
  graphTooltip: $('graph-tooltip'),
  toast: $('toast'),
  settingTime: $('setting-time'),
  settingBook: $('setting-book'),
  settingEvals: $('setting-evals'),
  settingMoveEval: $('setting-move-eval'),
  settingContinuous: $('setting-continuous'),
};

const state = {
  api: null,
  ready: false,
  mode: 'idle', // idle | evaluating | analyzing
  threadId: 0,
  board: {
    player: 0n,
    opponent: 0n,
    blackTurn: true,
    lastMove: 65,
  },
  line: [],
  nodesByDepth: new Map(),
  children: [],
  current: null,
  currentDepth: 0,
  maxDepth: 0,
  scores: [],
  moves: [],
  bookAtDepth: [],
  fullSequence: '',
  sequence: '',
  analysisTime: 0.25,
  useBook: true,
  continuous: true,
  evalMoves: true,
  showEvals: true,
  toastTimer: null,
  graphDrag: false,
  graphDragAt: 0,
  graphGeometry: null,
  pendingGame: null,
  scriptWarning: null,
  oneShot: false,
  oneShotStatus: 'done',
  moveListKey: '',
  suppressRender: false,
  hasPosition: false,
  startup: {
    active: false,
    startedAt: 0,
    timer: null,
    kind: 'loading',
    pill: '',
    showElapsed: true,
    lastPill: '',
  },
};

let squareEls = [];

/* ------------------------------------------------------------------ board */

function createBoard() {
  const fragment = document.createDocumentFragment();
  squareEls = new Array(64);

  for (let rank = 1; rank <= 8; rank++) {
    for (let file = 0; file < 8; file++) {
      const index = toIndex(file, rank);
      const square = document.createElement('button');
      square.type = 'button';
      square.className = 'square';
      square.dataset.index = String(index);
      square.disabled = true;
      square.setAttribute('aria-label', squareLabel(index) + ', empty');

      const disk = document.createElement('span');
      disk.className = 'disk';

      const evalLabel = document.createElement('span');
      evalLabel.className = 'eval';
      evalLabel.setAttribute('aria-hidden', 'true');

      square.append(disk, evalLabel);
      square.addEventListener('click', () => handleSquareClick(index));
      square.addEventListener('contextmenu', (event) => {
        event.preventDefault();
        goToDepth(state.currentDepth - 1);
      });

      squareEls[index] = square;
      fragment.appendChild(square);
    }
  }

  els.board.appendChild(fragment);
}

function paintInitialBoard() {
  const cells = initialCells();
  for (let index = 0; index < 64; index++) {
    const disk = squareEls[index]?.firstElementChild;
    if (!disk) continue;
    disk.className = 'disk';
    if (cells[index] === BLACK) disk.classList.add('black');
    else if (cells[index] === WHITE) disk.classList.add('white');
  }
  updateCounters();
}

function paintBoard() {
  const { player, opponent, blackTurn, lastMove } = state.board;
  const blackBits = blackTurn ? player : opponent;
  const whiteBits = blackTurn ? opponent : player;

  for (let index = 0; index < 64; index++) {
    const square = squareEls[index];
    if (!square) continue;
    const disk = square.firstElementChild;
    const evalLabel = square.lastElementChild;
    square.classList.remove('playable', 'best', 'top', 'next-move');
    delete square.dataset.eval;
    if (evalLabel) evalLabel.textContent = '';
    const bit = 1n << BigInt(index);
    const isBlack = (blackBits & bit) !== 0n;
    const isWhite = (whiteBits & bit) !== 0n;

    disk.className = 'disk';
    if (isBlack) disk.classList.add('black');
    else if (isWhite) disk.classList.add('white');

    if (index === lastMove) {
      disk.classList.add('last');
    } else {
      disk.classList.remove('last');
    }
    updateSquareAria(index, isBlack, isWhite);
  }

  updateCounters();
  updateTurnChips();
  updateBoardAria();
}

function updateCounters() {
  const { player, opponent, blackTurn } = state.board;
  const blackBits = blackTurn ? player : opponent;
  const whiteBits = blackTurn ? opponent : player;
  const black = popcount(blackBits);
  const white = popcount(whiteBits);
  els.blackCount.textContent = String(black);
  els.whiteCount.textContent = String(white);
  els.empties.textContent = String(64 - black - white);
}

function isGameOver() {
  const empties = 64 - popcount(state.board.player | state.board.opponent);
  return empties === 0 || state.current?.provenance === 6;
}

function scoreLine() {
  return `Black ${els.blackCount.textContent} – White ${els.whiteCount.textContent}`;
}

function updateTurnChips() {
  const gameOver = isGameOver();
  const blackTurn = state.current?.black_turn ?? state.board.blackTurn;
  els.playerBlack.classList.toggle('is-to-move', !gameOver && blackTurn);
  els.playerWhite.classList.toggle('is-to-move', !gameOver && !blackTurn);
  els.toMove.textContent = gameOver ? 'Game over' : blackTurn ? 'Black' : 'White';
}

function updateSquareAria(index, isBlack, isWhite) {
  const square = squareEls[index];
  if (!square) return;
  const parts = [squareLabel(index)];
  if (isBlack) parts.push('black disc');
  else if (isWhite) parts.push('white disc');
  else parts.push('empty');
  if (square.firstElementChild?.classList.contains('last')) parts.push('last move');
  if (square.classList.contains('playable')) parts.push('legal move');
  if (square.classList.contains('next-move')) parts.push('move played');
  if (square.classList.contains('top')) parts.push('best move');
  else if (square.classList.contains('best')) parts.push('one of the best moves');
  if (square.dataset.eval !== undefined) {
    const value = Number(square.dataset.eval);
    const turn = state.current?.black_turn ?? state.board.blackTurn;
    if (Number.isFinite(value)) {
      parts.push(`evaluation ${spokenEval(value)} for ${turn ? 'Black' : 'White'}`);
    }
  }
  square.setAttribute('aria-label', parts.join(', '));
}

function updateBoardAria() {
  if (!els.board) return;
  const gameOver = isGameOver();
  const turn = state.current?.black_turn ?? state.board.blackTurn;
  const legal = legalMoveCount();
  const turnText = gameOver ? 'game over' : `${turn ? 'Black' : 'White'} to move`;
  els.board.setAttribute(
    'aria-label',
    `Othello board, move ${state.currentDepth} of ${state.maxDepth}, ${turnText}, ` +
      `${legal} legal ${legal === 1 ? 'move' : 'moves'}`,
  );
}

let announcedPosition = '';

function announcePosition() {
  if (!els.boardLive || state.mode === 'analyzing') return;
  const key = `${state.currentDepth}|${state.maxDepth}|${isGameOver()}|${legalMoveCount()}`;
  if (key === announcedPosition) return;
  announcedPosition = key;

  const legal = legalMoveCount();
  const turn = state.current?.black_turn ?? state.board.blackTurn;
  let text = isGameOver()
    ? `Move ${state.currentDepth} of ${state.maxDepth}. Game over. ${scoreLine()}.`
    : `Move ${state.currentDepth} of ${state.maxDepth}. ${turn ? 'Black' : 'White'} to move. ` +
      `${legal} legal ${legal === 1 ? 'move' : 'moves'}.`;
  const best = bestMove();
  if (best && !isGameOver()) {
    text += ` Best move ${squareLabel(best.move)}, evaluation ${spokenEval(best.value)} for ${turn ? 'Black' : 'White'}.`;
  }
  els.boardLive.textContent = text;
}

/* ------------------------------------------------------------ annotations */

function boardCells() {
  const cells = new Uint8Array(64);
  const board = state.board;
  if (!board) return cells;
  const blackBits = board.blackTurn ? board.player : board.opponent;
  const whiteBits = board.blackTurn ? board.opponent : board.player;
  for (let index = 0; index < 64; index++) {
    const bit = 1n << BigInt(index);
    if ((blackBits & bit) !== 0n) cells[index] = BLACK;
    else if ((whiteBits & bit) !== 0n) cells[index] = WHITE;
  }
  return cells;
}

function paintAnnotations() {
  const evaluations = new Map();
  for (const child of state.children) {
    if (!child?.valid || !Array.isArray(child.moves)) continue;
    const value = -child.eval;
    for (let i = 0; i < child.num_moves; i++) {
      const move = child.moves[i];
      if (move >= 0 && move < 64) evaluations.set(move, value);
    }
  }

  const best = evaluations.size > 0 ? Math.max(...evaluations.values()) : null;
  // While the engine walks the game, each step repaints the board. Showing the
  // evaluations there makes the numbers flicker, so keep the board clean until
  // the analysis stops or the reader navigates.
  const analyzing = state.mode === 'analyzing';
  // The board is playable as soon as the position is known: the local rules
  // decide which squares are legal, so the first evaluation does not hold up
  // the reader. Evaluations only add the numbers and the best-move ring.
  const color = state.board?.blackTurn ? BLACK : WHITE;
  const legal = new Set(legalMoves(boardCells(), color));
  // The move that was actually played from this position. Sensei highlights it
  // so the reader can compare it with the engine's best move.
  const nextMove =
    state.currentDepth < state.maxDepth ? state.moves[state.currentDepth + 1] : undefined;

  for (let index = 0; index < 64; index++) {
    const square = squareEls[index];
    if (!square) continue;
    const evalLabel = square.lastElementChild;
    const value = evaluations.get(index);

    square.classList.remove('playable', 'best', 'top', 'next-move');
    evalLabel.textContent = '';

    if (!legal.has(index)) {
      square.disabled = true;
      delete square.dataset.eval;
    } else {
      square.classList.add('playable');
      square.disabled = false;
      if (!analyzing && index === nextMove) {
        square.classList.add('next-move');
      }
      if (value !== undefined) {
        square.dataset.eval = String(value);
        // With board evaluations off, leave legal squares unmarked as well:
        // the numbers, the dots and the best-move ring are all annotations.
        if (!analyzing && state.showEvals) {
          evalLabel.textContent = formatBoardEval(value);
          if (best !== null && value > best - BEST_MOVE_DELTA) {
            square.classList.add('best');
            if (Math.abs(value - best) < 1e-5) square.classList.add('top');
          }
        }
      } else {
        delete square.dataset.eval;
      }
    }
    updateSquareAria(
      index,
      square.firstElementChild.classList.contains('black'),
      square.firstElementChild.classList.contains('white'),
    );
  }
  updateBoardAria();
}

function refreshAnnotations() {
  if (!state.api || !state.ready) return;
  try {
    const line = state.api.getMainLine();
    if (Array.isArray(line)) state.line = line;
  } catch (error) {
    console.error('getMainLine failed', error);
  }

  let current = null;
  let children = [];
  try {
    current = state.api.getCurrentEvaluation(state.threadId);
    children = state.api.getChildrenEvaluations(state.threadId) || [];
  } catch (error) {
    console.error('annotation refresh failed', error);
  }

  if (current) {
    state.current = current;
    state.currentDepth = current.depth_no_pass ?? state.currentDepth;
  }
  if (Array.isArray(children)) state.children = children;

  recomputeLine();
  if (!state.current) {
    // Without a running search there is no per-thread annotation for the
    // current node, but the analysed line may already hold its evaluation (for
    // example a book move scored while its parent was searched). Showing that
    // costs no CPU.
    const cached = state.nodesByDepth.get(state.currentDepth);
    if (cached?.valid) state.current = cached;
  }
  paintAnnotations();
  renderEvaluation();
  renderErrors();
  renderStats();
  renderGraph();
  renderMoveList();
  updatePositionLabel();
  updateNavigation();
  updateSequenceMeta();
  setProgress();
}

/* ------------------------------------------------------------- line model */

function recomputeLine() {
  // A pasted board is stored as a synthetic root plus a setup child. The root
  // is not a real game position, so keep the setup position as depth 0.
  if (
    state.line.length > 1 &&
    Array.isArray(state.line[1]?.moves) &&
    state.line[1].moves[0] === SETUP_MOVE
  ) {
    state.line = state.line.slice(1);
  }

  const scores = [];
  const moves = [];
  const bookAtDepth = [];
  const nodesByDepth = new Map();
  let maxDepth = 0;

  for (const node of state.line) {
    if (!node) continue;
    const depth = Number(node.depth_no_pass ?? 0);
    const move = Array.isArray(node.moves) ? node.moves[0] : undefined;
    if (move === PASS_MOVE) continue;

    if (move !== undefined && move !== SETUP_MOVE) {
      moves[depth] = move >= 0 && move < 64 ? move : null;
    }
    const evalBlack = node.valid
      ? node.eval_best_line * (node.black_turn ? 1 : -1)
      : null;
    scores[depth] = Number.isFinite(evalBlack) ? evalBlack : null;
    bookAtDepth[depth] =
      node.provenance === 1 || node.provenance === 4 || node.provenance === 5;
    nodesByDepth.set(depth, node);
    maxDepth = Math.max(maxDepth, depth);
  }

  state.scores = scores;
  state.moves = moves;
  state.bookAtDepth = bookAtDepth;
  state.nodesByDepth = nodesByDepth;
  state.maxDepth = maxDepth;

  let sequence = '';
  for (let depth = 1; depth <= maxDepth; depth++) {
    if (state.moves[depth] !== undefined && state.moves[depth] !== null) {
      sequence += squareName(state.moves[depth]);
    }
  }
  state.fullSequence = sequence;

  if (state.currentDepth > maxDepth) state.currentDepth = maxDepth;
  if (state.currentDepth < 0) state.currentDepth = 0;
}

/* ---------------------------------------------------------------- numbers */

function popcount(value) {
  // Bitboards are uint64_t. A full board can have bit 63 set, which arrives
  // from WebAssembly as a negative BigInt unless it is reinterpreted; the
  // `bits &= bits - 1` loop would then never terminate.
  let bits = BigInt.asUintN(64, BigInt(value));
  let count = 0;
  while (bits !== 0n) {
    bits &= bits - 1n;
    count++;
  }
  return count;
}

function squareName(index) {
  return String.fromCharCode(97 + fileOf(index)) + rankOf(index);
}

function squareLabel(index) {
  return String.fromCharCode(65 + fileOf(index)) + rankOf(index);
}

function formatBoardEval(value) {
  if (!Number.isFinite(value)) return '';
  // Sensei's board format: a leading sign and always two decimals. A value
  // that rounds to zero is shown as +0.00 rather than -0.00.
  const text = Math.abs(value).toFixed(2);
  return `${value < 0 && text !== '0.00' ? '-' : '+'}${text}`;
}

function spokenEval(value) {
  if (!Number.isFinite(value)) return 'not analyzed';
  if (Math.abs(value) < 0.005) return 'even';
  return `${value > 0 ? 'plus' : 'minus'} ${Math.abs(value).toFixed(2)}`;
}

function legalMoveCount() {
  return squareEls.filter((square) => square?.classList.contains('playable')).length;
}

function formatEval(value) {
  if (value === null || value === undefined || !Number.isFinite(value)) return '';
  if (Math.abs(value) < 0.005) return '0.00';
  return `${value > 0 ? '+' : '-'}${Math.abs(value).toFixed(2)}`;
}

function formatEvalBig(value) {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return { text: '—', cls: 'is-even', badge: '—' };
  }
  if (Math.abs(value) < 0.005) {
    return { text: 'Even', cls: 'is-even', badge: '=' };
  }
  if (value > 0) {
    return { text: `B +${value.toFixed(2)}`, cls: 'is-black', badge: 'B' };
  }
  return { text: `W +${Math.abs(value).toFixed(2)}`, cls: 'is-white', badge: 'W' };
}

function formatCompact(value) {
  const number = typeof value === 'bigint' ? Number(value) : value;
  if (!Number.isFinite(number) || number <= 0) return '—';
  return compactFormatter.format(number);
}

/* ------------------------------------------------------------------- eval */

function renderEvaluation() {
  const current = state.current;
  const evalBlack = current?.valid
    ? current.eval_best_line * (current.black_turn ? 1 : -1)
    : null;
  const formatted = formatEvalBig(evalBlack);

  els.evalBig.textContent = formatted.text;
  els.evalBig.className = `eval-big ${formatted.cls}`;
  els.evalBadge.textContent = formatted.badge;
  els.evalBadge.className = `eval-badge ${formatted.cls}`;

  const best = bestMove();
  els.bestMove.textContent = isGameOver() ? 'Game over' : best ? `${squareName(best.move)} (${formatEval(best.value)})` : '—';
}

function renderErrors() {
  // Same accounting as Sensei: compare each move's evaluation with the one
  // before it. A drop is an error for Black, a rise an error for White.
  // Missing evaluations (analysis still running) make the result a lower bound.
  const limit = Math.min(state.currentDepth, state.scores.length - 1);
  let errorBlack = 0;
  let errorWhite = 0;
  let gap = false;
  let previous = Number.isFinite(state.scores[0]) ? state.scores[0] : 0;

  for (let depth = 1; depth <= limit; depth++) {
    const score = state.scores[depth];
    if (!Number.isFinite(score)) {
      gap = true;
      continue;
    }
    const difference = score - previous;
    if (difference > 0) errorWhite += difference;
    else errorBlack -= difference;
    previous = score;
  }

  const prefix = gap ? '≥' : '';
  els.blackError.textContent = `${prefix}${errorBlack.toFixed(2)}`;
  els.whiteError.textContent = `${prefix}${errorWhite.toFixed(2)}`;
}

function bestMove() {
  let best = null;
  for (const child of state.children) {
    if (!child?.valid || !Array.isArray(child.moves)) continue;
    for (let i = 0; i < child.num_moves; i++) {
      const move = child.moves[i];
      if (move < 0 || move >= 64) continue;
      const value = -child.eval;
      if (!best || value > best.value) best = { move, value };
    }
  }
  return best;
}

/* ------------------------------------------------------------------ stats */

function renderStats() {
  let positions = 0n;
  let positionsBook = 0n;
  let seconds = 0;
  for (const child of state.children) {
    if (!child) continue;
    positions += BigInt(child.descendants ?? 0);
    positionsBook += BigInt(child.descendants_book ?? 0);
    seconds += Number(child.seconds ?? 0);
  }

  const total = positions + positionsBook;
  els.statPositions.textContent = total > 0n ? formatCompact(total) : '—';
  els.statSpeed.textContent =
    seconds > 0 && positions > 0n
      ? `${formatCompact(Number(positions) / seconds)}/s`
      : '—';
  if (positionsBook > 0n) {
    els.statTime.textContent = positions > 0n ? 'Book + Eval' : 'Book';
  } else if (positions > 0n) {
    els.statTime.textContent = `${seconds.toFixed(2)} s`;
  } else {
    els.statTime.textContent = '—';
  }

  const totalNodes = state.line.length;
  const analyzed = state.line.filter((node) => node?.valid).length;
  els.statAnalyzed.textContent = `${analyzed} / ${totalNodes}`;
}

/* ------------------------------------------------------------------ graph */

// The graph is drawn on a canvas, so it cannot use CSS variables directly.
// Read the theme tokens once per theme and re-render when the OS theme flips.
const themeQuery = window.matchMedia('(prefers-color-scheme: light)');
let graphPaletteCache = null;

function graphPalette() {
  if (graphPaletteCache) return graphPaletteCache;
  const styles = getComputedStyle(document.documentElement);
  const read = (name, fallback) => styles.getPropertyValue(name).trim() || fallback;
  graphPaletteCache = {
    gridStrong: read('--graph-grid-strong', 'rgba(190, 205, 225, 0.24)'),
    gridSoft: read('--graph-grid-soft', 'rgba(190, 205, 225, 0.08)'),
    labelStrong: read('--graph-label-strong', 'rgba(190, 205, 225, 0.62)'),
    label: read('--graph-label', 'rgba(147, 160, 179, 0.5)'),
    axis: read('--graph-axis', 'rgba(147, 160, 179, 0.45)'),
    column: read('--graph-column', 'rgba(224, 185, 109, 0.075)'),
    idle: read('--graph-idle', 'rgba(147, 160, 179, 0.22)'),
    currentFill: read('--graph-current-fill', '#e0b96d'),
    currentStroke: read('--graph-current-stroke', '#f3d596'),
    blackFill: read('--graph-black-fill', '#dbe5f1'),
    blackStroke: read('--graph-black-stroke', '#f4f8fd'),
    whiteFill: read('--graph-white-fill', '#364052'),
    whiteStroke: read('--graph-white-stroke', '#7f8da2'),
    evenFill: read('--graph-even-fill', '#7f8da2'),
    evenStroke: read('--graph-even-stroke', '#a8b5c7'),
  };
  return graphPaletteCache;
}

function renderGraph() {
  const canvas = els.graphCanvas;
  if (!canvas) return;
  const rect = canvas.getBoundingClientRect();
  if (rect.width === 0 || rect.height === 0) return;

  const dpr = window.devicePixelRatio || 1;
  if (canvas.width !== Math.round(rect.width * dpr) || canvas.height !== Math.round(rect.height * dpr)) {
    canvas.width = Math.round(rect.width * dpr);
    canvas.height = Math.round(rect.height * dpr);
  }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, rect.width, rect.height);

  const left = 38;
  const right = 8;
  const top = 10;
  const bottom = 20;
  const width = Math.max(1, rect.width - left - right);
  const height = Math.max(1, rect.height - top - bottom);
  const slots = Math.max(61, state.maxDepth + 1);
  const step = width / slots;
  const barWidth = Math.max(1.6, step * 0.68);

  let maxAbs = 10;
  for (const score of state.scores) {
    if (Number.isFinite(score)) maxAbs = Math.max(maxAbs, Math.abs(score));
  }
  const maxY = Math.ceil(maxAbs / 10) * 10;
  const zeroY = top + height / 2;
  const valueToY = (value) => zeroY - (value / maxY) * (height / 2);

  state.graphGeometry = { left, right, top, bottom, width, height, slots, step, zeroY, maxY, maxAbs };

  const currentScore = state.scores[state.currentDepth];
  const currentEval = Number.isFinite(currentScore)
    ? `evaluation ${spokenEval(currentScore)}`
    : 'not analyzed';
  canvas.setAttribute(
    'aria-label',
    `Score graph, move ${state.currentDepth} of ${state.maxDepth}, ` +
      `${currentEval}${Number.isFinite(currentScore) ? ' for Black' : ''}`,
  );

  const palette = graphPalette();
  ctx.font = '12px "JetBrains Mono", "SFMono-Regular", Consolas, monospace';
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';

  // Grid and labels, mirroring the five lines Sensei draws on its graph.
  for (let i = -2; i <= 2; i++) {
    const value = (i / 2) * maxY;
    const y = valueToY(value);
    ctx.beginPath();
    ctx.strokeStyle = i === 0 ? palette.gridStrong : palette.gridSoft;
    ctx.lineWidth = 1;
    ctx.moveTo(left, y + 0.5);
    ctx.lineTo(left + width, y + 0.5);
    ctx.stroke();

    ctx.fillStyle = i === 0 ? palette.labelStrong : palette.label;
    const label = value > 0 ? `B+${value.toFixed(0)}` : value < 0 ? `W+${(-value).toFixed(0)}` : '0';
    ctx.fillText(label, left - 6, y);
  }

  // Highlight the column under the current move.
  if (state.currentDepth >= 0 && state.currentDepth < slots) {
    const x = left + state.currentDepth * step;
    ctx.fillStyle = palette.column;
    ctx.fillRect(x, top, step, height);
  }

  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  for (let depth = 0; depth <= state.maxDepth; depth += 10) {
    const x = left + (depth + 0.5) * step;
    ctx.fillStyle = palette.axis;
    ctx.fillText(String(depth), x, top + height + 5);
  }

  for (let depth = 0; depth < slots; depth++) {
    const score = state.scores[depth];
    const x = left + depth * step + (step - barWidth) / 2;
    const current = depth === state.currentDepth;

    if (!Number.isFinite(score)) {
      if (depth <= state.maxDepth) {
        ctx.fillStyle = palette.idle;
        ctx.fillRect(x, zeroY - 1, barWidth, 2);
      }
      continue;
    }

    const y = valueToY(score);
    const barTop = Math.min(y, zeroY);
    const barHeight = Math.max(1.5, Math.abs(zeroY - y));

    let fill;
    let stroke;
    if (current) {
      fill = palette.currentFill;
      stroke = palette.currentStroke;
    } else if (score > 0.5) {
      fill = palette.blackFill;
      stroke = palette.blackStroke;
    } else if (score < -0.5) {
      fill = palette.whiteFill;
      stroke = palette.whiteStroke;
    } else {
      fill = palette.evenFill;
      stroke = palette.evenStroke;
    }

    ctx.fillStyle = fill;
    ctx.fillRect(x, barTop, barWidth, barHeight);
    ctx.strokeStyle = stroke;
    ctx.lineWidth = 0.7;
    ctx.strokeRect(x + 0.35, barTop + 0.35, Math.max(0.5, barWidth - 0.7), Math.max(0.5, barHeight - 0.7));
  }
}

function graphIndexFromEvent(event) {
  const geometry = state.graphGeometry;
  if (!geometry) return null;
  const rect = els.graphCanvas.getBoundingClientRect();
  const x = event.clientX - rect.left - geometry.left;
  if (x < 0 || x > geometry.width) return null;
  return Math.max(0, Math.min(geometry.slots - 1, Math.floor(x / geometry.step)));
}

function showGraphTooltip(event) {
  const depth = graphIndexFromEvent(event);
  if (depth === null) {
    els.graphTooltip.hidden = true;
    return;
  }
  const geometry = state.graphGeometry;
  const score = state.scores[depth];
  const move = state.moves[depth];
  const label = move !== undefined && move !== null ? squareName(move) : depth === 0 ? 'start' : '—';
  const value = Number.isFinite(score)
    ? `${score > 0 ? 'B' : score < 0 ? 'W' : ''} ${formatEval(score)}`
    : 'not analyzed';
  const book = state.bookAtDepth[depth] ? ' · book' : '';
  els.graphTooltip.innerHTML = `<strong>Move ${depth}${move !== undefined && move !== null ? ` · ${label}` : ''}</strong><br>${value}${book}`;
  els.graphTooltip.hidden = false;
  const rect = els.graphCanvas.getBoundingClientRect();
  const x = rect.left + geometry.left + (depth + 0.5) * geometry.step;
  const y = rect.top + geometry.zeroY - (Number.isFinite(score) ? (score / geometry.maxY) * (geometry.height / 2) : 0);
  els.graphTooltip.style.left = `${x - rect.left}px`;
  els.graphTooltip.style.top = `${y - rect.top}px`;
}

function navigateFromGraph(event) {
  const depth = graphIndexFromEvent(event);
  if (depth === null) return;
  if (depth > state.maxDepth) return;
  if (depth !== state.currentDepth) goToDepth(depth);
}

/* -------------------------------------------------------------- game list */

function renderMoveList() {
  const key = `${state.maxDepth}|${state.fullSequence}`;
  if (key !== state.moveListKey) {
    state.moveListKey = key;
    const fragment = document.createDocumentFragment();
    for (let depth = 1; depth <= state.maxDepth; depth++) {
      const move = state.moves[depth];
      if (move === undefined || move === null) continue;
      const node = state.nodesByDepth.get(depth);
      const blackMove = node ? !node.black_turn : depth % 2 === 1;
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = `move-chip ${blackMove ? 'black-move' : 'white-move'}`;
      chip.dataset.depth = String(depth);
      const score = state.scores[depth];
      const evalText = Number.isFinite(score)
        ? `game evaluation ${spokenEval(score)} for Black`
        : 'not analyzed';
      chip.title = `Move ${depth}: ${squareName(move)}`;
      chip.setAttribute(
        'aria-label',
        `Move ${depth}, ${squareLabel(move)}, ${blackMove ? 'Black' : 'White'}, ${evalText}`,
      );
      chip.innerHTML = `<span class="move-no">${depth}</span><span class="move-coord">${squareName(move)}</span>`;
      chip.addEventListener('click', () => goToDepth(depth));
      fragment.appendChild(chip);
    }
    els.moveList.replaceChildren(fragment);
  }
  for (const chip of els.moveList.children) {
    const depth = Number(chip.dataset.depth);
    const move = state.moves[depth];
    const node = state.nodesByDepth.get(depth);
    const blackMove = node ? !node.black_turn : depth % 2 === 1;
    const current = depth === state.currentDepth;
    const score = state.scores[depth];
    const evalText = Number.isFinite(score)
      ? `game evaluation ${spokenEval(score)} for Black`
      : 'not analyzed';
    chip.classList.toggle('is-current', current);
    chip.setAttribute('aria-current', current ? 'true' : 'false');
    if (move !== undefined && move !== null) {
      chip.setAttribute(
        'aria-label',
        `Move ${depth}, ${squareLabel(move)}, ${blackMove ? 'Black' : 'White'}, ${evalText}`,
      );
    }
  }
}

function updateSequenceMeta() {
  els.sequenceMeta.hidden = false;
  const loaded = state.fullSequence;
  const total = state.line.length;
  const analyzed = state.line.filter((node) => node?.valid).length;
  if (!loaded && !state.sequence) {
    if (!state.hasPosition) {
      els.sequenceMeta.textContent = '';
      els.sequenceMeta.hidden = true;
      return;
    }
    const parts = [
      '<strong>Board position</strong> loaded',
      `${analyzed} / ${total} positions analyzed`,
    ];
    if (state.scriptWarning) parts.push(`<span class="warn">${state.scriptWarning}</span>`);
    els.sequenceMeta.innerHTML = parts.join(' · ');
    return;
  }
  const moves = state.maxDepth;
  const parts = [
    `<strong>${moves} ${moves === 1 ? 'move' : 'moves'}</strong> loaded`,
    `${analyzed} / ${total} positions analyzed`,
  ];
  if (state.scriptWarning) {
    parts.push(`<span class="warn">${state.scriptWarning}</span>`);
  }
  els.sequenceMeta.innerHTML = parts.join(' · ');
}

/* ------------------------------------------------------------- navigation */

function goToDepth(depth, { oneShot = false, oneShotStatus = 'done' } = {}) {
  if (!state.ready || !state.api) return;
  const target = Math.max(0, Math.min(state.maxDepth, Number(depth)));
  if (!Number.isFinite(target)) return;
  stopEngine();
  state.mode = 'evaluating';
  state.oneShot = oneShot;
  state.oneShotStatus = oneShotStatus;
  state.current = null;
  state.children = [];
  state.currentDepth = target;
  state.api.setCurrentMove(target);
  updatePositionLabel();
  updateNavigation();
  state.api.evaluate();
  setStatus('analyzing', 'Evaluating…');
}

function updatePositionLabel() {
  // The position readout lives in the evaluation card's facts row; the board
  // group label and live region cover screen readers.
  if (els.factMove) els.factMove.textContent = String(state.currentDepth);
  updateBoardAria();
  announcePosition();
}

function updateNavigation() {
  const ready = state.ready;
  const atStart = state.currentDepth <= 0;
  const atEnd = state.currentDepth >= state.maxDepth;
  els.btnFirst.disabled = !ready || atStart || state.mode === 'analyzing';
  els.btnUndo.disabled = !ready || atStart || state.mode === 'analyzing';
  els.btnRedo.disabled = !ready || atEnd || state.mode === 'analyzing';
  els.btnLast.disabled = !ready || atEnd || state.mode === 'analyzing';
  els.btnAnalyze.disabled = !ready || state.mode === 'analyzing';
  els.btnStop.disabled = !ready || state.mode === 'idle';
  els.btnLoad.disabled = !ready;
  els.btnCopy.disabled = !ready || (!state.fullSequence && !state.sequence);
  els.btnNew.disabled = !ready;
  els.btnExample.disabled = !ready;
}

/* Analysis and continuous evaluation are driven from annotation callbacks.
 * A MessageChannel task is not subject to the timer throttling that Firefox
 * applies to background or occluded windows, unlike setTimeout(0), so the
 * analysis keeps its configured pace when the window is not in front. */
const evalQueue = new MessageChannel();
let evalQueued = false;
let evalToken = 0;

evalQueue.port1.onmessage = (event) => {
  if (event.data !== evalToken) return;
  evalQueued = false;
  if (!state.api || state.mode === 'idle') return;
  try {
    state.api.evaluate();
  } catch (error) {
    console.error('evaluate failed', error);
  }
};

function scheduleEvaluate() {
  if (evalQueued) return;
  evalQueued = true;
  evalQueue.port2.postMessage(++evalToken);
}

function cancelScheduledEvaluate() {
  if (!evalQueued) return;
  evalQueued = false;
  evalToken += 1;
}

function setProgress() {
  if (state.mode !== 'analyzing') {
    els.progress.hidden = true;
    return;
  }
  els.progress.hidden = false;
  const total = state.line.length;
  const analyzed = state.line.filter((node) => node?.valid).length;
  const percent = total > 0 ? Math.round((100 * analyzed) / total) : 0;
  els.progressText.textContent = total > 0 ? `Analyzing · ${analyzed} of ${total} positions` : 'Analyzing…';
  els.progressPercent.textContent = `${percent}%`;
  els.progressFill.style.width = `${percent}%`;
  els.progress.setAttribute('aria-valuenow', String(percent));
  els.progress.setAttribute('aria-valuemax', '100');
  els.progress.setAttribute('aria-valuetext', `${analyzed} of ${total} positions analyzed`);
}

/* --------------------------------------------------------------- analysis */

function engineThreadCount() {
  // ?threads=N makes it easy to test Firefox's evaluator-thread startup cost.
  const requested = Number(new URLSearchParams(window.location.search).get('threads'));
  if (Number.isFinite(requested) && requested >= 1) {
    return Math.max(1, Math.min(16, Math.floor(requested)));
  }
  return Math.max(1, Math.min(16, navigator.hardwareConcurrency || 4));
}

function applyParams() {
  if (!state.api || !state.ready) return;
  const first = state.analysisTime;
  state.api.updateParams({
    max_time_first_eval: 0.15,
    max_time_next_evals: Math.min(1.0, Math.max(0.2, state.analysisTime)),
    max_time_analysis: first,
    max_time_play: first,
    use_book: state.useBook,
    n_threads: engineThreadCount(),
    approx: false,
    // Continuous evaluation keeps refining positions that are already on the
    // analysed line. With it off the engine relies on the cached (and book)
    // values, which is what makes entering moves cheap.
    reevaluate_during_analysis: state.continuous,
  });
}

/* ---------------------------------------------------------------- settings */

const SETTINGS_KEY = 'orishi:settings';
const TIME_OPTIONS = [0.1, 0.25, 0.5, 1, 2, 4];

function loadSettings() {
  let saved = null;
  try {
    saved = JSON.parse(localStorage.getItem(SETTINGS_KEY) || 'null');
  } catch (error) {
    return;
  }
  if (!saved || typeof saved !== 'object') return;

  const time = Number(saved.time);
  if (TIME_OPTIONS.includes(time)) {
    state.analysisTime = time;
    els.settingTime.value = String(time);
  }
  if (typeof saved.book === 'boolean') {
    state.useBook = saved.book;
    els.settingBook.checked = saved.book;
  }
  if (typeof saved.evals === 'boolean') {
    state.showEvals = saved.evals;
    els.settingEvals.checked = saved.evals;
  }
  if (typeof saved.moveEval === 'boolean') {
    state.evalMoves = saved.moveEval;
    els.settingMoveEval.checked = saved.moveEval;
  }
  if (typeof saved.continuous === 'boolean') {
    state.continuous = saved.continuous;
    els.settingContinuous.checked = saved.continuous;
  }
}

function saveSettings() {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify({
      time: state.analysisTime,
      book: state.useBook,
      evals: state.showEvals,
      moveEval: state.evalMoves,
      continuous: state.continuous,
    }));
  } catch (error) {
    // Storage can be unavailable (private windows); settings then last only
    // for this page.
  }
}

function analyzeGame() {
  if (!state.ready || !state.api) return;
  stopEngine();
  state.oneShot = false;
  state.scriptWarning = null;
  state.mode = 'analyzing';
  state.current = null;
  state.children = [];
  state.api.setCurrentMove(state.maxDepth);
  state.currentDepth = state.maxDepth;
  applyParams();
  setStatus('analyzing', 'Analyzing…');
  updateNavigation();
  setProgress();
  state.api.analyze();
}

function stopEngine() {
  if (!state.api) return;
  try {
    state.api.stop();
  } catch (error) {
    console.error(error);
  }
}

function stopAnalysis() {
  if (state.mode === 'idle') return;
  cancelScheduledEvaluate();
  state.oneShot = false;
  stopEngine();
  state.mode = 'idle';
  setStatus('ready', 'Stopped');
  updateNavigation();
  setProgress();
}

function completeAnalysis() {
  state.mode = 'idle';
  state.oneShot = false;
  const last = state.maxDepth;
  setProgress();
  showToast('Analysis complete.');
  // Analysis walks backwards and ends at the starting position. Jump to the
  // last move so the final position, the grand total of both errors and the
  // final evaluation are what the reader sees. The annotations are cached, so
  // one quick evaluation is enough.
  if (last > 0) {
    goToDepth(last, { oneShot: true, oneShotStatus: 'done' });
    setStatus('done', 'Analysis complete');
  } else {
    setStatus('done', 'Analysis complete');
    refreshAnnotations();
    updateNavigation();
  }
}

/* ------------------------------------------------------------ load a game */

function sanitizeSequence(text) {
  const rawMoves = text.toLowerCase().match(/[a-h][1-8]/g) || [];
  if (rawMoves.length === 0) return { sequence: '', ignored: 0, total: 0 };

  const cells = initialCells();
  let color = BLACK;
  let sequence = '';
  let played = 0;

  for (const moveText of rawMoves) {
    const index = parseMove(moveText);
    const flips = flipsFor(cells, index, color);
    if (flips.length === 0) break;
    cells[index] = color;
    for (const flip of flips) cells[flip] = color;
    sequence += moveText;
    played++;
    const other = color === BLACK ? WHITE : BLACK;
    color = legalMoves(cells, other).length > 0 ? other : color;
  }

  return {
    sequence,
    ignored: rawMoves.length - played,
    total: rawMoves.length,
  };
}

function loadGame(text, { autoAnalyze = false, fromExample = false } = {}) {
  if (!state.ready || !state.api) {
    state.pendingGame = { text, autoAnalyze };
    return;
  }
  const input = String(text ?? '').trim();
  if (!input) {
    showToast('Paste a game sequence or a board first.', { error: true });
    return;
  }

  stopEngine();
  state.mode = 'idle';
  state.oneShot = false;
  state.suppressRender = true;
  state.current = null;
  state.children = [];
  state.line = [];
  state.scriptWarning = null;
  state.moveListKey = '';
  announcedPosition = '';

  const checked = sanitizeSequence(input);
  let success = false;

  try {
    if (checked.sequence) {
      success = state.api.pasteSequence(checked.sequence);
      if (!success) success = state.api.pasteBoard(input);
    } else {
      success = state.api.pasteBoard(input);
    }
  } finally {
    state.suppressRender = false;
  }

  if (!success) {
    state.hasPosition = false;
    setStatus('error', 'Could not load game');
    showToast('Not a game sequence or a board position.', { error: true });
    return;
  }
  state.hasPosition = true;

  if (checked.sequence) {
    if (checked.ignored > 0) {
      state.scriptWarning = `${checked.ignored} illegal ${checked.ignored === 1 ? 'move was' : 'moves were'} ignored.`;
      showToast(`Only the first ${checked.total - checked.ignored} moves are legal.`, { error: true });
    }
    els.sequenceInput.value = checked.sequence;
  } else {
    els.sequenceInput.value = input;
  }
  growSequenceInput();

  try {
    state.sequence = state.api.getSequence() || checked.sequence;
  } catch (error) {
    state.sequence = checked.sequence;
  }

  state.suppressRender = true;
  state.api.setCurrentMove(999);
  state.suppressRender = false;
  refreshAnnotations();
  state.currentDepth = state.maxDepth;
  renderGraph();
  renderMoveList();
  updatePositionLabel();
  updateNavigation();

  if (autoAnalyze) {
    analyzeGame();
  } else {
    state.mode = 'evaluating';
    state.api.evaluate();
    setStatus('analyzing', 'Evaluating…');
  }
}

function newGame() {
  if (!state.ready || !state.api) return;
  stopEngine();
  state.mode = 'idle';
  state.current = null;
  state.children = [];
  state.line = [];
  state.currentDepth = 0;
  state.maxDepth = 0;
  state.sequence = '';
  state.fullSequence = '';
  state.scriptWarning = null;
  state.moveListKey = '';
  state.hasPosition = false;
  announcedPosition = '';
  els.sequenceInput.value = '';
  growSequenceInput();
  state.suppressRender = true;
  state.api.newGame();
  state.suppressRender = false;
  refreshAnnotations();
  state.mode = 'evaluating';
  state.oneShot = true;
  state.oneShotStatus = 'ready';
  setStartupPhase('analyzing', 'Evaluating opening…');
  debugTime('initial evaluation requested');
  state.api.evaluate();
}

function growSequenceInput() {
  const input = els.sequenceInput;
  if (!input) return;
  input.style.height = 'auto';
  const max = 150;
  const border = input.offsetHeight - input.clientHeight;
  const wanted = input.scrollHeight + border;
  input.style.height = `${Math.min(wanted, max + border)}px`;
  input.style.overflowY = wanted > max + border ? 'auto' : 'hidden';
}

function focusTranscriptSoon() {
  // Avoid popping the on-screen keyboard on phones; desktop and headless
  // environments (pointer: fine / none) get the paste box focused.
  if (window.matchMedia('(pointer: coarse)').matches) return;
  window.setTimeout(() => {
    if (document.activeElement === document.body) {
      els.sequenceInput.focus({ preventScroll: true });
    }
  }, 600);
}

function handlePaste(event) {
  const target = event.target;
  const tag = target?.tagName;
  const editable =
    target?.isContentEditable ||
    tag === 'INPUT' ||
    tag === 'SELECT' ||
    tag === 'TEXTAREA';
  if (editable && target !== els.sequenceInput) return;

  const text = event.clipboardData?.getData('text') ?? '';
  if (!text.trim()) return;

  event.preventDefault();
  els.sequenceInput.value = text;
  growSequenceInput();
  loadGame(text, { autoAnalyze: true });
}

function copySequence() {
  const text = state.fullSequence || state.sequence;
  if (!text) {
    showToast('There is no sequence to copy.', { error: true });
    return;
  }
  navigator.clipboard?.writeText(text).then(
    () => showToast('Sequence copied.'),
    () => {
      els.sequenceInput.value = text;
      els.sequenceInput.select();
      showToast('Sequence selected — press Ctrl+C.');
    },
  );
}

/* ----------------------------------------------------------- engine glue */

function renderStartupStatus() {
  if (!state.startup.active) return;
  const elapsed = Math.max(
    0,
    Math.floor((performance.now() - state.startup.startedAt) / 1000),
  );
  const suffix = elapsed >= 1 ? ` · ${elapsed}s` : '';
  if (state.startup.pill !== state.startup.lastPill) {
    state.startup.lastPill = state.startup.pill;
    els.engineStatusText.textContent = state.startup.pill;
  }
  els.engineStatusElapsed.textContent =
    state.startup.showElapsed && elapsed >= 1 ? suffix : '';
}

function setStartupPhase(kind, pill, { showElapsed = true } = {}) {
  if (!state.startup.active) {
    state.startup.active = true;
    state.startup.startedAt = performance.now();
  }
  state.startup.kind = kind;
  state.startup.pill = pill;
  state.startup.showElapsed = showElapsed;
  els.engineStatus.className = `status-pill is-${kind}`;
  if (!state.startup.timer) {
    state.startup.timer = setInterval(renderStartupStatus, 500);
  }
  renderStartupStatus();
}

function beginStartup() {
  clearInterval(state.startup.timer);
  state.startup.timer = null;
  state.startup.active = false;
  state.startup.lastPill = '';
  state.startup.startedAt = performance.now();
  setStartupPhase('loading', 'Loading engine…');
}

function endStartup() {
  if (!state.startup.active) return;
  state.startup.active = false;
  clearInterval(state.startup.timer);
  state.startup.timer = null;
  state.startup.lastPill = '';
  els.engineStatusElapsed.textContent = '';
}

function handleEngineStatus(message) {
  const text = String(message ?? '').trim();
  if (!text) return;
  if (/^Downloading data/i.test(text)) {
    const match = text.match(/\((\d+)\/(\d+)\)/);
    let pill = 'Downloading engine…';
    let showElapsed = true;
    if (match) {
      const loaded = Number(match[1]);
      const total = Number(match[2]);
      if (Number.isFinite(total) && total > 0 && loaded <= total * 1.05) {
        const pct = Math.min(100, Math.max(0, (loaded / total) * 100));
        if (pct >= 99.5) {
          setStartupPhase('loading', 'Starting engine…');
          return;
        }
        const step = Math.min(100, Math.floor(pct / 10) * 10);
        pill = step > 0 ? `Downloading ${step}%` : 'Downloading engine…';
        showElapsed = false;
      }
    }
    setStartupPhase('loading', pill, { showElapsed });
    return;
  }
  if (text === 'Running...') {
    setStartupPhase('loading', 'Starting engine…');
    return;
  }
  setStartupPhase('loading', text);
}

function setStatus(kind, text) {
  endStartup();
  els.engineStatus.className = `status-pill is-${kind}`;
  els.engineStatusText.textContent = text;
  els.engineStatusElapsed.textContent = '';
}

function showToast(message, { error = false } = {}) {
  clearTimeout(state.toastTimer);
  els.toast.hidden = false;
  els.toast.setAttribute('role', error ? 'alert' : 'status');
  els.toast.setAttribute('aria-live', error ? 'assertive' : 'polite');
  els.toast.textContent = message;
  els.toast.className = `toast is-visible${error ? ' is-error' : ''}`;
  state.toastTimer = setTimeout(() => {
    els.toast.classList.remove('is-visible');
    state.toastTimer = setTimeout(() => {
      els.toast.hidden = true;
    }, 220);
  }, error ? 7000 : 3400);
}

function handleSquareClick(index) {
  if (!state.ready || !state.api) return;
  const square = squareEls[index];
  if (!square || !square.classList.contains('playable')) return;
  stopEngine();
  state.mode = 'idle';
  state.current = null;
  state.children = [];
  const played = state.api.playMove(index, false);
  if (!played) {
    showToast('That move cannot be played from this position.', { error: true });
    return;
  }

  // Playing a move keeps the analysed tree, so evaluations of earlier moves
  // survive. `playMove` makes the clicked move the primary line, therefore the
  // move list and the graph pick it up without reloading the whole game (a
  // reload calls NewGame() and throws the annotations away).
  state.currentDepth += 1;
  let sequence = '';
  try {
    sequence = state.api.getSequence() || '';
  } catch (error) {
    console.error('Could not read the played sequence', error);
  }
  if (sequence) {
    state.sequence = sequence;
    els.sequenceInput.value = sequence;
    growSequenceInput();
  }
  refreshAnnotations();

  if (!state.evalMoves) {
    // Entering moves is deliberately CPU-free here: the new position stays
    // unevaluated until the user presses Analyze.
    setStatus('ready', 'Ready');
    updateNavigation();
    return;
  }

  state.mode = 'evaluating';
  state.api.evaluate();
  setStatus('analyzing', 'Evaluating…');
}

function onSetBoard(data) {
  try {
    state.board = {
      player: BigInt.asUintN(64, BigInt(data.player)),
      opponent: BigInt.asUintN(64, BigInt(data.opponent)),
      blackTurn: Boolean(data.black_turn),
      lastMove: data.last_move,
    };
  } catch (error) {
    console.error('Invalid board update', error);
    return;
  }
  state.current = null;
  state.children = [];
  paintBoard();
  if (state.suppressRender || state.mode === 'analyzing') {
    // Analysis steps and game loads arrive in quick succession; repaint the
    // board, but leave the graph and move list for the final refresh.
    updatePositionLabel();
    return;
  }
  paintAnnotations();
  refreshAnnotations();
}

function onUpdateAnnotations(threadId, finished, move) {
  state.threadId = threadId;
  if (DEBUG && !debugSeen.has('firstAnnotation')) {
    debugSeen.add('firstAnnotation');
    debugTime('first annotation callback', { finished, move });
  }

  if (move !== NO_MOVE && move !== undefined && move !== null) {
    try {
      state.api.playMove(move, true);
    } catch (error) {
      console.error('Automatic move failed', error);
    }
  }

  if (state.mode === 'analyzing') {
    const stillAnalyzing = safeIsAnalyzing();
    if (!stillAnalyzing) {
      refreshAnnotations();
      completeAnalysis();
      return;
    }
    // The engine fires a `finished` callback at the start of each analysis
    // step, before the position has been evaluated. The end-of-step callback
    // is the one that carries fresh annotations.
    if (finished) return;
    refreshAnnotations();
    scheduleEvaluate();
    setProgress();
    return;
  }

  refreshAnnotations();

  if (state.mode === 'evaluating') {
    if (state.oneShot) {
      state.oneShot = false;
      state.mode = 'idle';
      debugTime('initial evaluation finished');
      setStatus(
        state.oneShotStatus === 'ready' ? 'ready' : 'done',
        state.oneShotStatus === 'ready' ? 'Ready' : 'Analysis complete',
      );
      updateNavigation();
      return;
    }
    if (!finished && state.continuous) {
      // Keep refining while continuous evaluation is on and the position is
      // not solved. The engine reports `finished` when it has nothing left to
      // search; navigating, entering a move or Stop ends the loop too.
      scheduleEvaluate();
    } else if (finished || !state.continuous) {
      // Without continuous evaluation one engine pass is all we asked for.
      // The engine does not always report `finished` for a single position, so
      // end the phase here instead of leaving the UI on "Evaluating…".
      state.mode = 'idle';
      setStatus('ready', 'Ready');
      updateNavigation();
    }
    return;
  }
}

function safeIsAnalyzing() {
  if (!state.api) return false;
  try {
    return Boolean(state.api.isAnalyzing());
  } catch (error) {
    return false;
  }
}

async function startEngine() {
  try {
    debugTime('engine import started', {
      hardwareConcurrency: navigator.hardwareConcurrency,
      threads: engineThreadCount(),
      crossOriginIsolated,
    });
    const { SenseiAPI } = await import('./sensei_api.js');
    debugTime('engine module loaded');
    state.api = new SenseiAPI();

    // The WASM callbacks are dispatched by name on `window` (see
    // engine/wasm/wasm_bindings.cpp), so they must be installed globally
    // before mainInit() creates the engine.
    window.onSetBoard = onSetBoard;
    window.onUpdateAnnotations = onUpdateAnnotations;
    window.onUpdateTimers = () => {};

    await state.api.init(onSetBoard, onUpdateAnnotations, undefined, {
      autoStart: false,
      onStatus: handleEngineStatus,
    });
    debugTime('mainInit returned');
    if (DEBUG) {
      debugTime(
        'engine resources',
        performance
          .getEntriesByType('resource')
          .filter((entry) => /sensei_wasm_generated\.(data|wasm|js)/.test(entry.name))
          .map((entry) => ({
            file: entry.name.split('/').pop(),
            ms: Math.round(entry.duration),
            mb: Number((entry.decodedBodySize / 1e6).toFixed(1)),
          })),
      );
    }
    state.ready = true;
    applyParams();
    endStartup();
    updateNavigation();
    if (state.pendingGame) {
      const pending = state.pendingGame;
      state.pendingGame = null;
      loadGame(pending.text, { autoAnalyze: pending.autoAnalyze });
    } else {
      newGame();
    }
    focusTranscriptSoon();
  } catch (error) {
    console.error('Engine initialization failed', error);
    setStatus('error', 'Engine failed');
    showToast(
      'Engine failed to load. Serve with the included serve.json (npx serve) so the COOP/COEP headers allow WebAssembly threads.',
      { error: true },
    );
  }
}

/* ----------------------------------------------------------------- events */

function positionSettingsMenu() {
  // Anchor the popover under the burger button and keep it inside the viewport.
  const rect = els.btnSettings.getBoundingClientRect();
  const margin = 8;
  const edge = 12;
  const width = Math.min(340, window.innerWidth - edge * 2);
  els.settingsMenu.style.width = `${width}px`;
  els.settingsMenu.style.right = 'auto';
  els.settingsMenu.style.left =
    `${Math.min(Math.max(edge, rect.right - width), window.innerWidth - width - edge)}px`;

  const height = els.settingsMenu.offsetHeight;
  let top = rect.bottom + margin;
  if (top + height > window.innerHeight - edge) {
    top = Math.max(edge, window.innerHeight - height - edge);
  }
  els.settingsMenu.style.top = `${top}px`;
}

function bindEvents() {
  els.btnAnalyze.addEventListener('click', analyzeGame);
  els.btnStop.addEventListener('click', stopAnalysis);
  els.btnFirst.addEventListener('click', () => goToDepth(0));
  els.btnUndo.addEventListener('click', () => goToDepth(state.currentDepth - 1));
  els.btnRedo.addEventListener('click', () => goToDepth(state.currentDepth + 1));
  els.btnLast.addEventListener('click', () => goToDepth(state.maxDepth));

  els.btnLoad.addEventListener('click', () => loadGame(els.sequenceInput.value, { autoAnalyze: true }));
  els.btnCopy.addEventListener('click', copySequence);
  els.btnNew.addEventListener('click', newGame);
  els.btnExample.addEventListener('click', () => {
    els.sequenceInput.value = SAMPLE_SEQUENCE;
    loadGame(SAMPLE_SEQUENCE, { autoAnalyze: true, fromExample: true });
  });

  document.addEventListener('paste', handlePaste);

  els.settingsMenu.addEventListener('toggle', (event) => {
    const open = event.newState === 'open';
    els.btnSettings.setAttribute('aria-expanded', String(open));
    if (open) positionSettingsMenu();
  });

  const repositionSettings = () => {
    if (!els.settingsMenu.matches(':popover-open')) return;
    const rect = els.btnSettings.getBoundingClientRect();
    // Once the button scrolls out of view the menu has nothing to point at.
    if (rect.bottom < 8 || rect.top > window.innerHeight - 8) {
      els.settingsMenu.hidePopover();
      return;
    }
    positionSettingsMenu();
  };
  window.addEventListener('resize', repositionSettings);
  window.addEventListener('scroll', repositionSettings, { passive: true });

  els.sequenceInput.addEventListener('input', growSequenceInput);

  els.sequenceInput.addEventListener('keydown', (event) => {
    if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
      event.preventDefault();
      loadGame(els.sequenceInput.value, { autoAnalyze: true });
    }
  });

  els.settingTime.addEventListener('change', () => {
    state.analysisTime = Number(els.settingTime.value);
    applyParams();
    saveSettings();
    if (state.mode === 'analyzing') {
      showToast('New time per position will apply as analysis continues.');
    }
  });
  els.settingBook.addEventListener('change', () => {
    state.useBook = els.settingBook.checked;
    applyParams();
    saveSettings();
    if (state.mode === 'analyzing') {
      stopAnalysis();
      analyzeGame();
    }
  });
  els.settingEvals.addEventListener('change', () => {
    state.showEvals = els.settingEvals.checked;
    paintAnnotations();
    saveSettings();
  });
  els.settingMoveEval.addEventListener('change', () => {
    state.evalMoves = els.settingMoveEval.checked;
    saveSettings();
    if (!state.evalMoves && state.mode === 'evaluating') {
      // Stop refining the current position as soon as the user opts out.
      cancelScheduledEvaluate();
      stopEngine();
      state.mode = 'idle';
      setStatus('ready', 'Ready');
      updateNavigation();
    }
  });
  els.settingContinuous.addEventListener('change', () => {
    state.continuous = els.settingContinuous.checked;
    applyParams();
    saveSettings();
  });

  els.graphCanvas.addEventListener('pointerdown', (event) => {
    state.graphDrag = true;
    state.graphDragAt = performance.now();
    els.graphCanvas.setPointerCapture?.(event.pointerId);
    navigateFromGraph(event);
  });
  els.graphCanvas.addEventListener('pointermove', (event) => {
    showGraphTooltip(event);
    if (!state.graphDrag) return;
    const now = performance.now();
    if (now - state.graphDragAt < 110) return;
    state.graphDragAt = now;
    navigateFromGraph(event);
  });
  els.graphCanvas.addEventListener('pointerup', (event) => {
    state.graphDrag = false;
    els.graphCanvas.releasePointerCapture?.(event.pointerId);
  });
  els.graphCanvas.addEventListener('pointerleave', () => {
    if (!state.graphDrag) els.graphTooltip.hidden = true;
  });

  window.addEventListener('keydown', (event) => {
    // While the settings popover is open its own Escape handling wins.
    if (els.settingsMenu.matches(':popover-open')) return;
    if (event.target instanceof HTMLTextAreaElement || event.target instanceof HTMLSelectElement || event.target instanceof HTMLInputElement) {
      return;
    }
    if (event.key === 'ArrowLeft') {
      event.preventDefault();
      goToDepth(state.currentDepth - 1);
    } else if (event.key === 'ArrowRight') {
      event.preventDefault();
      goToDepth(state.currentDepth + 1);
    } else if (event.key === 'Home') {
      event.preventDefault();
      goToDepth(0);
    } else if (event.key === 'End') {
      event.preventDefault();
      goToDepth(state.maxDepth);
    } else if (event.key.toLowerCase() === 'a' && !event.ctrlKey && !event.metaKey) {
      event.preventDefault();
      analyzeGame();
    } else if (event.key === 'Escape') {
      stopAnalysis();
    }
  });

  themeQuery.addEventListener('change', () => {
    graphPaletteCache = null;
    renderGraph();
  });

  new ResizeObserver(() => renderGraph()).observe(els.graphCanvas.parentElement);
  window.addEventListener('resize', () => {
    renderGraph();
    paintAnnotations();
    growSequenceInput();
  });
}

/* ------------------------------------------------------------------- boot */

function boot() {
  loadSettings();
  createBoard();
  growSequenceInput();
  paintInitialBoard();
  bindEvents();
  updatePositionLabel();
  updateNavigation();
  beginStartup();
  startEngine();
}

boot();
