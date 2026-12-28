import React from 'react';
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { Link, MemoryRouter } from 'react-router-dom';
import GameReview from './GameReview';
import { httpsCallable } from 'firebase/functions';
import { useAuth } from '../auth/AuthProvider';

jest.mock('../auth/AuthProvider', () => ({ useAuth: jest.fn() }));
jest.mock('../firebase', () => ({ auth: { currentUser: { uid: 'test-user' } }, functions: {} }));
jest.mock('firebase/functions', () => ({ httpsCallable: jest.fn() }));

jest.mock('./TopNav', () => () => null);
let mockReviewBoard;
jest.mock('chessboardjsx', () => props => { mockReviewBoard = props; return <div>Chessboard</div>; });
jest.mock('../utils/trackEvent', () => ({ trackEvent: jest.fn(), getExperimentVariant: () => 'control' }));

const originalFetch = window.fetch;
const originalWorker = window.Worker;
const searches = jest.fn();
class TestStockfish {
  postMessage(command) {
    const respond = data => setTimeout(() => this.onmessage({ data }), 1);
    if (command === 'uci') respond('uciok');
    if (command === 'isready') respond('readyok');
    if (command.startsWith('go ')) {
      searches(command);
      respond('bestmove e2e4');
    }
  }
  terminate() {}
}

