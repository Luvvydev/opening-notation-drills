import React from 'react';
import { act, fireEvent, render, waitForElement, wait } from '@testing-library/react';
import { Link, MemoryRouter } from 'react-router-dom';
import ReviewWorkspace from './ReviewWorkspace';
import * as ChessModule from 'chess.js';
import { useAuth } from '../auth/AuthProvider';
import { trainingRequest, TRAINING_POSITIONS_ADDED } from '../training/workspace';
import { trackEvent } from '../utils/trackEvent';
import { getAggressiveRepertoireReply } from '../data/aggressionTraining';
import * as fairPlayModule from '../review/fairPlayIndicator';
import { GUIDED_REVIEW_STEP_MS } from '../review/reviewNavigation';
import { readWeaknessAccounts } from '../review/weaknessInsights';

jest.mock('../auth/AuthProvider', () => ({ useAuth: jest.fn() }));
jest.mock('../training/workspace', () => ({
  ...jest.requireActual('../training/workspace'), trainingRequest: jest.fn()
}));
jest.mock('../firebase', () => ({ auth: {}, db: {}, functions: {} }));
jest.mock('./TopNav', () => () => null);
jest.mock('../utils/trackEvent', () => ({ trackEvent: jest.fn(), getExperimentVariant: () => 'A' }));

class TestStockfish {
  postMessage(command) {
    const respond = (data) => setTimeout(() => this.onmessage({ data }), 1);
    if (command === 'uci') respond('uciok');
    if (command === 'isready') respond('readyok');
    if (command.startsWith('go ')) respond('bestmove e2e4');
  }
  terminate() {}
}

beforeEach(() => {
  useAuth.mockReturnValue({ user: null, authLoading: false });
  trainingRequest.mockReset();
  window.Worker = TestStockfish;
  window.matchMedia = () => ({ matches: false, addListener: jest.fn(), removeListener: jest.fn() });
  jest.spyOn(window.HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
  jest.spyOn(window.HTMLMediaElement.prototype, 'play').mockResolvedValue();
});
const originalViewport = { width: window.innerWidth, height: window.innerHeight };
afterEach(() => {
  jest.restoreAllMocks();
  window.innerWidth = originalViewport.width;
  window.innerHeight = originalViewport.height;
});

test('lazy review renders actual pieces on first visit and retains its board when analysis completes and the route is revisited', async () => {
  window.innerWidth = 1280;
  window.innerHeight = 900;
  let frameWidth = 480;
  jest.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(() => frameWidth);
  const view = render(<MemoryRouter initialEntries={['/my-games']}><Link to="/">Home test</Link><Link to="/my-games">Review test</Link><ReviewWorkspace /></MemoryRouter>);
  expect(view.getByText('Loading your workspace…')).toBeTruthy();
  await view.findByText('Import Game');
  const stage = () => view.container.querySelector('.gr-stage-card-board');
  const square = name => stage().querySelector('[data-squareid="' + name + '"]');
  const pawnAt = name => square(name).querySelector('[data-testid="wP-' + name + '"]');
  expect(pawnAt('e2')).toBeTruthy();
  await wait(() => expect(stage().querySelector('.gr-board-stack').style.width).toBe('450px'));
  const board = square('e2');
  fireEvent.click(view.getByLabelText('Paste or upload PGN'));
  fireEvent.change(view.getByPlaceholderText('Paste a PGN here'), { target: { value: '1. e4 e5 2. Nf3 Nc6 *' } });
  fireEvent.click(view.getByText('Load PGN'));
  await view.findByText(/^Review game$/i);
  expect(square('e2')).toBe(board);
  fireEvent.keyDown(document.body, { key: 'ArrowRight' });
  await waitForElement(() => pawnAt('e4') || undefined);
  expect(pawnAt('e2')).toBeNull();

  fireEvent.click(view.getByText('Home test'));
  expect(board.closest('[hidden]')).toBeTruthy();
  frameWidth = 410;
  fireEvent.click(view.getByText('Review test'));
  expect(board.closest('[hidden]')).toBeNull();
  await wait(() => expect(stage().querySelector('.gr-board-stack').style.width).toBe('380px'));
  expect(pawnAt('e4')).toBeTruthy();
  view.unmount();
});

test('automatically refreshes recent Chess.com games when the retained workspace is revisited, but reuses a fresh lookup', async () => {
  const originalFetch = window.fetch;
  const realNow = Date.now.bind(Date);
  let elapsed = 0;
  jest.spyOn(Date, 'now').mockImplementation(() => realNow() + elapsed);
  jest.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
  const date = new Date();
  const playerBase = 'https://api.chess.com/pub/player/example/games/';
  const currentUrl = playerBase + date.getUTCFullYear() + '/' + String(date.getUTCMonth() + 1).padStart(2, '0');
  const previousDate = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() - 1, 1));
  const previousUrl = playerBase + previousDate.getUTCFullYear() + '/' + String(previousDate.getUTCMonth() + 1).padStart(2, '0');
  const makeGame = (name, offset) => ({
    uuid: name,
    end_time: Math.floor(realNow() / 1000) + offset,
    pgn: '[White "Example"]\n[Black "' + name + '"]\n\n1. e4 e5 *',
    white: { username: 'Example' }, black: { username: name },
  });
  let currentGames = [makeGame('Original', 0)];
  let failCurrent = false;
  const oldGame = makeGame('Previous', -100);
  const response = data => ({ status: 200, ok: true, json: async () => data });
  window.fetch = jest.fn(async (url) => {
    if (url === currentUrl) {
      if (failCurrent) return { status: 503, ok: false, json: async () => ({ message: 'Unavailable' }) };
      return response({ games: currentGames });
    }
    if (url === previousUrl) return response({ games: [oldGame] });
    if (url === playerBase + 'archives') return response({ archives: [previousUrl, currentUrl] });
    return response({ status: 'basic' });
  });
  const currentRequests = () => window.fetch.mock.calls.filter(([url]) => url === currentUrl);
  const view = render(<MemoryRouter initialEntries={['/my-games']}><Link to="/">Home test</Link><Link to="/my-games">Review test</Link><ReviewWorkspace /></MemoryRouter>);
  try {
    fireEvent.change(await view.findByPlaceholderText('Enter a Chess.com username'), { target: { value: 'Example' } });
    await view.findByRole('button', { name: 'Review Example versus Original' });
    await view.findByText(/^Load$/);
    expect(currentRequests()).toHaveLength(1);
    expect(currentRequests()[0][1]).toEqual(expect.objectContaining({ cache: 'no-store' }));
    expect(window.fetch).toHaveBeenCalledWith(previousUrl, expect.objectContaining({ cache: 'no-store' }));
    expect(window.fetch).toHaveBeenCalledWith(playerBase + 'archives', expect.objectContaining({ cache: 'no-store' }));

    currentGames = [makeGame('Latest', 1), ...currentGames];
    fireEvent.click(view.getByText('Home test'));
    fireEvent.click(view.getByText('Review test'));
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(currentRequests()).toHaveLength(1);

    elapsed = 61000;
    fireEvent.click(view.getByText('Home test'));
    fireEvent.click(view.getByText('Review test'));
    await view.findByRole('button', { name: 'Review Example versus Latest' });
    await view.findByText(/^Load$/);
    expect(currentRequests()).toHaveLength(2);
    expect(view.container.querySelector('.gr-remote-item').getAttribute('aria-label')).toBe('Review Example versus Latest');

    currentGames = [makeGame('Manual', 2), ...currentGames];
    fireEvent.click(view.getByLabelText('Load recent games'));
    await view.findByRole('button', { name: 'Review Example versus Manual' });
    await view.findByText(/^Load$/);
    expect(currentRequests()).toHaveLength(3);

    elapsed += 61000;
    failCurrent = true;
    fireEvent(window, new Event('focus'));
    await view.findByText(/Could not load games from Chess.com. Showing available games./);
    expect(view.getByRole('button', { name: 'Review Example versus Manual' })).toBeTruthy();
    expect(currentRequests()).toHaveLength(4);

    failCurrent = false;
    currentGames = [makeGame('Recovered', 3), ...currentGames];
    fireEvent(window, new Event('focus'));
    await view.findByRole('button', { name: 'Review Example versus Recovered' });
    await view.findByText(/^Load$/);
    expect(currentRequests()).toHaveLength(5);
    expect(view.queryByText(/Showing available games/)).toBeNull();
  } finally {
    view.unmount();
    window.fetch = originalFetch;
  }
}, 20000);

