import React from 'react';
import { act, fireEvent, render } from '@testing-library/react';
import { MemoryRouter, Route } from 'react-router-dom';
import HomeOpeningDemo, { HOME_DEMO_LINE } from './HomeOpeningDemo';
import Home from './Home';
import { useAuth } from '../auth/AuthProvider';

jest.mock('../auth/AuthProvider', () => ({ useAuth: jest.fn() }));
jest.mock('../utils/trackEvent', () => ({ trackEvent: jest.fn() }));
let mockBoardProps;
jest.mock('chessboardjsx', () => (props) => { mockBoardProps = props; return <div data-testid="demo-board" data-fen={props.position} />; });

beforeEach(() => { jest.spyOn(window.HTMLMediaElement.prototype, 'play').mockImplementation(() => Promise.resolve()); jest.spyOn(window.HTMLMediaElement.prototype, 'pause').mockImplementation(() => {}); localStorage.clear(); useAuth.mockReturnValue({ user: null }); });

test('the opening demo follows saved board and piece preferences', () => {
  localStorage.setItem('notation_trainer_opening_settings_v1', JSON.stringify({ boardTheme: 'purpleblack', pieceTheme: 'alpha' }));
  render(<MemoryRouter><HomeOpeningDemo /></MemoryRouter>);
  expect(mockBoardProps.darkSquareStyle.backgroundColor).toBe('#3A2C6E');
  expect(mockBoardProps.pieceTheme).toContain('alpha');
});

test('homepage demo rejects illegal and off-line moves, completes its London line, and resets', () => {
  jest.useFakeTimers();
  const screen = render(<MemoryRouter><HomeOpeningDemo /></MemoryRouter>);
  const Chess = require('chess.js').Chess;
  const play = (san) => {
    const game = new Chess(mockBoardProps.position);
    const move = game.moves({ verbose: true }).find((candidate) => candidate.san === san);
    act(() => { mockBoardProps.onDrop({ sourceSquare: move ? move.from : 'd1', targetSquare: move ? move.to : 'h5' }); });
  };
  const startingFen = screen.getByTestId('demo-board').getAttribute('data-fen');
  play('Qh5');
  expect(screen.getByRole('status').textContent).toMatch(/not legal/);
  expect(screen.getByTestId('demo-board').getAttribute('data-fen')).toBe(startingFen);
  play('Nf3');
  expect(screen.getByRole('status').textContent).toMatch(/try the idea in the instruction/);
  expect(screen.getByTestId('demo-board').getAttribute('data-fen')).toBe(startingFen);
  for (let ply = 2; ply < HOME_DEMO_LINE.moves.length; ply += 2) {
    play(HOME_DEMO_LINE.moves[ply]);
    act(() => { jest.advanceTimersByTime(700); });
  }
  expect(screen.getByRole('status').textContent).toMatch(/Line complete/);
  expect(screen.getByText('Train the London System →').getAttribute('href')).toBe('/openings?opening=london');
  fireEvent.click(screen.getByText('Reset'));
  expect(screen.getByTestId('demo-board').getAttribute('data-fen')).toBe(startingFen);
  screen.unmount();
  jest.useRealTimers();
});

test('reset cancels a pending automatic reply', () => {
  jest.useFakeTimers();
  const screen = render(<MemoryRouter><HomeOpeningDemo /></MemoryRouter>);
  const startingFen = screen.getByTestId('demo-board').getAttribute('data-fen');
  act(() => { mockBoardProps.onSquareClick('c1'); });
  act(() => { mockBoardProps.onSquareClick('f4'); });
  fireEvent.click(screen.getByText('Reset'));
  act(() => { jest.advanceTimersByTime(600); });
  expect(screen.getByTestId('demo-board').getAttribute('data-fen')).toBe(startingFen);
  expect(screen.getByRole('status').textContent).toMatch(/The London Bishop/);
  screen.unmount();
  jest.useRealTimers();
});

test.each(['/openings/library', '/openings/library/'])('full library search and filters work at %s', (pathname) => {
  const screen = render(<MemoryRouter initialEntries={[pathname]}><Route path="/openings/library" component={Home} /></MemoryRouter>);
  expect(screen.getByRole('heading', { name: 'Opening library' }).hidden).toBe(false);
  expect(screen.container.querySelector('.home-workspace-hero')).toBeNull();
  const cards = () => screen.container.querySelectorAll('.home-opening-card');
  const total = cards().length;
  expect(total).toBeGreaterThan(20);
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'sicilian' } });
  expect(cards().length).toBe(1);
  fireEvent.click(screen.getByRole('button', { name: 'Filters' }));
  fireEvent.click(screen.getByLabelText('White'));
  expect(cards().length).toBe(0);
  expect(screen.getByText('No openings match those filters.')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Clear search and filters' }));
  expect(cards().length).toBe(total);
});

