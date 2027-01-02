import React from 'react';
import { cleanup, fireEvent, render, waitForElement } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import GameReview from './GameReview';

jest.mock('../auth/AuthProvider', () => ({ useAuth: () => ({}) }));
jest.mock('../firebase', () => ({ functions: {} }));
jest.mock('./TopNav', () => () => null);
jest.mock('chessboardjsx', () => () => null);
jest.mock('../utils/trackEvent', () => ({ trackEvent: jest.fn(), getExperimentVariant: () => 'control' }));
jest.mock('../review/stockfishWorker', () => ({
  createReviewWorkerHandle: async (enginePath, multiPv) => ({ enginePath, multiPv }),
  disposeReviewWorkerHandle: jest.fn(),
}));

const player = 'sample-player';
const reviewIntro = 'Pick a game to review, then practice the moves you missed.';
const originalFetch = global.fetch;
const base = `https://api.chess.com/pub/player/${player}/games/`;
const now = new Date();
const monthPath = offset => {
  const month = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + offset));
  return month.toISOString().slice(0, 7).replace('-', '/');
};
const response = (body, status = 200) => ({
  status, ok: status < 400, json: async () => body,
});
const game = (opponent, endTime) => ({
  uuid: opponent,
  pgn: '[Result "1-0"]\n\n1. e4 e5 1-0',
  end_time: endTime,
  white: { username: player },
  black: { username: opponent },
});

function loadGames() {
  const view = render(<MemoryRouter><GameReview /></MemoryRouter>);
  const field = view.getByPlaceholderText('Enter a Chess.com username');
  fireEvent.change(field, { target: { value: player } });
  fireEvent.submit(field.closest('form'));
  return view;
}