test('does not publish an older Chess.com archive before the current month responds', async () => {
  const originalFetch = window.fetch;
  const date = new Date();
  const playerBase = 'https://api.chess.com/pub/player/example/games/';
  const currentUrl = playerBase + date.getUTCFullYear() + '/' + String(date.getUTCMonth() + 1).padStart(2, '0');
  const makeGame = (name, offset) => ({
    uuid: name,
    end_time: Math.floor(Date.now() / 1000) + offset,
    pgn: '[White "Example"]\n[Black "' + name + '"]\n\n1. e4 e5 *',
    white: { username: 'Example' }, black: { username: name },
  });
  const response = data => ({ status: 200, ok: true, json: async () => data });
  let resolveCurrent;
  window.fetch = jest.fn(async url => {
    if (url === currentUrl) return new Promise(resolve => { resolveCurrent = resolve; });
    if (url === playerBase + 'archives') return response({ archives: [currentUrl] });
    if (url.startsWith(playerBase)) return response({ games: [makeGame('Older', -100)] });
    return response({ status: 'basic' });
  });
  const view = render(<MemoryRouter initialEntries={['/my-games']}><ReviewWorkspace /></MemoryRouter>);
  try {
    fireEvent.change(await view.findByPlaceholderText('Enter a Chess.com username'), { target: { value: 'Example' } });
    await wait(() => expect(resolveCurrent).toBeDefined(), { timeout: 5000 });
    expect(view.queryByRole('button', { name: 'Review Example versus Older' })).toBeNull();
    resolveCurrent(response({ games: [makeGame('Newest', 0)] }));
    await view.findByRole('button', { name: 'Review Example versus Newest' });
    expect(view.container.querySelector('.gr-remote-item').getAttribute('aria-label')).toBe('Review Example versus Newest');
    await view.findByText(/^Load$/);
  } finally {
    if (resolveCurrent) resolveCurrent(response({ games: [] }));
    view.unmount();
    window.fetch = originalFetch;
  }
}, 20000);

