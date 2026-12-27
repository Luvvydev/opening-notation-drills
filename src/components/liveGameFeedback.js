// Pure helpers for live feedback. No evaluation or move suggestions.
export const LOW_TIME_MS = 10000;

export function checkedKingSquare(chess) {
  if (!chess?.in_check()) return null;
  for (const file of 'abcdefgh') {
    for (const rank of '12345678') {
      const square = file + rank;
      const piece = chess.get(square);
      if (piece?.type === 'k' && piece.color === chess.turn()) return square;
    }
  }
  return null;
}

export function withCheckHighlight(styles, chess) {
  const square = checkedKingSquare(chess);
  return square ? { ...styles, [square]: { ...styles[square], backgroundColor: 'rgba(220, 43, 57, .72)', boxShadow: 'inset 0 0 0 3px #f45b67' } } : styles;
}

export function moveSoundFile(move, side, chess) {
  if (chess?.in_check()) return 'move-check';
  if (move.promotion) return 'promote';
  if (move.captured || /[ce]/.test(move.flags || '')) return 'capture';
  return move.color === side ? 'move-self' : 'move-opponent';
}

export function isLowTime(ms) {
  return Number.isFinite(ms) && ms <= LOW_TIME_MS;
}

// Keep one audio channel for game events so a higher-priority event replaces,
// rather than layers over, a previous move or warning. Retain existing samples.
export function createGameAudio() {
  let audio, context, source, aborter;
  const buffers = new Map();
  const files = ['move-self', 'move-opponent', 'capture', 'move-check', 'promote', 'premove', 'game-start', 'game-end', 'game-draw', 'tenseconds', 'notification'];
  const url = file => (process.env.PUBLIC_URL || '') + '/sounds/' + file + '.mp3';
  const stopCurrent = () => {
    if (source) { try { source.stop(); } catch (_) {} source = null; }
    if (audio) { try { audio.pause(); } catch (_) {} }
  };
  return {
    // Called from a real pointer/key gesture, enabling Safari and other
    // autoplay-restricted browsers to reuse the context for later stream events.
    prepare(enabled) {
      const Context = window.AudioContext || window.webkitAudioContext;
      if (!enabled || !Context) return;
      try {
        if (!context) {
          context = new Context();
          aborter = new AbortController();
          const current = context;
          const signal = aborter.signal;
          files.forEach(file => {
            fetch(url(file), { signal }).then(response => {
              if (!response.ok) throw new Error('Sound unavailable.');
              return response.arrayBuffer();
            }).then(bytes => new Promise((resolve, reject) => current.decodeAudioData(bytes, resolve, reject)))
              .then(buffer => { if (!signal.aborted) buffers.set(file, buffer); }).catch(() => {});
          });
        }
        if (context.state === 'suspended') context.resume().catch(() => {});
      } catch (_) {}
    },
    play(file, enabled) {
      if (!enabled || typeof Audio === 'undefined') return;
      try {
        if (file === "notification" && (source || (audio && !audio.paused))) return;
        stopCurrent();
        const buffer = buffers.get(file);
        if (context?.state === 'running' && buffer) {
          source = context.createBufferSource();
          const currentSource = source;
          source.onended = () => { if (source === currentSource) source = null; };
          source.buffer = buffer;
          source.connect(context.destination);
          source.start();
          return;
        }
        if (!audio) {
          audio = new Audio();
          audio.preload = 'auto';
        }
        audio.src = url(file);
        const playback = audio.play();
        if (playback?.catch) playback.catch(() => {});
      } catch (_) { /* Browser audio permission is not guaranteed. */ }
    },
    stop() {
      stopCurrent();
      audio = null;
      if (aborter) aborter.abort();
      if (context) { try { context.close().catch(() => {}); } catch (_) {} }
      context = null;
      buffers.clear();
    }
  };
}
