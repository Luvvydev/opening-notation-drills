import { reportTrainingActivity } from "../utils/trainingActivity";
import React, { Component } from 'react';
import Chessboard from "chessboardjsx";
import * as ChessModule from 'chess.js';
import PGNData from '../PGN/outfile.json';
import { faCircle as blackCircle } from "@fortawesome/free-solid-svg-icons";
import { faCircle as whiteCircle } from "@fortawesome/free-regular-svg-icons";
import { FontAwesomeIcon } from "@fortawesome/react-fontawesome";
import { BOARD_THEMES, DEFAULT_THEME } from '../theme/boardThemes';
import './Board.css';
import { startPieceMotion } from './pieceMotion';

const ALPHA_PIECES = "https://cdnjs.cloudflare.com/ajax/libs/chessboard-js/1.0.0/img/chesspieces/alpha/{piece}.png";

const DEFAULT_PIECES = "https://cdnjs.cloudflare.com/ajax/libs/chessboard-js/1.0.0/img/chesspieces/wikipedia/{piece}.png";

function stripPieceProps(theme) {
  if (!theme || typeof theme !== "object") return {};
  const out = {};
  for (const [k, v] of Object.entries(theme)) {
    if (String(k).toLowerCase().includes("piece")) continue;
    out[k] = v;
  }
  return out;
}

const Chess = ChessModule.Chess || ChessModule.default || ChessModule;
const game = new Chess();
const orientations = ['white', 'black'];
const NOTATION_SETTINGS_KEY = 'notation_trainer_opening_settings_v1';
const CONFETTI_COLORS = ['#f4c542', '#ffffff', '#8cd14f', '#6bb8ee', '#bb8af7'];

export function notationFeedbackEnabled(key) {
  try {
    const settings = JSON.parse(window.localStorage.getItem(NOTATION_SETTINGS_KEY) || '{}');
    return settings[key] !== false;
  } catch (_) {
    return true;
  }
}

export function makeNotationConfetti() {
  return Array.from({ length: 48 }, (_, index) => ({
    id: index,
    left: `${4 + Math.random() * 92}%`,
    delay: `${Math.random() * 0.18}s`,
    duration: `${0.85 + Math.random() * 0.45}s`,
    rotation: `${Math.round(Math.random() * 360)}deg`,
    color: CONFETTI_COLORS[index % CONFETTI_COLORS.length]
  }));
}

class Board extends Component {

  constructor(props) {
    super(props);
    this.timeouts = new Set();
    this.boardRef = React.createRef();
    this.pieceMotion = null;
    this.positionTimers = [];
    this.state = { 
      fen: 'start', 
      randomGameIndex: 0, 
      randomMoveIndex: 0,
      initMove: '',
      initMoveData: {},
      nextMove: '',
      nextMoveData: {},
      history: [],
      nextMoveColor: '',
      squareStyles: {},
      answer: '',
      correctMoves: 0,
      time: 60,
      timerCount: 0,
      incorrect: false,
      correct: false,
      selectedSquare: null,
      legalTargets: [],
      lastMove: null, // { from, to, color }
      confetti: []
    }
  }

  /* ====================================== Lifecylcle Methods ====================================== */

  componentDidMount() {
    this.moveSound = new Audio(`${process.env.PUBLIC_URL || ''}/sounds/move-self.mp3`);
    this.captureSound = new Audio(`${process.env.PUBLIC_URL || ''}/sounds/capture.mp3`);
    this.checkSound = new Audio(`${process.env.PUBLIC_URL || ''}/sounds/move-check.mp3`);
    this.promoteSound = new Audio(`${process.env.PUBLIC_URL || ''}/sounds/promote.mp3`);
    this.newPosition();

    if(this.props.timed) {
      this.interval = setInterval(() => this.setState({ timerCount: this.state.timerCount+1 }), 1000); // Start timer
    
      // Call callbackEnd once timer stops
      this.scheduleTimeout(() => {
        const finalBoardProps = {
          position: this.state.fen,
          squareStyles: this.state.squareStyles,
          allowDrag: () => false , 
          showNotation: this.props.showNotation,
          orientation: this.props.orientation === 'random' ? this.state.orientation : this.props.orientation,
          calcWidth: this.props.calcWidth,
        }
        this.props.callbackEnd(
          this.state.correctMoves,
          finalBoardProps)
      }, this.state.time * 1000);
    }
  }

  componentDidUpdate(prevProps) {
    if(!this.props.timed) {
      if(this.props.orientation !== prevProps.orientation){
        this.newPosition();
      }
    } 
  }

  componentWillUnmount() {
    this.cancelPieceMotion();
    clearInterval(this.interval);
    this.timeouts.forEach(clearTimeout);
    this.timeouts.clear();
  }