test('keeps the full Fair Play scan and cached scores independent of recent-game refreshes', async () => {
  useAuth.mockReturnValue({ user: { uid: 'fairplay-viewer' }, userDoc: { trainingAccounts: { chesscom: 'MyAccount' } }, membershipActive: true });
  const originalFetch = window.fetch;
  const profileKey = 'chessdrills.fairPlayProfileGames.v1';
  const evidenceKey = fairPlayModule.FAIR_PLAY_HISTORY_KEY;
  const originalProfile = window.localStorage.getItem(profileKey);
  const originalEvidence = window.localStorage.getItem(evidenceKey);
  const realNow = Date.now.bind(Date);
  let elapsed = 0;
  jest.spyOn(Date, 'now').mockImplementation(() => realNow() + elapsed);
  jest.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
  const date = new Date();
  const base = 'https://api.chess.com/pub/player/scanexample/games/';
  const monthUrl = month => base + month.getUTCFullYear() + '/' + String(month.getUTCMonth() + 1).padStart(2, '0');
  const currentUrl = monthUrl(date);
  const previousUrl = monthUrl(new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() - 1, 1)));
  const pgn = '[White "ScanExample"]\n[Black "Opponent"]\n\n1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. Ba4 Nf6 5. O-O Be7 6. Re1 b5 7. Bb3 d6 8. c3 O-O *';
  const games = Array.from({ length: 250 }, (_, id) => ({
    uuid: String(id), end_time: Math.floor(realNow() / 1000) - id * 60,
    pgn, rated: true, rules: 'chess', time_class: 'blitz', time_control: '180',
    white: { username: 'ScanExample', rating: 500 }, black: { username: 'Opponent', rating: 500 },
  }));
  const metadata = games.slice(0, 173).map(game => ({
    id: game.uuid, rated: true, sourceType: 'chesscom', movesNb: 16, speedClass: 'blitz',
    playedAt: game.end_time * 1000,
    white: { name: 'ScanExample', rating: 500 }, black: { name: 'Opponent', rating: 500 },
  }));
  window.localStorage.setItem(profileKey, JSON.stringify({ 'chesscom:scanexample': metadata }));
  window.localStorage.setItem(evidenceKey, JSON.stringify(Object.fromEntries(
    games.slice(0, 130).map(game => ['chesscom:' + game.uuid, { white: -2, whiteMoves: [] }])
  )));
  let failRecent = false;
  let shortArchive = false;
  const response = data => ({ status: 200, ok: true, json: async () => data });
  window.fetch = jest.fn(async url => {
    if (url === currentUrl) {
      if (failRecent) return { status: 503, ok: false, json: async () => ({ message: 'Unavailable' }) };
      return response({ games: games.slice(0, 140) });
    }
    if (url === previousUrl) return response({ games: games.slice(140) });
    if (url === base + 'archives') return response({ archives: shortArchive ? [currentUrl] : [previousUrl, currentUrl] });
    return response({ status: 'basic' });
  });
  let hold = true;
  const held = [];
  const cancelRun = jest.fn();
  const analyzer = jest.spyOn(fairPlayModule, 'createFairPlayBatchAnalyzer').mockImplementation(() => ({
    run(game, players, onResult, side) {
      const deliver = () => onResult({ [side]: { logEvidence: -2, reviewMoves: [] } });
      if (hold) held.push(deliver);
      else Promise.resolve().then(deliver);
      return cancelRun;
    },
    dispose: jest.fn(),
  }));
  const currentRequests = () => window.fetch.mock.calls.filter(([url]) => url === currentUrl);
  const view = render(<MemoryRouter initialEntries={['/my-games']}><ReviewWorkspace /></MemoryRouter>);
  const profile = () => view.container.querySelector('.gr-fair-profile');
  const waitForProfileText = value => wait(() => expect(profile().textContent).toContain(value), { timeout: 8000 });
  try {
    fireEvent.change(await view.findByPlaceholderText('Enter a Chess.com username'), { target: { value: 'ScanExample' } });
    await waitForProfileText('130/173 scored');
    await waitForProfileText('Partial score');
    expect(currentRequests()).toHaveLength(1);
    const panel = profile();

    fireEvent.click(view.getByText('Update score'));
    await wait(() => expect(held.length).toBeGreaterThan(0), { timeout: 8000 });
    await waitForProfileText('Scanning 0 of 120');
    expect(window.fetch).toHaveBeenCalledWith(base + 'archives', expect.objectContaining({ cache: 'no-store' }));
    expect(window.fetch).toHaveBeenCalledWith(previousUrl, expect.objectContaining({ cache: 'no-store' }));
    expect(currentRequests()).toHaveLength(2);

    elapsed += 61000;
    fireEvent(window, new Event('focus'));
    await new Promise(resolve => setTimeout(resolve, 30));
    expect(currentRequests()).toHaveLength(2);
    expect(profile()).toBe(panel);

    // Even a failed explicit Load during a scan must not unmount the scanner.
    failRecent = true;
    fireEvent.click(view.getByLabelText('Load recent games'));
    await view.findByText(/Could not load games from Chess.com. Showing available games./);
    expect(profile()).toBe(panel);
    expect(profile().textContent).toContain('Scanning 0 of 120');
    expect(cancelRun).not.toHaveBeenCalled();

    hold = false;
    held.splice(0).forEach(deliver => deliver());
    await waitForProfileText('Scored 120 of 120 games.');
    await waitForProfileText('250/250 scored');
    expect(profile().textContent).toContain('Clean');
    expect(fairPlayModule.readFairPlayProfileGames('chesscom:scanexample')).toHaveLength(250);

    // A shorter but successful archive response must not erase stored history.
    failRecent = false;
    shortArchive = true;
    fireEvent.click(view.getByText('Update score'));
    await waitForProfileText('Could not load older games. Try again.');
    expect(profile().textContent).toContain('250/250 scored');
    expect(fairPlayModule.readFairPlayProfileGames('chesscom:scanexample')).toHaveLength(250);
    expect(analyzer).toHaveBeenCalled();
    expect(trainingRequest).not.toHaveBeenCalled();
    expect(Object.keys(window.localStorage).some(key => key.startsWith('chessdrills.weaknessHistory.v1:fairplay-viewer'))).toBe(false);
  } finally {
    view.unmount();
    window.fetch = originalFetch;
    if (originalProfile === null) window.localStorage.removeItem(profileKey);
    else window.localStorage.setItem(profileKey, originalProfile);
    if (originalEvidence === null) window.localStorage.removeItem(evidenceKey);
    else window.localStorage.setItem(evidenceKey, originalEvidence);
  }
}, 30000);

test.each([
  ['Chess.com', 'none', 'stockfish_17_lite'],
  ['Lichess', 'startup', 'stockfish_11'],
  ['Chess.com', 'search', 'stockfish_17_lite'],
])('%s username import completes with the selected engine after %s failure', async (source, failure, engine) => {
  const originalFetch = window.fetch;
  const originalWasm = window.WebAssembly;
  const started = [];
  const searched = [];
  let searchFailed = false;
  let archiveRequested = false;
  const pgn = '[White "Example"]\n[Black "Opponent"]\n\n1. e4 e5 2. Nf3 Nc6 *';
  window.WebAssembly = originalWasm || {};
  window.Worker = class extends TestStockfish {
    constructor(path) {
      super();
      this.path = path;
      started.push(path);
    }
    postMessage(command) {
      if (command === 'uci' && failure === 'startup' && this.path.includes('stockfish-17')) {
        setTimeout(() => this.onerror(), 0);
        return;
      }
      if (command.startsWith('go ')) {
        if (failure === 'search' && !searchFailed) {
          searchFailed = true;
          setTimeout(() => this.onerror(), 0);
          return;
        }
        searched.push([this.path, command]);
      }
      super.postMessage(command);
    }
  };
  window.fetch = jest.fn(async (url) => {
    if (url.includes('lichess.org')) {
      return { status: 200, text: async () => JSON.stringify({ id: 'sample', pgn, createdAt: 1700000000000, players: { white: { user: { name: 'Example' } }, black: { user: { name: 'Opponent' } } } }) };
    }
    const games = url.includes('/games/') && !archiveRequested
      ? [{ uuid: 'sample', end_time: 1700000000, pgn, white: { username: 'Example' }, black: { username: 'Opponent' } }]
      : [];
    archiveRequested = true;
    return { status: 200, ok: true, json: async () => ({ games }) };
  });

  const view = render(<MemoryRouter initialEntries={['/my-games']}><ReviewWorkspace /></MemoryRouter>);
  try {
    fireEvent.click(await view.findByLabelText(`Load recent ${source} games`));
    fireEvent.change(view.getByPlaceholderText(`Enter a ${source} username`), { target: { value: 'Example' } });
    const game = await view.findByRole('button', { name: 'Review Example versus Opponent' });
    fireEvent.click(game);
    await view.findByText(/^Review game$/i);

    expect(started[0]).toContain('stockfish-17');
    expect(searched).toHaveLength(5);
    expect(searched.every(([path, command]) => path.includes(failure === 'startup' ? 'stockfish-worker.js' : 'stockfish-17') && command === 'go depth 12')).toBe(true);
    expect(trackEvent).toHaveBeenCalledWith('game_review_complete', expect.objectContaining({ engine, depth: 12, multi_pv: 3 }), null, { persist: false });
  } finally {
    view.unmount();
    window.fetch = originalFetch;
    window.WebAssembly = originalWasm;
  }
});

