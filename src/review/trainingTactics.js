import * as ChessModule from 'chess.js';

const Chess = ChessModule.Chess || ChessModule.default || ChessModule;
const files = 'abcdefgh';
const directions = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, 1], [1, -1], [-1, -1]];

export const tacticalLabels = {
  backRank: 'Find the back rank mate',
  mateTwo: 'Find the first move of mate in two',
  otherFork: 'Find the winning fork',
  skewer: 'Find the winning skewer',
  discovered: 'Find the discovered check',
};

export function findMateInOne(game) {
  return game.moves({ verbose: true }).find(move => move.san.endsWith('#'));
}

export function forcesMateInTwo(game, move) {
  if (!move || move.san.endsWith('#')) return false;
  game.move(move);
  const replies = game.moves({ verbose: true });
  const result = replies.length > 0 && replies.every(reply => {
    game.move(reply);
    const mate = findMateInOne(game);
    game.undo();
    return Boolean(mate);
  });
  game.undo();
  return result;
}

function kingSquare(game, color) {
  const board = game.board();
  for (let rank = 0; rank < board.length; rank += 1) {
    const file = board[rank].findIndex(piece => piece?.type === 'k' && piece.color === color);
    if (file >= 0) return [file, 8 - rank];
  }
  return null;
}

function ray(game, [file, rank], [dx, dy]) {
  const squares = [];
  for (let x = file + dx, y = rank + dy; x >= 0 && x < 8 && y >= 1 && y <= 8; x += dx, y += dy) {
    const square = files[x] + y;
    const piece = game.get(square);
    squares.push({ square, piece });
  }
  return squares;
}

function isSlider(piece, [dx, dy], color) {
  return piece?.color === color && (piece.type === 'q' || piece.type === (dx && dy ? 'b' : 'r'));
}

function winsAfterEveryReply(game, attacker, matchesCapture) {
  const replies = game.moves({ verbose: true });
  return replies.length > 0 && replies.every(reply => {
    game.move(reply);
    const wins = game.moves({ square: attacker, verbose: true }).some(capture => {
      if (!capture.captured || !matchesCapture(capture)) return false;
      game.move(capture);
      const safe = !game.moves({ verbose: true }).some(response => response.to === capture.to && response.captured);
      game.undo();
      return safe;
    });
    game.undo();
    return wins;
  });
}

export function checkingFork(game, candidate) {
  if (!candidate.san.endsWith('+')) return false;
  const next = new Chess(game.fen());
  next.move(candidate);
  const king = kingSquare(next, next.turn());
  if (!king) return false;
  const dx = king[0] - files.indexOf(candidate.to[0]);
  const dy = king[1] - Number(candidate.to[1]);
  const piece = candidate.promotion || candidate.piece;
  const directCheck = piece === 'n' ? Math.abs(dx * dy) === 2
    : piece === 'p' ? Math.abs(dx) === 1 && dy === (candidate.color === 'w' ? 1 : -1)
    : directions.some(direction => {
      const attacker = ray(next, king, direction).find(({ piece }) => piece);
      return attacker?.square === candidate.to && isSlider(attacker.piece, direction, candidate.color);
    });
  if (!directCheck) return false;
  return winsAfterEveryReply(next, candidate.to, capture => ['r', 'q'].includes(capture.captured));
}

export function findLineTactic(game, move) {
  if (!move) return null;
  const opponent = move.color === 'w' ? 'b' : 'w';
  const king = kingSquare(game, opponent);
  if (!king) return null;
  const [file, rank] = king;
  const next = new Chess(game.fen());
  next.move(move);

  if (move.san.endsWith('#')) {
    const backRank = opponent === 'w' ? 1 : 8;
    const escapeRank = opponent === 'w' ? 2 : 7;
    const blocked = [-1, 0, 1].every(offset => !files[file + offset] ||
      next.get(files[file + offset] + escapeRank)?.color === opponent);
    return rank === backRank && blocked && move.to[1] === String(backRank) &&
      ['r', 'q'].includes(move.promotion || move.piece) ? 'backRank' : null;
  }

  if (move.san.endsWith('+')) {
    for (const direction of directions) {
      const line = ray(next, king, direction);
      const first = line.findIndex(({ piece }) => piece);
      if (first === -1 || !isSlider(line[first].piece, direction, move.color)) continue;
      if (line[first].square !== move.to && line.slice(0, first).some(({ square }) => square === move.from)) {
        return 'discovered';
      }
      const target = ray(next, king, direction.map(value => -value)).find(({ piece }) => piece);
      if (line[first].square === move.to && target?.piece.color === opponent &&
          ['n', 'b', 'r', 'q'].includes(target.piece.type) &&
          winsAfterEveryReply(next, move.to, capture => capture.to === target.square)) {
        return 'skewer';
      }
    }
  }

  return null;
}