beforeEach(() => {
  window.localStorage.clear();
  useAuth.mockReturnValue({ user: { uid: 'test-user' }, membershipActive: false });
  httpsCallable.mockReset();
  searches.mockClear();
  window.Worker = TestStockfish;
  jest.spyOn(window.HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
  window.matchMedia = () => ({ matches: false, addListener: jest.fn(), removeListener: jest.fn() });
});
afterEach(() => {
  cleanup();
  window.fetch = originalFetch;
  window.Worker = originalWorker;
  jest.useRealTimers();
  jest.restoreAllMocks();
});

test('puzzle shortcut opens pack creation, computer shortcut changes modes without clearing import fields', () => {
  jest.useFakeTimers();
  const screen = render(<MemoryRouter initialEntries={['/my-games?mode=puzzles']}>
    <Link to="/my-games?mode=play">Computer shortcut</Link>
    <Link to="/my-games">Review shortcut</Link>
    <GameReview />
  </MemoryRouter>);
  expect(screen.getByRole('button', { name: 'Create Mistake Pack from recent games' })).toBeTruthy();
  const name = screen.getByPlaceholderText(/username/i);
  fireEvent.change(name, { target: { value: 'sample-player' } });
  fireEvent.click(screen.getByText('Computer shortcut'));
  expect(screen.getByRole('heading', { name: 'Play vs Computer' })).toBeTruthy();
  fireEvent.click(screen.getByText('Review shortcut'));
  expect(screen.getByPlaceholderText(/username/i).value).toBe('sample-player');
  screen.unmount();
  jest.useRealTimers();
});



test.each([null, { uid: 'test-user' }])('free PGN review completes without pack authorization for %j', async user => {
  useAuth.mockReturnValue({ user, membershipActive: false });
  httpsCallable.mockReturnValue(jest.fn().mockRejectedValue({ code: 'functions/unavailable' }));
  const screen = render(<MemoryRouter initialEntries={['/my-games']}><GameReview /></MemoryRouter>);
  fireEvent.click(screen.getByLabelText('Paste or upload PGN'));
  fireEvent.change(screen.getByPlaceholderText('Paste a PGN here'), { target: { value: '1. e4 e5 2. Nf3 Nc6 *' } });
  fireEvent.click(screen.getByText('Load PGN'));
  await screen.findByText(/^Review game$/i);
  expect(searches).toHaveBeenCalled();
  expect(httpsCallable).not.toHaveBeenCalled();
  expect(screen.queryByText(/Could not verify pack access/)).toBeNull();
  screen.unmount();
});

async function loadPackGames() {
  const pgn = '[White "sample-player"]\n[Black "opponent"]\n[Result "1-0"]\n\n1. e4 e5 1-0';
  const month = new Date().toISOString().slice(0, 7).replace('-', '/');
  window.fetch = jest.fn(async url => ({
    status: 200, ok: true,
    json: async () => url.endsWith('/games/' + month)
      ? { games: [{ uuid: 'sample', end_time: 1700000000, pgn, white: { username: 'sample-player' }, black: { username: 'opponent' } }] }
      : { games: [], archives: [] }
  }));
  const view = render(<MemoryRouter initialEntries={['/my-games?mode=puzzles']}><GameReview /></MemoryRouter>);
  const field = view.getByPlaceholderText('Enter a Chess.com username');
  fireEvent.change(field, { target: { value: 'sample-player' } });
  fireEvent.submit(field.closest('form'));
  await view.findByRole('button', { name: 'Review sample-player versus opponent' });
  fireEvent.click(view.getByRole('button', { name: 'Create Mistake Pack from recent games' }));
  return view;
}

test.each(['functions/permission-denied', 'functions/unavailable', 'denied response'])('pack access fails closed on %s', async code => {
  useAuth.mockReturnValue({ user: { uid: 'test-user' }, membershipActive: true });
  const authorize = code === 'denied response'
    ? jest.fn().mockResolvedValue({ data: { allowed: false } })
    : jest.fn().mockRejectedValue({ code });
  httpsCallable.mockReturnValue(authorize);
  const view = await loadPackGames();
  await view.findByText(/Could not verify pack access/);
  expect(httpsCallable).toHaveBeenCalledWith({}, 'authorizeGameReview');
  expect(authorize).toHaveBeenCalledWith({ action: 'pack' });
  expect(searches).not.toHaveBeenCalled();
  expect(view.queryByRole('button', { name: 'Open Mistake Pack' })).toBeNull();
  expect(view.getByText('View Premium').getAttribute('href')).toBe('/about');
  view.unmount();
});

test.each([null, { uid: 'test-user' }])('pack creation is gated for nonmembers %j', async user => {
  useAuth.mockReturnValue({ user, membershipActive: false });
  const view = await loadPackGames();
  await view.findByText(/Combine mistakes from 10, 20 or 30 games with Premium/);
  expect(httpsCallable).not.toHaveBeenCalled();
  expect(searches).not.toHaveBeenCalled();
  expect(view.getByText('View Premium').getAttribute('href')).toBe('/about');
  view.unmount();
});


test('computer play treats same-square and off-board drops as cancellations without suppressing illegal move audio', async () => {
  const played = [];
  jest.spyOn(window.HTMLMediaElement.prototype, 'play').mockImplementation(function () {
    played.push(this.src);
    return Promise.resolve();
  });
  const screen = render(<MemoryRouter initialEntries={['/my-games?mode=play']}><GameReview /></MemoryRouter>);
  fireEvent.click(screen.getByRole('button', { name: 'Play White' }));
  await screen.findByRole('button', { name: 'Resign' });
  expect(typeof mockReviewBoard.onDrop).toBe('function');
  played.length = 0;
  const position = mockReviewBoard.position;
  act(() => { void mockReviewBoard.onDrop({ sourceSquare: 'e2', targetSquare: 'e2', piece: 'wP' }); });
  act(() => { void mockReviewBoard.onDrop({ sourceSquare: 'e2', targetSquare: null, piece: 'wP' }); });
  act(() => { void mockReviewBoard.onDrop({ sourceSquare: 'e2', targetSquare: 'offboard', piece: 'wP' }); });
  act(() => mockReviewBoard.onSquareClick('e2'));
  act(() => mockReviewBoard.onSquareClick('e2'));
  expect(played).toEqual([]);
  expect(mockReviewBoard.position).toBe(position);
  act(() => { void mockReviewBoard.onDrop({ sourceSquare: 'e2', targetSquare: 'e5', piece: 'wP' }); });
  expect(played).toHaveLength(1);
  expect(played[0]).toMatch(/illegal\.mp3$/);
  expect(mockReviewBoard.position).toBe(position);
  expect(searches).not.toHaveBeenCalled();
});
