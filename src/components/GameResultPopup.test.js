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


test('multiplayer result shows the winning color, own updated rating, and three move grades without player cards', async () => {
  const ui = render(<GameResultPopup title="You won" outcome="win" reason="Opponent resigned" detail="Rated · 10+0" multiplayer playerColor="white" ratingChange={12}
    players={[{ side: "white", name: "Alice", rating: 1200, won: true }, { side: "black", name: "Bob", rating: 1300, provisional: true }]}
    review={{ pgn: "1. e4 1-0" }} analyze={async () => ({ counts: { brilliant: 1, critical: 2, best: 3, excellent: 4 }, summary: "You won." })}
    onNewGame={() => {}} onClose={() => {}} />);
  expect(ui.getByRole('heading', { name: 'White won' })).toBeTruthy();
  expect(ui.getByText('By resignation')).toBeTruthy();
  expect(ui.getByText('1212')).toBeTruthy();
  expect(ui.getByText('+12')).toBeTruthy();
  expect(ui.queryByText('Alice')).toBeNull();
  expect(ui.queryByText('Bob')).toBeNull();
  expect(ui.queryByText('1300?')).toBeNull();
  expect(await ui.findByText("Brilliant")).toBeTruthy();
  expect(ui.getByText("Great")).toBeTruthy();
  expect(ui.getByText("Best")).toBeTruthy();
  expect(ui.queryByText("Excellent")).toBeNull();
});

test('multiplayer result anchors to the board, not the center of the browser', () => {
  const board = document.createElement('div');
  document.body.appendChild(board);
  const rect = (left, top, width, height) => ({ left, top, width, height, right: left + width, bottom: top + height });
  const spy = jest.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function () {
    return this === board ? rect(100, 60, 600, 600) : rect(0, 0, 360, 300);
  });
  try {
    const ui = render(<GameResultPopup title="You won" outcome="win" reason="Checkmate" multiplayer boardAnchor={board} onNewGame={() => {}} onClose={() => {}} />);
    const dialog = ui.getByRole('dialog');
    expect(dialog.style.position).toBe('fixed');
    expect(dialog.style.left).toBe('220px');
    expect(dialog.style.top).toBe('210px');
    expect(dialog.parentElement.classList.contains('is-multiplayer')).toBe(true);
    fireEvent(window, new Event('resize'));
    expect(dialog.style.left).toBe('220px');
    ui.unmount();
  } finally { spy.mockRestore(); board.remove(); }
});

test('casual multiplayer results do not display a rating or player cards', () => {
  const ui = render(<GameResultPopup title="You lost" outcome="loss" reason="Checkmate"
    detail="Casual · 5+5" multiplayer playerColor="white"
    players={[{ side: 'white', name: 'Alice', rating: 1200 }, { side: 'black', name: 'Bob', rating: 1300, won: true }]}
    onNewGame={() => {}} onClose={() => {}} />);
  expect(ui.getByRole('heading', { name: 'Black won' })).toBeTruthy();
  expect(ui.getByText('By checkmate')).toBeTruthy();
  expect(ui.getByText('Casual · 5+5')).toBeTruthy();
  expect(ui.queryByText('1200')).toBeNull();
  expect(ui.queryByText('Bob')).toBeNull();
});