beforeEach(() => {
  window.localStorage.clear();
  jest.spyOn(window.HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
  window.matchMedia = () => ({ matches: false, addListener: jest.fn(), removeListener: jest.fn() });
});

afterEach(() => {
  cleanup();
  jest.restoreAllMocks();
  global.fetch = originalFetch;
});

test.each([
  ['/my-games', false],
  ['/my-games?mode=puzzles', true],
  ['/my-games?focus=weakness&category=conversion', true],
])('uses the expected advanced training default on a first visit to %s', (path, expectedOpen) => {
  const view = render(<MemoryRouter initialEntries={[path]}><GameReview /></MemoryRouter>);
  const advanced = view.getByLabelText('Mistake Packs and weakness training').closest('details');

  expect(advanced.open).toBe(expectedOpen);
  expect(view.getByRole('button', { name: 'Load recent games' })).toBeTruthy();
  expect(advanced.querySelector('[aria-label="Number of recent games"]')).toBeTruthy();
});

test('opens advanced training on a return visit in the same browser', () => {
  const firstVisit = render(<MemoryRouter><GameReview /></MemoryRouter>);
  expect(firstVisit.getByLabelText('Mistake Packs and weakness training').closest('details').open).toBe(false);
  expect(firstVisit.getByText(reviewIntro)).toBeTruthy();
  firstVisit.unmount();

  const returnVisit = render(<MemoryRouter><GameReview /></MemoryRouter>);
  expect(returnVisit.getByLabelText('Mistake Packs and weakness training').closest('details').open).toBe(true);
  expect(returnVisit.queryByText(reviewIntro)).toBeNull();
  expect(returnVisit.getByRole('button', { name: 'Load recent Chess.com games' })).toBeTruthy();
});

test('counts a return while the review workspace stays mounted', () => {
  const view = render(<MemoryRouter><GameReview active /></MemoryRouter>);
  const advanced = view.getByLabelText('Mistake Packs and weakness training').closest('details');
  expect(advanced.open).toBe(false);
  view.rerender(<MemoryRouter><GameReview active={false} /></MemoryRouter>);
  view.rerender(<MemoryRouter><GameReview active /></MemoryRouter>);
  expect(advanced.open).toBe(true);
  expect(view.queryByText(reviewIntro)).toBeNull();

  advanced.open = false;
  fireEvent(advanced, new Event('toggle'));
  view.rerender(<MemoryRouter><GameReview active={false} /></MemoryRouter>);
  view.rerender(<MemoryRouter><GameReview active /></MemoryRouter>);
  expect(advanced.open).toBe(true);
});

test('opens advanced training for players with existing mistake practice', () => {
  window.localStorage.setItem('chessdrills_reviewed_mistakes_v1', JSON.stringify(['completed-puzzle']));
  const view = render(<MemoryRouter><GameReview /></MemoryRouter>);
  expect(view.getByLabelText('Mistake Packs and weakness training').closest('details').open).toBe(true);
  expect(view.queryByText(reviewIntro)).toBeNull();
});

test('renders available games before a slow month finishes and keeps them when it fails', async () => {
  let finishPreviousMonth;
  const previousMonth = new Promise(resolve => { finishPreviousMonth = resolve; });
  global.fetch = jest.fn(async url => {
    if (url === base + monthPath(0)) return response({ games: [game('latest-opponent', 300)] });
    if (url === base + monthPath(-1)) return previousMonth;
    if (url === base + 'archives') return response({ archives: [base + monthPath(-2)] });
    if (url === base + monthPath(-2)) return response({ games: [game('older-opponent', 100)] });
    return response({});
  });

  const view = loadGames();
  await waitForElement(() => view.getByLabelText(`Review ${player} versus latest-opponent`));
  expect(view.queryByText('Loading recent games…')).toBeNull();
  expect(view.getByRole('button', { name: 'Load recent games' }).disabled).toBe(true);

  finishPreviousMonth(response({}, 503));
  await waitForElement(() => view.getByLabelText(`Review ${player} versus older-opponent`));
  expect(view.getByLabelText(`Review ${player} versus latest-opponent`)).toBeTruthy();
  expect(view.queryByText('Could not load games from Chess.com.')).toBeNull();
});

test('shows a retryable error when no archive responds', async () => {
  global.fetch = jest.fn(async () => response({}, 503));
  const view = loadGames();
  await waitForElement(() => view.getByText('Could not load games from Chess.com.'));
  expect(view.getByRole('button', { name: 'Load recent games' }).disabled).toBe(false);
});

test('ends a stalled lookup at its deadline while keeping the available games', async () => {
  const setTimeout = window.setTimeout;
  jest.spyOn(window, 'setTimeout').mockImplementation((callback, delay, ...args) =>
    setTimeout(callback, delay === 12000 ? 50 : delay, ...args));
  global.fetch = jest.fn(async (url, options) => {
    if (url === base + monthPath(0)) return response({ games: [game('latest-opponent', 300)] });
    if (url === base + monthPath(-1)) return new Promise((resolve, reject) => {
      options.signal.addEventListener('abort', () => reject(new Error('Request cancelled')), { once: true });
    });
    return response({});
  });

  const view = loadGames();
  await waitForElement(() => view.getByLabelText(`Review ${player} versus latest-opponent`));
  await waitForElement(() => {
    const button = view.getByRole('button', { name: 'Load recent games' });
    if (button.disabled) throw new Error('Lookup is still running');
    return button;
  });
  expect(view.queryByText('Could not load games from Chess.com.')).toBeNull();
});

test.each([
  ['white', '1-0', 'Sample-Player'],
  ['black', '1-0', 'opponent'],
  ['black', '0-1', 'Sample-Player'],
  ['white', '1/2-1/2', null],
])('marks the searched %s player and the winner for %s', async (searchedSide, result, winner) => {
  const white = searchedSide === 'white' ? 'Sample-Player' : 'opponent';
  const black = searchedSide === 'black' ? 'Sample-Player' : 'opponent';
  const entry = {
    ...game('opponent', 300),
    white: { username: white },
    black: { username: black },
    pgn: `[White "${white}"]\n[Black "${black}"]\n[Result "${result}"]\n\n1. e4 e5 ${result}`,
  };
  global.fetch = jest.fn(async url => url === base + monthPath(0)
    ? response({ games: [entry] }) : response({ archives: [] }));

  const view = loadGames();
  const row = await waitForElement(() => view.getByLabelText(`Review ${white} versus ${black}`));
  fireEvent.click(row);
  const searchedAvatar = await waitForElement(() => view.getByTitle('Searched account'));
  expect(searchedAvatar.querySelector('.gr-score-avatar.is-searched')).toBeTruthy();
  const searchedPlayer = searchedAvatar.closest('.gr-overview-player');
  expect(searchedPlayer.classList.contains('gr-overview-' + searchedSide)).toBe(true);
  expect(searchedPlayer.querySelector('.gr-score-name').textContent).toBe('Sample-Player');

  const winnerBadge = view.container.querySelector('.gr-score-winner');
  if (winner) {
    expect(winnerBadge.getAttribute('aria-label')).toBe(`${winner} won`);
    expect(searchedAvatar.contains(winnerBadge)).toBe(winner === 'Sample-Player');
  } else {
    expect(winnerBadge).toBeNull();
  }
});

test('game history displays time, both rated players, result, accuracy, standard moves and date', async () => {
  const entry = {
    ...game('opponent', 300),
    time_class: 'blitz', time_control: '300', rated: true,
    white: { username: player, rating: 326 },
    black: { username: 'opponent', rating: 305 },
    pgn: '[Result "1-0"]\n\n1. e4 e5 2. Nf3 Nc6 3. Bb5 1-0',
    accuracies: { white: 87.1, black: 0 },
  };
  global.fetch = jest.fn(async url => url === base + monthPath(0)
    ? response({ games: [entry] }) : response({ archives: [] }));
  const view = loadGames();
  const row = await waitForElement(() => view.getByRole('button', { name: `Review ${player} versus opponent` }));
  expect(view.container.querySelector('.gr-history-heading').textContent).toBe('TimePlayersResultAcc.MovesDate');
  expect(row.querySelector('.gr-history-time').getAttribute('title')).toBe('Blitz · 5m');
  expect(row.querySelector('.gr-history-time-blitz')).toBeTruthy();
  expect(row.querySelector('.gr-history-piece-white')).toBeTruthy();
  expect(row.querySelector('.gr-history-piece-black')).toBeTruthy();
  expect(row.querySelector('.gr-history-player.is-searched').textContent).toContain(player);
  expect(Array.from(row.querySelectorAll('.gr-history-rating'), el => el.textContent)).toEqual(['326', '305']);
  expect(row.querySelector('.gr-history-score').textContent).toBe('1–0');
  expect(row.querySelector('.gr-remote-result-win').textContent).toBe('W');
  expect(Array.from(row.querySelectorAll('.gr-history-accuracy > span'), el => el.textContent)).toEqual(['87.1', '0.0']);
  expect(row.querySelector('.gr-history-moves').textContent).toBe('3');
  expect(row.querySelector('.gr-history-date').textContent).toBe(new Date(300000).toLocaleDateString());
  expect(row.querySelector('.gr-remote-avatars')).toBeNull();
  expect(row.textContent).not.toContain('plies');
});

test('Lichess history keeps odd half moves rounded up, unknown accuracy blank and draw status', async () => {
  const entry = {
    id: 'lichess-test', pgn: '[Result "1/2-1/2"]\n\n1. e4 e5 2. Nf3 1/2-1/2',
    status: 'draw', moves: 'e4 e5 Nf3', createdAt: 300000,
    clock: { initial: 600, increment: 5 }, speed: 'rapid',
    players: { white: { user: { name: 'opponent' }, rating: 800 },
      black: { user: { name: player }, rating: 900 } },
  };
  global.fetch = jest.fn(async url => url.startsWith('https://lichess.org/api/games/user/')
    ? { ok: true, status: 200, text: async () => JSON.stringify(entry) } : response({ archives: [] }));
  const view = render(<MemoryRouter><GameReview /></MemoryRouter>);
  fireEvent.click(view.getByLabelText('Load recent Lichess games'));
  const field = view.getByPlaceholderText('Enter a Lichess username');
  fireEvent.change(field, { target: { value: player } });
  fireEvent.submit(field.closest('form'));
  const row = await waitForElement(() => view.getByRole('button', { name: `Review opponent versus ${player}` }));
  expect(row.querySelector('.gr-history-time-rapid')).toBeTruthy();
  expect(row.querySelector('.gr-history-player.is-searched .gr-history-piece-black')).toBeTruthy();
  expect(row.querySelector('.gr-history-score').textContent).toBe('½–½');
  expect(row.querySelector('.gr-remote-result-draw')).toBeTruthy();
  expect(row.querySelector('.gr-history-moves').textContent).toBe('2');
  expect(Array.from(row.querySelectorAll('.gr-history-accuracy > span'), el => el.textContent)).toEqual(['—', '—']);
});

test('invalid pasted PGN reports a visible, accessible error and clears on edit', () => {
  const view = render(<MemoryRouter><GameReview /></MemoryRouter>);
  fireEvent.click(view.getByLabelText('Paste or upload PGN'));
  const input = view.getByPlaceholderText('Paste a PGN here');
  fireEvent.click(view.getByText('Load PGN'));
  expect(view.getByRole('alert').textContent).toBe('Paste a PGN first.');
  fireEvent.change(input, { target: { value: 'not valid chess' } });
  expect(view.queryByRole('alert')).toBeNull();
  fireEvent.click(view.getByText('Load PGN'));
  expect(view.getByRole('alert').textContent).toBe('Could not parse that PGN.');
  expect(input.getAttribute('aria-invalid')).toBe('true');
  expect(view.getByRole('heading', { name: 'Import Game' })).toBeTruthy();
  fireEvent.change(input, { target: { value: '1. e4 e5 *' } });
  expect(view.queryByRole('alert')).toBeNull();
  expect(input.getAttribute('aria-invalid')).toBe('false');
});

test('invalid uploaded PGN opens the import panel with validation feedback', async () => {
  const view = render(<MemoryRouter><GameReview /></MemoryRouter>);
  fireEvent.click(view.getByLabelText('Paste or upload PGN'));
  const file = new File(['not valid chess'], 'invalid.pgn', { type: 'text/plain' });
  fireEvent.change(view.container.querySelector('input[type="file"]'), { target: { files: [file] } });
  await waitForElement(() => view.getByRole('alert'));
  expect(view.getByRole('alert').textContent).toBe('Could not parse that PGN.');
  expect(view.getByRole('heading', { name: 'Import Game' })).toBeTruthy();
  fireEvent.click(view.getByLabelText('Load recent Chess.com games'));
  expect(view.queryByRole('alert')).toBeNull();
});


test('a queued recent-games refresh cannot start after the review workspace unmounts', async () => {
  let queued;
  const originalSetTimeout = window.setTimeout;
  jest.spyOn(window, 'setTimeout').mockImplementation((callback, delay, ...args) => {
    if (delay === 600) queued = callback;
    return originalSetTimeout(callback, delay, ...args);
  });
  global.fetch = jest.fn(async () => response({ games: [], archives: [] }));
  const view = render(<MemoryRouter><GameReview /></MemoryRouter>);
  fireEvent.change(view.getByPlaceholderText('Enter a Chess.com username'), { target: { value: player } });
  expect(typeof queued).toBe('function');
  view.unmount();
  global.fetch.mockClear();

  // Simulate a callback already dispatched before the timer's cleanup.
  queued();
  await Promise.resolve();
  expect(global.fetch).not.toHaveBeenCalled();
});

test('unmount aborts an active recent-games lookup immediately', () => {
  const signals = [];
  global.fetch = jest.fn((url, options) => {
    signals.push(options.signal);
    return new Promise(resolve => options.signal.addEventListener('abort', () => resolve(response({})), { once: true }));
  });
  const view = loadGames();
  expect(signals.length).toBeGreaterThan(0);
  expect(signals.every(signal => !signal.aborted)).toBe(true);
  view.unmount();
  expect(signals.every(signal => signal.aborted)).toBe(true);
});