test('guest homepage shows the full opening library without a separate puzzle shortcut', () => {
  const screen = render(<MemoryRouter><Route path="/" component={Home} /></MemoryRouter>);
  expect(screen.container.querySelectorAll('.home-opening-card').length).toBe(25);
  expect(screen.queryByText(/0\/.*lines learned/)).toBeNull();
  expect(screen.queryByText('Mistake Puzzles')).toBeNull();
  expect(screen.queryByLabelText('Move in chess notation')).toBeNull();
  const video = screen.getByLabelText('ChessDrills overview');
  expect(video.controls).toBe(true);
  expect(video.autoplay).toBe(false);
  expect(video.querySelector('source').getAttribute('src')).toContain('/media/homepage-overview.mp4');
  expect(screen.queryByLabelText('Interactive London opening demo')).toBeNull();
  expect(screen.queryByRole('heading', { name: 'Choose your training' })).toBeNull();
  expect(screen.queryByText(/Enter your username, select a game/)).toBeNull();
  expect(screen.getByRole('button', { name: 'Review a game free' })).toBeTruthy();
});

test('the homepage primary action opens Game Review and the opening library stays accessible', () => {
  const screen = render(
    <MemoryRouter initialEntries={['/home']}>
      <Route path="/home" component={Home} />
      <Route path="/my-games"><h1>Game Review</h1></Route>
    </MemoryRouter>
  );
  expect(screen.container.querySelector('#home-heading').innerHTML).toBe('Review your games.<br>Practice your openings.');
  expect(screen.getByText('Import a game from Chess.com or Lichess, or practice an opening on the board.')).toBeTruthy();
  expect(screen.getByRole('link', { name: 'Browse openings' }).getAttribute('href')).toBe('/openings/library');
  fireEvent.click(screen.getByRole('button', { name: 'Review a game free' }));
  expect(screen.getByRole('heading', { name: 'Game Review' })).toBeTruthy();
});

test('opening cards reserve space and mount their preview boards near the viewport', () => {
  const originalObserver = window.IntersectionObserver;
  const callbacks = new Map();
  window.IntersectionObserver = function (callback) {
    this.observe = (element) => callbacks.set(element, callback);
    this.disconnect = jest.fn();
  };
  try {
    const screen = render(<MemoryRouter initialEntries={['/openings/library']}><Route path="/openings/library" component={Home} /></MemoryRouter>);
    const thumbnails = screen.container.querySelectorAll('.home-opening-thumb');
    expect(thumbnails).toHaveLength(25);
    expect(screen.queryAllByTestId('demo-board')).toHaveLength(0);
    const showThumbnail = callbacks.get(thumbnails[0]);
    act(() => showThumbnail([{ isIntersecting: false }]));
    expect(screen.queryAllByTestId('demo-board')).toHaveLength(0);
    act(() => showThumbnail([{ isIntersecting: true }]));
    expect(thumbnails[0].querySelector('[data-testid="demo-board"]')).toBeTruthy();
    expect(screen.getAllByTestId('demo-board')).toHaveLength(1);
    act(() => showThumbnail([{ isIntersecting: false }]));
    expect(screen.queryAllByTestId('demo-board')).toHaveLength(0);
    act(() => showThumbnail([{ isIntersecting: true }]));
    expect(screen.getAllByTestId('demo-board')).toHaveLength(1);
    screen.unmount();
  } finally {
    window.IntersectionObserver = originalObserver;
  }
});

test('lesson guidance hides the answer until Hint and waits before Black replies', () => {
  jest.useFakeTimers();
  const screen = render(<MemoryRouter><HomeOpeningDemo /></MemoryRouter>);
  expect(screen.getByRole('status').textContent).toContain(HOME_DEMO_LINE.explanations[2]);
  expect(screen.queryByText(/Play Bf4:/)).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Hint' }));
  expect(screen.getByText('Play Bf4: c1 → f4.')).toBeTruthy();
  expect(mockBoardProps.squareStyles.f4).toBeTruthy();
  act(() => { mockBoardProps.onDrop({ sourceSquare: 'c1', targetSquare: 'f4' }); });
  const playerFen = mockBoardProps.position;
  expect(window.HTMLMediaElement.prototype.play).toHaveBeenCalled();
  act(() => { jest.advanceTimersByTime(600); });
  expect(mockBoardProps.position).toBe(playerFen);
  act(() => { jest.advanceTimersByTime(100); });
  expect(mockBoardProps.position).not.toBe(playerFen);
  expect(screen.getByRole('status').textContent).toContain('Solidify!');
  expect(screen.queryByText(/Play Bf4:/)).toBeNull();
  screen.unmount();
  jest.useRealTimers();
});

test.each([
  [false, 'Practice your openings.', 'Unlimited game reviews and opening practice.'],
  [true, 'Train your weaknesses.', 'Personalized training based on your games.']
])('signed-in homepage uses member copy (premium: %s)', (membershipActive, headline, note) => {
  useAuth.mockReturnValue({ user: { uid: 'home-member' }, membershipActive, userDocLoading: true });
  const screen = render(<MemoryRouter initialEntries={['/home']}><Route path="/home" component={Home} /></MemoryRouter>);
  expect(screen.container.querySelector('#home-heading').textContent).toBe('Review your games.' + headline);
  expect(screen.getByRole('button', { name: 'Review a game' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Review a game free' })).toBeNull();
  expect(screen.getByText(note)).toBeTruthy();
});