test.each(['paid', 'already saved', 'failure', 'free', 'other account', 'unidentified PGN', 'own remote', 'other remote', 'free remote'])('completed %s review respects automatic and manual saving', async (scenario) => {
  const membershipActive = !scenario.startsWith('free');
  useAuth.mockReturnValue({ user: { uid: 'player' }, userDoc: { trainingAccounts: { chesscom: 'Example' } }, membershipActive, authLoading: false });
  const Chess = ChessModule.Chess || ChessModule.default || ChessModule;
  const game = new Chess();
  const pgn = '1. a3 a6 2. h3 h6 3. b3 b6 4. g3 g6 5. Bg2 Bg7 6. Nc3 Nc6 7. Rb1 Rb8 8. Bb2 Bb7 *';
  const nextMoves = new Map();
  pgn.split(' ').filter((token) => !token.endsWith('.') && token !== '*').forEach((san) => {
    const fen = game.fen();
    const move = game.move(san);
    nextMoves.set(fen, move.from + move.to);
  });
  const searches = [];
  window.Worker = class extends TestStockfish {
    postMessage(command) {
      if (command === 'ucinewgame') this.fairPlaySearch = true;
      if (command.startsWith('position fen ')) this.fen = command.slice('position fen '.length);
      if (!command.startsWith('go ')) {
        super.postMessage(command);
        return;
      }
      if (!this.fairPlaySearch) searches.push(command);
      const board = new Chess(this.fen);
      const candidate = board.moves({ verbose: true }).find((move) => move.from + move.to !== nextMoves.get(this.fen));
      const uci = candidate.from + candidate.to + (candidate.promotion || '');
      setTimeout(() => {
        this.onmessage({ data: `info depth 12 multipv 1 score cp 300 pv ${uci}` });
        this.onmessage({ data: `bestmove ${uci}` });
      }, 1);
    }
  };
  if (scenario === 'failure') trainingRequest.mockRejectedValueOnce(new Error('offline'));
  trainingRequest.mockResolvedValue({ added: scenario === 'already saved' ? 0 : 3 });
  const originalFetch = window.fetch;
  localStorage.removeItem('chessdrills.weaknessHistory.v1:player');
  localStorage.removeItem('chessdrills.weaknessHistory.v1:player:chesscom:example');
  const notified = jest.fn();
  window.addEventListener(TRAINING_POSITIONS_ADDED, notified);
  const view = render(<MemoryRouter initialEntries={['/my-games']}><Link to="/">Leave review</Link><Link to="/my-games">Return to review</Link><ReviewWorkspace /></MemoryRouter>);
  try {
    if (scenario.endsWith('remote')) {
      const name = scenario === 'other remote' ? 'OtherPlayer' : 'Example';
      const header = '[White "' + name + '"]\n[Black "Opponent"]\n\n';
      const response = data => ({ status: 200, ok: true, json: async () => data });
      window.fetch = jest.fn(async url => url.endsWith('/archives') ? response({ archives: [] }) :
        url.includes('/games/') ? response({ games: [{ uuid: 'training-' + name, end_time: Math.floor(Date.now() / 1000), pgn: header + pgn,
          time_class: 'blitz', rated: true, white: { username: name }, black: { username: 'Opponent' } }] }) : response({ status: 'basic' }));
      const field = await view.findByPlaceholderText('Enter a Chess.com username');
      fireEvent.change(field, { target: { value: name } });
      fireEvent.submit(field.closest('form'));
      await wait(() => expect(view.getByRole('button', { name: 'Review ' + name + ' versus Opponent' })).toBeTruthy(), { timeout: 8000 });
      fireEvent.click(view.getByRole('button', { name: 'Review ' + name + ' versus Opponent' }));
    } else {
      fireEvent.click(await view.findByLabelText('Paste or upload PGN'));
      const header = scenario === 'unidentified PGN' ? '' : '[Site "Chess.com"]\n[White "' + (scenario === 'other account' ? 'OtherPlayer' : 'Example') + '"]\n[Black "Opponent"]\n\n';
      fireEvent.change(view.getByPlaceholderText('Paste a PGN here'), { target: { value: header + pgn } });
      fireEvent.click(view.getByText('Load PGN'));
    }
    await view.findByText(/^Review game$/i);
    if (['own remote', 'free remote'].includes(scenario)) {
      await wait(() => expect(readWeaknessAccounts(localStorage, 'player')[0]?.games).toHaveLength(1));
      expect(readWeaknessAccounts(localStorage, 'player')[0].games[0]).toMatchObject({ id: 'training-Example', speed: 'blitz', rated: true });
    } else {
      expect(readWeaknessAccounts(localStorage, 'player')).toEqual([]);
    }
    expect(view.queryByText(/Saved to Personalized Training|positions added to Personalized Training|Could not save this review/i)).toBeNull();
    expect(view.queryByText('Engine lines')).toBeNull();
    fireEvent.click(view.getByRole('button', { name: 'Options' }));
    expect(view.getByText('Engine lines').closest('details').open).toBe(false);
    if (scenario.startsWith('free')) {
      expect(trainingRequest).not.toHaveBeenCalled();
      expect(view.getByLabelText('Premium required to save to Personalized Training')).toBeTruthy();
      return;
    }

    if (scenario === 'other account' || scenario === 'unidentified PGN' || scenario === 'other remote') {
      expect(trainingRequest).not.toHaveBeenCalled();
      fireEvent.click(view.getByLabelText('Save game and mistakes to Personalized Training'));
      await view.findByText('Saved to your training history.');
      expect(trainingRequest).toHaveBeenCalledTimes(1);
      expect(trainingRequest.mock.calls[0][0].review.items).toHaveLength(4);
      return;
    }
    await wait(() => expect(trainingRequest).toHaveBeenCalledTimes(1));
    if (scenario === 'failure') await view.findByText(/Could not save this review/);
    expect(view.queryByText(/Saved to Personalized Training|positions added to Personalized Training/i)).toBeNull();
    expect(notified).toHaveBeenCalledTimes(scenario === 'paid' || scenario === 'own remote' ? 1 : 0);
    const automatic = trainingRequest.mock.calls[0][0];
    expect(automatic).toMatchObject({ action: 'save_review', review: { depth: 12, multiPv: 3, puzzleCount: 4 } });
    expect(automatic.review.items).toHaveLength(3);
    if (scenario === 'own remote') return;
    const searchCount = searches.length;

    fireEvent.click(view.getByRole('button', { name: 'Options' }));
    expect(view.getByText('Review game').closest('button').className).toContain('gr-open-review-btn');
    fireEvent.click(view.getByText('Review game'));
    expect(view.queryByText('Load a game to review it')).toBeNull();
    const reviewDock = view.container.querySelector('.gr-control-dock');
    const reviewSummary = view.container.querySelector('.gr-move-summary');
    expect(reviewSummary.nextElementSibling.className).toBe('gr-review-coach-actions');
    expect(reviewDock.previousElementSibling.className).toBe('gr-review-graph-area');
    expect(reviewDock.querySelectorAll('button')).toHaveLength(4);
    expect(view.queryByText(/Saved to Personalized Training|positions added to Personalized Training|Could not save this review/i)).toBeNull();
    const practice = view.getByRole('button', { name: 'Practice missed moves from this game' });
    expect(reviewSummary.contains(practice)).toBe(false);
    expect(practice.closest('.gr-review-practice-row')).toBe(view.container.querySelector('.gr-sidebar-view-moves').lastElementChild);
    expect(practice.className).toContain('gr-button-primary');
    fireEvent.click(practice);
    fireEvent.click(view.getByRole('button', { name: 'Options' }));
    fireEvent.click(view.getByRole('button', { name: 'Auto next: On' }));
    fireEvent.click(view.getByRole('button', { name: 'Options' }));
    const progress = view.getByRole('group', { name: 'Puzzle progress' });
    expect(progress.textContent).toBe('');
    const feedback = view.container.querySelector('.cd-practice-coach .gr-puzzle-feedback');
    expect(view.container.querySelector('.gr-practice-bottom .gr-puzzle-footer')).toBeTruthy();
    expect(feedback.getAttribute('role')).toBe('status');
    expect(feedback.textContent).toBe('');
    fireEvent.click(view.getByRole('button', { name: 'Hint' }));
    expect(feedback.querySelector('.gr-puzzle-hint')).toBeTruthy();
    fireEvent.click(view.getByRole('button', { name: 'Hide hint' }));
    expect(feedback.textContent).toBe('');
    expect(view.getByRole('button', { name: 'Puzzle 1: not completed' }).getAttribute('aria-current')).toBe('step');
    const { bestMove } = automatic.review.items[0];
    fireEvent.click(view.container.querySelector(`[data-squareid="${bestMove.slice(0, 2)}"]`));
    fireEvent.click(view.container.querySelector(`[data-squareid="${bestMove.slice(2, 4)}"]`));
    expect(view.getByRole('button', { name: 'Puzzle 1: solved' }).classList.contains('is-solved')).toBe(true);
    fireEvent.click(view.getByRole('button', { name: 'Puzzle 2: not completed' }));
    expect(view.getByRole('button', { name: 'Puzzle 2: not completed' }).getAttribute('aria-current')).toBe('step');
    fireEvent.click(view.getByRole('button', { name: 'Solution' }));
    expect(view.getByRole('button', { name: 'Puzzle 2: failed' }).classList.contains('is-failed')).toBe(true);
    expect(feedback.textContent).toMatch(/Best move/);
    expect(view.container.querySelector('.gr-puzzle-explain').textContent).toMatch(/Why is this better/);
    fireEvent.click(view.getByRole('button', { name: 'Options' }));
    expect(view.getByText('Position details').closest('details').open).toBe(false);
    expect(view.queryByText('Build Mistake Pack')).toBeNull(); // A PGN has no recent games to combine.
    expect(view.queryByText(/Saved to Personalized Training|positions added to Personalized Training/i)).toBeNull();
    fireEvent.click(view.getByText('Leave review'));
    fireEvent.click(view.getByText('Return to review'));
    expect(trainingRequest).toHaveBeenCalledTimes(1);
    const options = view.getByRole('button', { name: 'Options' });
    if (options.getAttribute('aria-expanded') === 'false') fireEvent.click(options);
    fireEvent.click(view.getByLabelText('Save game and mistakes to Personalized Training'));
    await view.findByText('Saved to your training history.');
    expect(trainingRequest).toHaveBeenCalledTimes(2);
    expect(trainingRequest.mock.calls[1][0].review.items).toHaveLength(4);
    expect(searches).toHaveLength(searchCount);
  } finally {
    view.unmount();
    window.fetch = originalFetch;
    window.removeEventListener(TRAINING_POSITIONS_ADDED, notified);
  }
}, 15000);