  scheduleTimeout = (callback, delay) => {
    const timer = setTimeout(() => {
      this.timeouts.delete(timer);
      callback();
    }, delay);
    this.timeouts.add(timer);
    return timer;
  };

  cancelPieceMotion = () => {
    const motion = this.pieceMotion;
    this.pieceMotion = null;
    if (motion) motion.cancel();
  };

  animateMove = (move, onLand) => {
    const motion = startPieceMotion(this.boardRef.current, move, { beforeCommit: true });
    if (!motion) {
      onLand();
      return;
    }

    this.pieceMotion = motion;
    motion.finished.then(() => {
      if (this.pieceMotion !== motion) return;
      this.pieceMotion = null;
      try {
        onLand();
      } finally {
        motion.cancel();
      }
    });
  };

  playCorrectMoveSound = (move) => {
    if (!notationFeedbackEnabled('playSounds')) return;
    const sound = /[+#]$/.test(move?.san || "") ? this.checkSound : move?.promotion ? this.promoteSound : move?.captured ? this.captureSound : this.moveSound;
    if (!sound) return;
    sound.currentTime = 0;
    const playback = sound.play();
    if (playback && typeof playback.catch === 'function') playback.catch(() => {});
  };

  showCorrectConfetti = () => {
    if (!notationFeedbackEnabled('showConfetti')) return;
    this.setState({ confetti: makeNotationConfetti() });
    this.scheduleTimeout(() => this.setState({ confetti: [] }), 1450);
  };

  /* ====================================== Component Methods ====================================== */

  // Generate new board position
  newPosition = () => {
    this.cancelPieceMotion();
    this.positionTimers.forEach((timer) => {
      clearTimeout(timer);
      this.timeouts.delete(timer);
    });
    this.positionTimers = [];
    this.clearSelection();
    let orientation = null;
    if (this.props.orientation === 'random'){
      orientation = orientations[Math.floor(Math.random() * 2)];
    } else {
      orientation = this.props.orientation;
    }
    let randomGameIndex = Math.floor(Math.random() * PGNData.length);
    game.load_pgn(PGNData[randomGameIndex].data);
    let history = game.history();

    // In case game was not played
    if(history.length <= 2) {
      while(history.length <= 2){
        randomGameIndex = Math.floor(Math.random() * PGNData.length);
        game.load_pgn(PGNData[randomGameIndex].data);
        history = game.history();
      }
    }
    game.reset();
    // Guard: require enough moves to pick an init + next move
    if (!history || history.length < 3) {
      game.reset();
      this.setState({
        fen: 'start',
        history: [],
        initMove: '',
        nextMove: '',
        initMoveData: {},
        nextMoveData: {},
        squareStyles: {},
        answer: '',
        orientation: orientation,
        lastMove: null
      });
      return;
    }


    // Initial half move must be the opposite color of orientation. Initial move cannot be last half move
    let randomMoveIndex = (orientation === 'white') ? 
      Math.floor(Math.random() *  Math.floor((history.length - 3) / 2)) * 2 + 1: 
      Math.floor(Math.random() *  Math.floor((history.length - 2) / 2)) * 2;
    
    // Do not use castles as move
    // Do not use castles as the "next move" (avoid negative/invalid indices)
    let safety = 0;
    while (safety < 20 && (history[randomMoveIndex + 1] === 'O-O' || history[randomMoveIndex + 1] === 'O-O-O')) {
      // re-roll within valid range
      randomMoveIndex = (orientation === 'white') ?
        Math.floor(Math.random() * Math.max(1, Math.floor((history.length - 3) / 2))) * 2 + 1 :
        Math.floor(Math.random() * Math.max(1, Math.floor((history.length - 2) / 2))) * 2;
      safety += 1;
    }

    const initMove = history[randomMoveIndex];
    const nextMove = history[randomMoveIndex+1];

    // Guard: ensure we have a valid init + next move pair
    if (!initMove || !nextMove) {
      game.reset();
      this.setState({
        fen: 'start',
        history: [],
        initMove: '',
        nextMove: '',
        initMoveData: {},
        nextMoveData: {},
        squareStyles: {},
        answer: '',
        orientation: orientation,
        lastMove: null
      });
      return;
    }


    // Save lastFullMove for defining the nextMoveColor state (ensures color and nextMove render at the same time)
    let i;
    let lastFullMove = {};
      for (i = 0; i < (randomMoveIndex); i++) {
        lastFullMove = game.move(history[i]);
    }
    
    this.setState({ 
      fen: game.fen(), 
      randomGameIndex: randomGameIndex,
      randomMoveIndex: randomMoveIndex,
      initMove: initMove,
      initMoveData: {},
      nextMove: nextMove,
      nextMoveData: {},
      history: history,
      nextMoveColor: lastFullMove.color === 'w' ? 'White' : 'Black',
      squareStyles: {},
      answer: '',
      orientation: orientation,
      lastMove: null
    });

    this.positionTimers = [
      this.scheduleTimeout(this.makeInitMove, 100),
      this.scheduleTimeout(this.updateSquareStyling, 800)
    ];
  }

  // For initMove animation
  // For initMove animation
  makeInitMove = () => {
    const initMoveData = game.move(this.state.initMove);
    const nextMoveData = game.move(this.state.nextMove);

    // Guard: invalid moves can return null, which will crash downstream styling/board rendering
    if (!initMoveData || !nextMoveData) {
      game.reset();
      this.setState({
        fen: 'start',
        initMoveData: {},
        nextMoveData: {},
        squareStyles: {},
        lastMove: null
      });
      return;
    }

    game.undo();
    this.animateMove(initMoveData, () => {
      this.setState({ fen: game.fen(), initMoveData, nextMoveData });
      this.playCorrectMoveSound(initMoveData);
    });
  }

  // For initMove colors
  updateSquareStyling = () => {
    // Guard: move data may be empty if we bailed out
    if (!this.state.initMoveData || !this.state.initMoveData.from || !this.state.initMoveData.to) return;
    let squareStyles = {};
    squareStyles[this.state.initMoveData.from] = {backgroundColor: 'rgba(0, 255, 0, 0.3)'};
    squareStyles[this.state.initMoveData.to] = {backgroundColor: 'rgba(0, 255, 0, 0.3)'};
    this.setState({ squareStyles: squareStyles });
  }

  // Validate user move input
  onDrop = ({ sourceSquare, targetSquare, piece }, fromClick = false) => {
    if (this.pieceMotion || this.state.correct || !this.state.nextMoveData.from) return;
    if (this.state.nextMoveData.from === sourceSquare 
       && this.state.nextMoveData.to === targetSquare
       && (this.state.nextMoveData.color + this.state.nextMoveData.piece.toUpperCase()) === piece) {
        if(!this.props.timed) {
          this.props.callbackDisableSettings(true);
        }
        const move = game.move(this.state.nextMove);
        if (!move) return;

        const onLand = () => {
          this.playCorrectMoveSound(move);
          reportTrainingActivity("notation");
          this.showCorrectConfetti();
          this.setState({
            answer: 'correct',
            fen: game.fen(),
            correctMoves: this.state.correctMoves + 1,
            correct: true,
            selectedSquare: null,
            legalTargets: [],
            lastMove: {
              from: sourceSquare,
              to: targetSquare,
              color: move.color
            }
          });
        };
        if (fromClick) this.animateMove(move, onLand);
        else onLand();
       } else if (sourceSquare === targetSquare) {
        // Skip if piece is dropped onto original square
       } else {
         this.setState({ answer: 'incorrect', incorrect: true, selectedSquare: null, legalTargets: [] });
       }
  }

  // Only allow correct colored pieces to be dragged
  allowDrag = ({ piece }) => {
    if (this.pieceMotion || this.state.correct) return false;
    if (piece.charAt(0) === this.state.nextMoveData.color) {
      return true;
    } else {
      return false;
    }
  }

  clearSelection = () => {
    if (this.state.selectedSquare || (this.state.legalTargets && this.state.legalTargets.length)) {
      this.setState({ selectedSquare: null, legalTargets: [] });
    }
  };

  getLegalTargets = (fromSquare) => {
    if (!fromSquare) return [];
    try {
      const moves = game.moves({ square: fromSquare, verbose: true });
      if (!moves || !moves.length) return [];
      return moves.map((m) => m.to);
    } catch (_) {
      return [];
    }
  };

  onSquareClick = (square) => {
    if (this.pieceMotion || this.state.correct) return;
    const piece = game.get(square);

    if (!this.state.selectedSquare) {
      if (!piece || piece.color !== this.state.nextMoveData.color) return;
      const targets = this.getLegalTargets(square);
      this.setState({ selectedSquare: square, legalTargets: targets });
      return;
    }

    if (square === this.state.selectedSquare) {
      this.clearSelection();
      return;
    }

    // switch selection if clicking another own piece
    if (piece && piece.color === this.state.nextMoveData.color) {
      const targets = this.getLegalTargets(square);
      this.setState({ selectedSquare: square, legalTargets: targets });
      return;
    }

    const from = this.state.selectedSquare;
    const selectedPiece = game.get(from);
    if (!selectedPiece || selectedPiece.color !== this.state.nextMoveData.color) {
      this.clearSelection();
      return;
    }

    this.onDrop({ sourceSquare: from, targetSquare: square, piece: selectedPiece.color + selectedPiece.type.toUpperCase() }, true);
  };

  onSquareRightClick = () => {
    this.clearSelection();
  };



  // Wait for movePrompt animation to end
  onAnimationEnd = () => {
    if (this.state.correct) {
      this.setState({ incorrect: false, correct: false });
      this.newPosition();
    }
    this.setState({ incorrect: false, correct: false });

    if(!this.props.timed) {
      this.scheduleTimeout(() => {
        this.props.callbackDisableSettings(false)
      }, 800);
    }
  }

  /* ====================================== Render Function ====================================== */

  render() {
    const incorrect = this.state.incorrect;
    const correct = this.state.correct;

    const effectiveCalcWidth = (dims) => {
      const base = this.props.calcWidth ? this.props.calcWidth(dims) : Math.min(dims.screenWidth, dims.screenHeight);
      if (this.props.preview) {
        const cap = Number(this.props.previewMaxWidth) || 160;
        return Math.min(base, cap);
      }
      return base;
    };



    const renderSquareStyles = { ...(this.state.squareStyles || {}) };

    if (this.state.lastMove) {
      const { from, to } = this.state.lastMove;
      renderSquareStyles[from] = {
        ...(renderSquareStyles[from] || {}),
        backgroundColor: "rgba(255, 215, 0, 0.45)"
      };
      renderSquareStyles[to] = {
        ...(renderSquareStyles[to] || {}),
        backgroundColor: "rgba(255, 215, 0, 0.45)"
      };
    }

    if (this.state.selectedSquare) {
      renderSquareStyles[this.state.selectedSquare] = {
        ...(renderSquareStyles[this.state.selectedSquare] || {}),
        boxShadow: "inset 0 0 0 3px rgba(170, 80, 255, 0.75)"
      };
    }

    if (this.state.legalTargets && this.state.legalTargets.length) {
      for (const toSq of this.state.legalTargets) {
        const existing = renderSquareStyles[toSq] || {};
        const dot = "radial-gradient(circle at center, rgba(170, 80, 255, 0.55) 18%, rgba(0,0,0,0) 20%)";
        const mergedBg = existing.backgroundImage ? (existing.backgroundImage + ", " + dot) : dot;
        renderSquareStyles[toSq] = {
          ...existing,
          backgroundImage: mergedBg,
          backgroundRepeat: existing.backgroundRepeat ? existing.backgroundRepeat + ", no-repeat" : "no-repeat",
          backgroundPosition: existing.backgroundPosition ? existing.backgroundPosition + ", center" : "center",
          backgroundSize: existing.backgroundSize ? existing.backgroundSize + ", 100% 100%" : "100% 100%"
        };
      }
    }

    return (
      <div>
        {this.state.confetti.length > 0 && (
          <div className="notation-correct-confetti" aria-hidden="true">
            {this.state.confetti.map((piece) => (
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
        <Timer 
          time={this.state.time - this.state.timerCount} 
          display={this.props.timed ? 'block' : 'none'} />
        <div ref={this.boardRef} className="piece-motion-board">
          <Chessboard
            position={this.state.fen}
            transitionDuration={0}
            squareStyles={renderSquareStyles}
            onDrop={this.onDrop}
            allowDrag={this.allowDrag}
            showNotation={this.props.showNotation}
            orientation={this.props.orientation === 'random' ? this.state.orientation : this.props.orientation}
            calcWidth={effectiveCalcWidth}
            onSquareClick={this.onSquareClick}
            onSquareRightClick={this.onSquareRightClick}
            pieceTheme={this.props.pieceTheme === "alpha" ? ALPHA_PIECES : DEFAULT_PIECES}
            {...stripPieceProps(BOARD_THEMES[this.props.boardTheme || DEFAULT_THEME])}
          />
        </div>
        <div 
        id='movePrompt' >
          {this.state.nextMoveColor === 'White' ? <FontAwesomeIcon icon={whiteCircle} /> : <FontAwesomeIcon icon={blackCircle} />}   
          <span> </span>
          <span 
          onAnimationEnd={this.onAnimationEnd}
          className={incorrect ? 'incorrect' : (correct ? 'correct' : '')}>
            {this.state.nextMove}
            </span>
        </div>
      </div>
    );
  }
}

function Timer(props) {
  return (
    <div 
      className="timer-container" 
      style={props.time < 10 ? {color: 'red', display: props.display} : {display: props.display}} >
      <div>{props.time}</div>
    </div>
  );
}


export default Board;
