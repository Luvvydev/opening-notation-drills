import React from 'react';
import { act, fireEvent, render } from '@testing-library/react';
import GameResultPopup from './GameResultPopup';

test('result is immediate, real move counts appear asynchronously, and controls cannot be clicked immediately', async () => {
  jest.useFakeTimers();
  let resolve;
  const analyze = jest.fn(() => new Promise(done => { resolve = done; }));
  const review = { pgn: '1. e4 1-0', color: 'white', ply: 1 };
  const onReview = jest.fn(), onNewGame = jest.fn(), onClose = jest.fn();
  try {
    const ui = render(<GameResultPopup title="You won" outcome="win" reason="Checkmate" review={review} analyze={analyze} onReview={onReview} onNewGame={onNewGame} onClose={onClose} ratingChange={8} />);
    expect(ui.getByRole('heading', { name: 'You won' })).toBeTruthy();
    expect(ui.getByText('+8')).toBeTruthy();
    expect(ui.getByText('Analyzing your moves…')).toBeTruthy();
    expect(ui.getByRole('button', { name: 'Game Review' }).disabled).toBe(true);
    await act(async () => { await Promise.resolve(); });
    await act(async () => { resolve({ counts: { best: 5, critical: 2 }, summary: 'You won.' }); });
    expect(ui.getByText('5')).toBeTruthy();
    expect(ui.getByText('2')).toBeTruthy();
    act(() => jest.advanceTimersByTime(450));
    fireEvent.click(ui.getByRole('button', { name: 'Game Review' }));
    expect(onReview).toHaveBeenCalledTimes(1);
    ui.unmount();
    expect(analyze.mock.calls[0][1].aborted).toBe(true);
  } finally { jest.useRealTimers(); }
});


test('multiplayer popup shows player ratings and only three requested move grades', async () => {
  const ui = render(<GameResultPopup title="You won" outcome="win" reason="Checkmate" multiplayer
    players={[{ side: "white", name: "Alice", rating: 1200, won: true }, { side: "black", name: "Bob", rating: 1300, provisional: true }]}
    review={{ pgn: "1. e4 1-0" }} analyze={async () => ({ counts: { brilliant: 1, critical: 2, best: 3, excellent: 4 }, summary: "You won." })}
    onNewGame={() => {}} onClose={() => {}} />);
  expect(ui.getByText("1200")).toBeTruthy();
  expect(ui.getByText("1300?")).toBeTruthy();
  expect(await ui.findByText("Brilliant")).toBeTruthy();
  expect(ui.getByText("Great")).toBeTruthy();
  expect(ui.getByText("Best")).toBeTruthy();
  expect(ui.queryByText("Excellent")).toBeNull();
});