test('London queen training reaches Qb6 through the normal computer play controls', async () => {
  const originalFetch = window.fetch;
  window.fetch = jest.fn(async () => ({ ok: false, status: 404, json: async () => ({}) }));
  const view = render(<MemoryRouter initialEntries={['/my-games?mode=play']}><ReviewWorkspace /></MemoryRouter>);
  const clickSquare = (square) => fireEvent.click(view.container.querySelector(`[data-squareid="${square}"]`));
  try {
    fireEvent.change(await view.findByLabelText('Choose your opening'), { target: { value: 'london' } });
    fireEvent.change(view.getByLabelText('Training scenario'), { target: { value: 'queen' } });
    fireEvent.click(view.getByText('Play my opening'));
    await view.findByText('London vs Early Queen Attacks');
    clickSquare('d2');
    clickSquare('d4');
    expect(view.getByRole('button', { name: 'Previous move' }).disabled).toBe(true);
    fireEvent.keyDown(document.body, { key: 'Home' });
    expect(view.getByRole('button', { name: 'Live' }).disabled).toBe(true);
    await view.findByRole('button', { name: '1. d4' });
    await view.findByRole('button', { name: '1... d5' });
    await wait(() => expect(view.getByRole('button', { name: 'Previous move' }).disabled).toBe(false));
    clickSquare('c1');
    clickSquare('f4');
    await view.findByRole('button', { name: '2... c5' });
    await wait(() => expect(view.getByRole('button', { name: 'Previous move' }).disabled).toBe(false));
    clickSquare('e2');
    clickSquare('e3');
    await view.findByRole('button', { name: '3... Qb6' });
    await wait(() => expect(view.getByRole('button', { name: 'First position' }).disabled).toBe(false));
    const moveRows = view.container.querySelectorAll('.gr-play-move-row');
    expect(moveRows).toHaveLength(3);
    expect(moveRows[0].textContent).toBe('1.d4d5');
    expect(view.getByRole('button', { name: '3... Qb6' }).getAttribute('aria-current')).toBe('step');
    fireEvent.click(view.getByRole('button', { name: '1. d4' }));
    expect(view.getByRole('button', { name: '1. d4' }).getAttribute('aria-current')).toBe('step');
    expect(view.container.querySelector('[data-testid="wP-d4"]')).toBeTruthy();
    fireEvent.click(view.getByRole('button', { name: 'First position' }));
    expect(view.container.querySelector('[data-testid="wP-d2"]')).toBeTruthy();
    fireEvent.click(view.getByRole('button', { name: 'Live' }));
    expect(view.container.querySelector('[data-testid="bQ-b6"]')).toBeTruthy();
    const live = view.getByRole('button', { name: 'Live' });
    const key = (name, options = {}, target = document.body) => fireEvent.keyDown(target, { key: name, ...options });
    expect(live.disabled).toBe(true);
    key('ArrowLeft');
    expect(view.getByRole('button', { name: '3. e3' }).getAttribute('aria-current')).toBe('step');
    expect(view.container.querySelector('[data-testid="bQ-d8"]')).toBeTruthy();
    expect(live.disabled).toBe(false);
    clickSquare('d4');
    clickSquare('d5');
    expect(view.container.querySelector('[data-testid="wP-d4"]')).toBeTruthy();
    key('ArrowRight');
    expect(view.container.querySelector('[data-testid="bQ-b6"]')).toBeTruthy();
    expect(live.disabled).toBe(true);
    key('ArrowRight');
    expect(live.disabled).toBe(true);
    key('Home');
    expect(view.container.querySelector('[data-testid="wP-d2"]')).toBeTruthy();
    key('ArrowLeft');
    expect(view.getByRole('button', { name: 'Previous move' }).disabled).toBe(true);
    key('ArrowRight');
    expect(view.container.querySelector('[data-testid="wP-d4"]')).toBeTruthy();
    key('End');
    expect(live.disabled).toBe(true);
    key('ArrowLeft', { shiftKey: true });
    key('Home', {}, view.getByLabelText('Choose your opening'));
    expect(live.disabled).toBe(true);
    fireEvent.click(view.getByRole('button', { name: 'Previous move' }));
    fireEvent.click(view.getByRole('button', { name: 'Next move' }));
    expect(live.disabled).toBe(true);
    fireEvent.click(view.getByRole('button', { name: '1. d4' }));
    fireEvent.click(view.getByRole('button', { name: '3... Qb6' }));
    expect(live.disabled).toBe(true);
    clickSquare('g1');
    clickSquare('f3');
    await view.findByRole('button', { name: '4. Nf3' });
  } finally {
    view.unmount();
    window.fetch = originalFetch;
  }
}, 10000);

