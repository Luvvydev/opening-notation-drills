import * as ChessModule from 'chess.js';
import { checkedKingSquare, withCheckHighlight, moveSoundFile, isLowTime, createGameAudio } from './liveGameFeedback';
const Chess = ChessModule.Chess || ChessModule.default || ChessModule;

test('check highlights only the checked king and takes priority over ordinary capture audio', () => {
  const game = new Chess('4k3/8/8/8/8/8/4R3/4K3 b - - 0 1');
  expect(checkedKingSquare(game)).toBe('e8');
  expect(withCheckHighlight({ e2: { color: 'white' } }, game)).toMatchObject({ e8: { backgroundColor: expect.stringContaining('220') }, e2: { color: 'white' } });
  expect(moveSoundFile({ color: 'w', captured: 'p' }, 'w', game)).toBe('move-check');
  expect(checkedKingSquare(new Chess())).toBeNull();
});
test('ordinary move, capture and promotion sound selection and ten second threshold', () => {
  const game = new Chess();
  expect(moveSoundFile({ color: 'w' }, 'w', game)).toBe('move-self');
  expect(moveSoundFile({ color: 'b' }, 'w', game)).toBe('move-opponent');
  expect(moveSoundFile({ color: 'w', captured: 'p' }, 'w', game)).toBe('capture');
  expect(moveSoundFile({ color: 'w', promotion: 'q' }, 'w', game)).toBe('promote');
  expect(isLowTime(30000)).toBe(false);
  expect(isLowTime(10001)).toBe(false);
  expect(isLowTime(10000)).toBe(true);
  expect(isLowTime(null)).toBe(false);
});
test('sound preference is respected and game feedback uses one channel', () => {
  const AudioBefore = global.Audio;
  const instance = { play: jest.fn(() => Promise.resolve()), pause: jest.fn() };
  global.Audio = jest.fn(() => instance);
  try {
    const audio = createGameAudio();
    audio.play('game-start', false);
    expect(global.Audio).not.toHaveBeenCalled();
    audio.play('game-start', true);
    audio.play('game-end', true);
    expect(global.Audio).toHaveBeenCalledTimes(1);
    expect(instance.pause).toHaveBeenCalledTimes(1);
    expect(instance.src).toContain('/sounds/game-end.mp3');
    audio.stop();
    expect(instance.pause).toHaveBeenCalledTimes(2);
  } finally { global.Audio = AudioBefore; }
});
