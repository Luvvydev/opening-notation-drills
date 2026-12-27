import { reportTrainingActivity } from "../utils/trainingActivity";
import React, { useState, useEffect } from 'react';
import Chessboard from 'chessboardjsx';
import { notationFeedbackEnabled, makeNotationConfetti } from './Board';
import { BOARD_THEMES, DEFAULT_THEME } from '../theme/boardThemes';

const files = 'abcdefgh';
const squares = Array.from({ length: 64 }, (_, i) => files[i % 8] + (Math.floor(i / 8) + 1));
const pieces = { knight: 'N', bishop: 'B', rook: 'R' };
const emptyBoard = {};
const pick = items => items[Math.floor(Math.random() * items.length)];

export function squareColor(square) {
  return (files.indexOf(square[0]) + Number(square[1])) % 2 === 0 ? 'Light' : 'Dark';
}

export function pieceTargets(mode, source) {
  return squares.filter(square => {
    const dx = Math.abs(files.indexOf(square[0]) - files.indexOf(source[0]));
    const dy = Math.abs(Number(square[1]) - Number(source[1]));
    if (!dx && !dy) return false;
    if (mode === 'knight') return dx * dy === 2;
    if (mode === 'bishop') return dx === dy;
    if (mode === 'rook') return dx === 0 || dy === 0;
    return false;
  });
}

function question(mode, orientation, previous) {
  const source = pick(squares.filter(square => square !== previous));
  return {
    source,
    orientation: orientation === 'random' ? pick(['white', 'black']) : orientation,
    targets: pieceTargets(mode, source)
  };
}

export default function VisualizationDrill({ mode, orientation, showNotation, calcWidth, boardTheme }) {
  const [round, setRound] = useState(() => question(mode, orientation));
  const [selected, setSelected] = useState([]);
  const [feedback, setFeedback] = useState(null);
  const [score, setScore] = useState({ correct: 0, total: 0 });
  const [confetti, setConfetti] = useState(null);
  useEffect(() => {
    if (!confetti) return;
    const timer = setTimeout(() => setConfetti(null), 1450);
    return () => clearTimeout(timer);
  }, [confetti]);
  const isPiece = Boolean(pieces[mode]);

  useEffect(() => {
    setRound(previous => ({ ...previous, orientation: orientation === 'random' ? pick(['white', 'black']) : orientation }));
  }, [orientation]);

  useEffect(() => {
    if (feedback === null) return;
    const timer = setTimeout(() => {
      setRound(question(mode, orientation, round.source));
      setSelected([]);
      setFeedback(null);
    }, feedback ? 650 : 1400);
    return () => clearTimeout(timer);
  }, [feedback, mode, orientation, round.source]);

  const answer = correct => {
    if (feedback !== null) return;
    setFeedback(correct);
    setConfetti(correct && notationFeedbackEnabled('showConfetti') ? { id: score.total, pieces: makeNotationConfetti() } : null);
    if (correct) reportTrainingActivity("visualization", undefined, mode);
    setScore(previous => ({ correct: previous.correct + Number(correct), total: previous.total + 1 }));
  };

  const onSquareClick = square => {
    if (feedback !== null || mode === 'colors') return;
    if (mode === 'coordinates') {
      setSelected([square]);
      answer(square === round.source);
    } else if (isPiece && square !== round.source) {
      setSelected(previous => previous.includes(square) ? previous.filter(item => item !== square) : [...previous, square]);
    }
  };

  const styles = {};
  if (isPiece) styles[round.source] = { boxShadow: 'inset 0 0 0 3px #f4c542' };
  selected.forEach(square => { styles[square] = { boxShadow: 'inset 0 0 0 3px #f4c542' }; });
  if (feedback !== null && mode !== 'colors') {
    const targets = isPiece ? round.targets : [round.source];
    selected.forEach(square => {
      if (!targets.includes(square)) styles[square] = { backgroundColor: 'rgba(210, 65, 65, 0.7)' };
    });
    targets.forEach(square => { styles[square] = { backgroundColor: 'rgba(70, 170, 85, 0.65)' }; });
  }
  const prompt = mode === 'coordinates' ? `Find ${round.source}` : mode === 'colors' ? `What color is ${round.source}?` : `Select all ${mode} destinations from ${round.source}`;

  return (
    <div className="notation-visualization">
        {confetti && (
          <div key={confetti.id} className="notation-correct-confetti" aria-hidden="true">
            {confetti.pieces.map((piece) => (
              <span
                key={piece.id}
                className="notation-correct-confetti-piece"
                style={{
                  left: piece.left,
                  animationDelay: piece.delay,
                  animationDuration: piece.duration,
                  transform: `rotate(${piece.rotation})`,
                  backgroundColor: piece.color
                }}
              />
            ))}
          </div>
        )}
      <div id="movePrompt" className="notation-visualization-prompt">{prompt}</div>
      <div className="notation-visualization-board">
      <Chessboard
        position={isPiece ? { [round.source]: (round.orientation === 'black' ? 'b' : 'w') + pieces[mode] } : emptyBoard}
        allowDrag={() => false}
        onSquareClick={onSquareClick}
        orientation={round.orientation}
        showNotation={showNotation}
        squareStyles={styles}
        calcWidth={calcWidth}
        transitionDuration={0}
        {...(BOARD_THEMES[boardTheme] || BOARD_THEMES[DEFAULT_THEME])}
      />
      </div>
      <div className="notation-drill-actions">
        {mode === 'colors' ? (
          <>{['Light', 'Dark'].map(color => <button key={color} type="button" disabled={feedback !== null} onClick={() => answer(color === squareColor(round.source))}>{color}</button>)}</>
        ) : isPiece ? <button type="button" disabled={feedback !== null} onClick={() => answer(selected.length === round.targets.length && selected.every(square => round.targets.includes(square)))}>Check</button> : null}
      </div>
      <div className="notation-drill-feedback" role="status">
        {feedback === null ? '' : feedback ? 'Correct!' : mode === 'colors' ? `Incorrect. ${round.source} is ${squareColor(round.source).toLowerCase()}.` : 'Incorrect. Correct squares are highlighted.'}
        <span>{score.correct}/{score.total} correct</span>
      </div>
    </div>
  );
}