test.each([
  ['london', ['d4', 'd5', 'Bf4', 'c5', 'Nf3'], 'Qb6'],
  ['london', ['d4', 'd5', 'Nf3', 'c5', 'Bf4'], 'Qb6'],
  ['italian', ['e4', 'e5', 'Nf3', 'Nc6', 'Bc4'], 'Qf6'],
  ['viennaGame', ['e4', 'e5', 'Nc3'], 'Qh4'],
  ['sicilian', ['e4', 'c5'], 'Qh5'],
  ['caroKann', ['e4', 'c6'], 'Qh5'],
])('early queen reply for %s preserves its queen', (opening, history, expected) => {
  const Chess = ChessModule.Chess || ChessModule.default || ChessModule;
  const game = new Chess();
  history.forEach((san) => expect(game.move(san)).toBeTruthy());
  const reply = getAggressiveRepertoireReply('queen', opening, history, game.fen());
  expect(reply).toBe(expected);
  expect(game.move(reply)).toBeTruthy();
  expect(game.moves({ verbose: true }).some((move) => move.captured === 'q')).toBe(false);
});

test('the scripted queen reply is skipped when the actual board allows a bishop capture', () => {
  const Chess = ChessModule.Chess || ChessModule.default || ChessModule;
  const game = new Chess();
  const history = ['d4', 'd5', 'Bf4', 'c5', 'e3'];
  history.forEach((san) => game.move(san));
  game.put({ type: 'b', color: 'w' }, 'a5');
  expect(getAggressiveRepertoireReply('queen', 'london', history, game.fen())).toBeNull();
});

test('verified Tricky move appears in the overview, board destination badge, move list and coach', async () => {
  const Chess = ChessModule.Chess || ChessModule.default || ChessModule;
  const game = new Chess();
  const pgn = '1. a3 a6 2. e4 e5 3. Bc4 Nc6 4. Qh5 Nf6 5. Qxf7# 1-0';
  ['a3', 'a6', 'e4', 'e5', 'Bc4', 'Nc6'].forEach(san => game.move(san));
  const before = game.fen();
  game.move('Qh5');
  const after = game.fen();
  const uci = move => move.from + move.to + (move.promotion || '');
  window.Worker = class extends TestStockfish {
    constructor(path) {
      super();
      this.path = path;
    }
    postMessage(command) {
      if (this.path.includes('human-model')) {
        const board = new Chess(command.fen);
        const moves = board.moves({ verbose: true }).map(uci);
        const weighted = command.fen === before ? { d1h5: .08, g1f3: .45 } : { g7g6: .19, g8f6: .52 };
        const others = moves.filter(move => weighted[move] === undefined);
        const rest = 1 - Object.values(weighted).reduce((a, b) => a + b, 0);
        setTimeout(() => this.onmessage({ data: {
          id: command.id, moves: moves.map(move => [move, weighted[move] === undefined ? rest / others.length : weighted[move]]),
        } }), 1);
        return;
      }
      if (command.startsWith('position fen ')) this.fen = command.slice('position fen '.length);
      if (!command.startsWith('go ')) {
        super.postMessage(command);
        return;
      }
      const board = new Chess(this.fen);
      const depth = Number(/depth (\d+)/.exec(command)[1]);
      let first = uci(board.moves({ verbose: true })[0]);
      let score = 'cp 0';
      let pv = first;
      if (this.fen === before) {
        first = 'g1f3'; pv = first; score = 'cp 55';
      } else if (this.fen === after) {
        first = 'g7g6'; pv = first; score = 'cp -10';
        if (command.includes('searchmoves g8f6')) {
          first = 'g8f6'; pv = 'g8f6 h5f7'; score = 'mate -1';
        }
      }
      setTimeout(() => {
        this.onmessage({ data: `info depth ${depth} multipv 1 score ${score} pv ${pv}` });
        this.onmessage({ data: `bestmove ${first}` });
      }, 1);
    }
  };
  const view = render(<MemoryRouter initialEntries={['/my-games']}><ReviewWorkspace /></MemoryRouter>);
  try {
    fireEvent.click(await view.findByLabelText('Paste or upload PGN'));
    fireEvent.change(view.getByPlaceholderText('Paste a PGN here'), { target: { value: pgn } });
    fireEvent.click(view.getByText('Load PGN'));
    await view.findByText(/^Review game$/i);
    const overview = view.getByRole('button', { name: 'White: 1 Tricky moves. Jump to first.' });
    expect(overview.disabled).toBe(false);
    fireEvent.click(overview);
    await view.findByText('Qh5 is tricky');
    const badge = view.container.querySelector('.gr-board-corner-badge-tricky');
    expect(badge.textContent).toBe('!?');
    expect(view.container.querySelector('.gr-board-move-callout-tricky').textContent).toBe('Tricky!');
    expect(view.getByLabelText('Move 7: Qh5, Tricky').querySelector('.gr-move-badge-tricky').textContent).toBe('!?');
    expect(view.getByText(/If Nf6, Qxf7#/)).toBeTruthy();
    expect(view.container.querySelector('[data-squareid="h5"] [data-testid="wQ-h5"]')).toBeTruthy();
    const moveCount = () => view.container.querySelector('.gr-moves-head').textContent;
    const timeline = view.getByLabelText('Navigate game evaluation timeline');
    const next = () => view.getByRole('button', { name: 'Review the next key moment' });
    const tick = () => act(() => { jest.advanceTimersByTime(GUIDED_REVIEW_STEP_MS); });
    expect(view.queryByRole('button', { name: 'Key moments' })).toBeNull();
    expect(timeline.value).toBe('7');
    expect(view.getByLabelText('Move 7: Qh5, Tricky').getAttribute('aria-current')).toBe('step');
    fireEvent.click(view.getByRole('button', { name: 'Explain' }));
    expect(view.getByText('Possible continuation')).toBeTruthy();
    expect(view.getByText('Possible continuation').nextElementSibling.textContent).toBe('g6');
    fireEvent.click(view.getByRole('button', { name: 'Explain' }));
    expect(view.queryByText('Possible continuation')).toBeNull();

    // A guided review must visit every intermediate board position. Each
    // ordinary key/button press remains a single-ply step.
    fireEvent.keyDown(document.body, { key: 'Home' });
    jest.useFakeTimers();
    try {
      fireEvent.click(next());
      expect(moveCount()).toContain('Start');
      expect(view.getByRole('button', { name: 'Pause guided review' })).toBeTruthy();
      const expectedPieces = [['a3','wP'], ['a6','bP'], ['e4','wP'], ['e5','bP'], ['c4','wB'], ['c6','bN'], ['h5','wQ']];
      expectedPieces.forEach(([square, piece], index) => {
        tick();
        expect(moveCount()).toContain(`${index + 1}/9`);
        expect(timeline.value).toBe(String(index + 1));
        expect(view.container.querySelector(`[data-squareid="${square}"] [data-testid="${piece}-${square}"]`)).toBeTruthy();
      });
      expect(next()).toBeTruthy();
      fireEvent.keyDown(document.body, { key: 'ArrowLeft' });
      expect(moveCount()).toContain('6/9');
      fireEvent.keyDown(document.body, { key: 'ArrowRight' });
      expect(moveCount()).toContain('7/9');
      fireEvent.click(view.getByRole('button', { name: 'Review the previous move' }));
      expect(moveCount()).toContain('6/9');
      fireEvent.click(view.getByRole('button', { name: 'Review the next move' }));
      expect(moveCount()).toContain('7/9');

      fireEvent.keyDown(document.body, { key: 'Home' });
      fireEvent.click(next());
      tick();
      fireEvent.keyDown(document.body, { key: 'ArrowRight' });
      expect(moveCount()).toContain('2/9');
      act(() => { jest.advanceTimersByTime(2000); });
      expect(moveCount()).toContain('2/9');

      fireEvent.click(next());
      fireEvent.click(view.getByRole('button', { name: 'Pause guided review' }));
      act(() => { jest.advanceTimersByTime(2000); });
      expect(moveCount()).toContain('2/9');

      fireEvent.click(next());
      tick();
      fireEvent.change(timeline, { target: { value: '7' } });
      act(() => { jest.advanceTimersByTime(2000); });
      expect(moveCount()).toContain('7/9');
      expect(timeline.value).toBe('7');

      fireEvent.click(next());
      tick();
      expect(moveCount()).toContain('8/9');
      // If move 8 is itself a key moment, start the next segment to finish.
      if (!view.queryByRole('button', { name: 'Pause guided review' })) fireEvent.click(next());
      tick();
      expect(moveCount()).toContain('9/9');
      expect(next().disabled).toBe(true);
    } finally { jest.useRealTimers(); }

    fireEvent.click(view.getByLabelText('Move 7: Qh5, Tricky'));
    expect(moveCount()).toContain('7/9');
    fireEvent.click(view.getByRole('button', { name: 'Best' }));
    expect(view.container.querySelector('[data-squareid="f3"] [data-testid="wN-f3"]')).toBeTruthy();
    expect(view.container.querySelector('[data-squareid="d1"] [data-testid="wQ-d1"]')).toBeTruthy();
    expect(view.getByLabelText('Move 7: Qh5, Tricky')).toBeTruthy();
    fireEvent.click(view.getByText('↩ Game'));
    expect(moveCount()).toContain('7/9');
    expect(view.container.querySelector('[data-squareid="h5"] [data-testid="wQ-h5"]')).toBeTruthy();
  } finally { view.unmount(); }
});

test("Profile training shortcut loads its designated account instead of a previously viewed username", async () => {
  useAuth.mockReturnValue({ user: { uid: "player" }, userDoc: { trainingAccounts: { lichess: "MyLichess" } }, membershipActive: true });
  const originalFetch = window.fetch;
  window.fetch = jest.fn(async () => ({ status: 200, ok: true, text: async () => "", json: async () => ({}) }));
  const view = render(<MemoryRouter initialEntries={["/my-games?focus=weakness&platform=lichess&username=MyLichess"]}><ReviewWorkspace /></MemoryRouter>);
  try {
    await wait(() => expect(view.getByPlaceholderText("Enter a Lichess username").value).toBe("MyLichess"));
  } finally {
    view.unmount();
    window.fetch = originalFetch;
  }
});

test('online handoff loads the exact finished game on Overview and retains the player orientation', async () => {
  const oldEnv = process.env.NODE_ENV;
  const oldFlag = process.env.REACT_APP_LICHESS_PILOT;
  process.env.NODE_ENV = 'development';
  process.env.REACT_APP_LICHESS_PILOT = 'true';
  useAuth.mockReturnValue({ user: { uid: 'pilot-member' }, userDoc: { trainingAccounts: { lichess: 'Own' } }, authLoading: false });
  const { completedPilotReview, saveCompletedPilotReview } = require('../online/pilotReview');
  const game = { id: 'abcd1234', speed: 'rapid', initialFen: 'startpos', white: { id: 'other', name: 'Other', rating: 1030 },
    black: { id: 'own', name: 'Own', rating: 1020 }, clock: { initial: 300000, increment: 5000 },
    state: { moves: 'e2e4 e7e5 g1f3', status: 'resign', winner: 'black' } };
  saveCompletedPilotReview(completedPilotReview('pilot-member', { id: 'own', username: 'Own' }, { game, phase: 'finished', color: 'black' }));
  let view;
  try {
    view = render(<MemoryRouter initialEntries={['/my-games?onlineGame=abcd1234']}><ReviewWorkspace /></MemoryRouter>);
    await view.findByText('Accuracy');
    expect(view.getByRole('heading', { name: 'Overview' })).toBeTruthy();
    await wait(() => {
      expect(view.container.querySelector('.gr-board-player-bottom .gr-board-player-name').textContent).toBe('Own');
      expect(view.container.querySelector('[data-testid="wN-f3"]')).toBeTruthy();
      expect(view.container.querySelector('[data-testid="wP-e4"]')).toBeTruthy();
      expect(view.container.querySelector('[data-testid="bP-e5"]')).toBeTruthy();
    });
    // First explicit move review should rewind, even if the engine is still analyzing.
    fireEvent.click(view.getByRole('button', { name: /Review game|Open moves/i }));
    expect(view.getByRole('heading', { name: 'Move Review' })).toBeTruthy();
    expect(view.container.querySelector('.gr-moves-head').textContent).toContain('1/3');
    await wait(() => expect(view.container.querySelector('[data-testid="wN-g1"]')).toBeTruthy());
    expect(view.container.querySelector('[data-testid="bP-e7"]')).toBeTruthy();
    fireEvent.click(view.getByRole('button', { name: 'Review the next move' }));
    await wait(() => expect(view.container.querySelector('[data-testid="bP-e5"]')).toBeTruthy());
    expect(view.container.querySelector('.gr-moves-head').textContent).toContain('2/3');
    fireEvent.keyDown(document.body, { key: 'ArrowRight' });
    await wait(() => expect(view.container.querySelector('[data-testid="wN-f3"]')).toBeTruthy());
    fireEvent.click(view.getByRole('button', { name: 'Back to overview' }));
    await view.findByText(/^Review game$/i);
    expect(view.getByRole('heading', { name: 'Overview' })).toBeTruthy();
    expect(view.getByText('Accuracy')).toBeTruthy();
    expect(view.container.querySelector('.gr-board-player-bottom .gr-board-player-name').textContent).toBe('Own');
    // Returning to a later Overview should preserve the user's move selection.
    fireEvent.click(view.getByRole('button', { name: /^Review game$/i }));
    expect(view.container.querySelector('.gr-moves-head').textContent).toContain('3/3');
    fireEvent.click(view.getByRole('button', { name: 'Options' }));
    fireEvent.click(view.getByRole('button', { name: /Create practice puzzles from your mistakes|Practice \d+ mistakes from this game/ }));
    expect(view.getByRole('heading', { name: 'Practice Mistakes' })).toBeTruthy();
    fireEvent.click(view.getByRole('button', { name: 'Back to overview' }));
    expect(view.getByRole('heading', { name: 'Overview' })).toBeTruthy();
    expect(view.getByText('Accuracy')).toBeTruthy();
    expect(view.container.querySelector('.gr-board-player-bottom .gr-board-player-name').textContent).toBe('Own');
  } finally {
    if (view) view.unmount();
    sessionStorage.clear();
    process.env.NODE_ENV = oldEnv;
    if (oldFlag === undefined) delete process.env.REACT_APP_LICHESS_PILOT;
    else process.env.REACT_APP_LICHESS_PILOT = oldFlag;
  }
});

test('computer setup has a small pilot-only back link to the Play Chess lobby', async () => {
  const oldEnv = process.env.NODE_ENV;
  const oldFlag = process.env.REACT_APP_LICHESS_PILOT;
  process.env.NODE_ENV = 'development';
  process.env.REACT_APP_LICHESS_PILOT = 'true';
  useAuth.mockReturnValue({ user: { uid: 'pilot-member' }, authLoading: false });
  const view = render(<MemoryRouter initialEntries={['/my-games?mode=play']}><ReviewWorkspace /></MemoryRouter>);
  try {
    await view.findByRole('heading', { name: 'Play vs Computer' });
    const back = view.getByRole('link', { name: 'Back to Play Chess' });
    expect(back.getAttribute('href')).toBe('/online-play');
    fireEvent.click(back);
    await wait(() => expect(view.queryByRole('heading', { name: 'Play vs Computer' })).toBeNull());
  } finally {
    view.unmount();
    process.env.NODE_ENV = oldEnv;
    if (oldFlag === undefined) delete process.env.REACT_APP_LICHESS_PILOT;
    else process.env.REACT_APP_LICHESS_PILOT = oldFlag;
  }
});

test('computer resignation opens the result popup and reviews the completed transcript', async () => {
  const originalFetch = window.fetch;
  window.fetch = jest.fn(async () => ({ ok: false, status: 404, json: async () => ({}) }));
  const view = render(<MemoryRouter initialEntries={['/my-games?mode=play']}><ReviewWorkspace /></MemoryRouter>);
  const clickSquare = square => fireEvent.click(view.container.querySelector('[data-squareid="' + square + '"]'));
  try {
    fireEvent.change(await view.findByLabelText('Choose your opening'), { target: { value: 'london' } });
    fireEvent.change(view.getByLabelText('Training scenario'), { target: { value: 'queen' } });
    fireEvent.click(view.getByText('Play my opening'));
    await view.findByText('London vs Early Queen Attacks');
    clickSquare('d2');
    clickSquare('d4');
    await view.findByRole('button', { name: '1... d5' });
    await wait(() => expect(view.getByRole('button', { name: 'Resign' }).disabled).toBe(false));
    fireEvent.click(view.getByRole('button', { name: 'Resign' }));
    expect(view.getByRole('dialog', { name: 'You lost' })).toBeTruthy();
    fireEvent.keyDown(document.body, { key: 'Home' });
    expect(view.getByRole('button', { name: 'Live' }).disabled).toBe(true);
    expect(view.container.querySelector('[data-testid="wP-d4"]')).toBeTruthy();
    await wait(() => expect(view.getByRole('button', { name: 'Game Review' }).disabled).toBe(false));
    fireEvent.click(view.getByRole('button', { name: 'Game Review' }));
    await view.findByRole('heading', { name: 'Overview' });
    expect(view.container.querySelector('[data-testid="wP-d4"]')).toBeTruthy();
    expect(view.container.querySelector('[data-testid="bP-d5"]')).toBeTruthy();
    fireEvent.click(view.getByRole('button', { name: /Review game|Open moves/i }));
    expect(view.container.querySelector('.gr-moves-head').textContent).toContain('1/2');
  } finally { view.unmount(); window.fetch = originalFetch; }
}, 12000);

test('finished-game popup analysis uses actual classified moves and never starts for an unfinished PGN', async () => {
  const Chess = ChessModule.Chess || ChessModule.default || ChessModule;
  let started = 0;
  class PreviewStockfish extends TestStockfish {
    constructor() { super(); started += 1; }
    postMessage(command) {
      if (command.startsWith('position fen ')) { this.fen = command.slice(13); return; }
      if (command.startsWith('go ')) {
        const chess = new Chess(this.fen);
        const move = chess.moves({ verbose: true })[0];
        const uci = move.from + move.to + (move.promotion || '');
        setTimeout(() => {
          this.onmessage({ data: 'info depth 12 multipv 1 score cp 0 pv ' + uci });
          this.onmessage({ data: 'bestmove ' + uci });
        }, 1);
      } else super.postMessage(command);
    }
  }
  window.Worker = PreviewStockfish;
  const { analyzeFinishedGame } = await import('./GameReview');
  const controller = new AbortController();
  const review = { pgn: '[Result "1-0"]\n\n1. a3 1-0', uid: 'preview', color: 'white', ply: 1 };
  try {
    expect(await analyzeFinishedGame({ ...review, pgn: '1. a3 *' }, controller.signal)).toBeNull();
    expect(started).toBe(0);
    const result = await analyzeFinishedGame(review, controller.signal);
    expect(result.summary).toContain('You won.');
    expect(result.counts.best + result.counts.critical + result.counts.excellent).toBe(1);
  } finally { controller.abort(); }
}, 12000);
