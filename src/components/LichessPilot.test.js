import React from "react";
import { act, fireEvent, render, wait } from "@testing-library/react";
import { MemoryRouter, Route } from "react-router-dom";
import LichessPilot from "./LichessPilot";
import { lichessRequest, readNdjson, drainSeek } from "../online/lichessPilot";

jest.mock("../auth/AuthProvider", () => ({ useAuth: () => ({ user: { uid: "member" }, userDoc: { username: "Own", avatar: { dataUrl: "data:image/png;base64,AAAA" } } }) }));
jest.mock("../firebase", () => ({ auth: { currentUser: { uid: "member" } } }));
jest.mock("../online/lichessPilot", () => ({ ...jest.requireActual("../online/lichessPilot"), lichessRequest: jest.fn(), readNdjson: jest.fn(), drainSeek: jest.fn() }));

const session = { uid: "member", token: "mock", account: { id: "own", username: "Own", ratings: { rapid: 1029, classical: 1100 } }, expiresAt: 9999999999999 };
const gameId = "abcd1234";
const state = { type: "gameState", moves: "", status: "started", wtime: 300000, btime: 300000 };
const full = { type: "gameFull", id: gameId, speed: "rapid", variant: { key: "standard" },
  white: { id: "own", name: "Own", rating: 1029 }, black: { id: "opponent", name: "Other", rating: 1158 },
  initialFen: "startpos", clock: { initial: 300000, increment: 5000 }, state };
const waitAbort = signal => new Promise(resolve => {
  if (signal.aborted) resolve();
  else signal.addEventListener("abort", resolve, { once: true });
});
let events, game;
beforeEach(() => {
  sessionStorage.clear(); localStorage.clear(); jest.clearAllMocks();
  localStorage.setItem("notation_trainer_opening_settings_v1", JSON.stringify({ playSounds: false }));
  window.matchMedia = () => ({ matches: false, addListener: jest.fn(), removeListener: jest.fn() });
  lichessRequest.mockImplementation(async path => ({ path, json: async () => ({ nowPlaying: [] }) }));
  readNdjson.mockImplementation((response, receive, signal) => {
    if (response.path === "/api/stream/event") events = receive;
    else game = receive;
    return waitAbort(signal);
  });
  drainSeek.mockImplementation((_, signal) => waitAbort(signal));
});

test("unconnected Play Chess presents a board, connection choice and existing computer mode", async () => {
  const ui = render(<MemoryRouter><LichessPilot /></MemoryRouter>);
  expect(ui.getByRole("button", { name: /Play Online/ })).toBeTruthy();
  expect(ui.getByRole("link", { name: /Play Computer/ }).getAttribute("href")).toBe("/my-games?mode=play");
  expect(ui.container.querySelector(".gr-board-player-bottom img")).toBeTruthy();
  expect(ui.container.querySelector('[data-testid="wP-e2"]')).toBeTruthy();
  fireEvent.click(ui.getByRole("button", { name: /Play Online/ }));
  expect(ui.getByRole("button", { name: "Connect Lichess" })).toBeTruthy();
  expect(ui.queryByText("Powered by Lichess")).toBeNull();
  expect(lichessRequest).not.toHaveBeenCalled();
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
});

test("one stable board through mode selection, time controls, queue, live play and review handoff", async () => {
  sessionStorage.setItem("chessdrills.lichessPilot.session.v1", JSON.stringify(session));
  const ui = render(<MemoryRouter initialEntries={["/online-play"]}><Route path="/online-play"><LichessPilot /></Route>
    <Route path="/my-games" render={({ location }) => <p>Review route {location.search}</p>} /></MemoryRouter>);
  await ui.findByRole("button", { name: /Play Online/ });
  const board = ui.container.querySelector(".gr-board-stack");
  const square = name => ui.container.querySelector('[data-squareid="' + name + '"]');
  const firstSquare = square("e2");
  expect(ui.container.querySelector(".gr-board-player-bottom").textContent).toContain("Own(1029)");
  fireEvent.click(ui.getByRole("button", { name: /Play Online/ }));
  fireEvent.click(ui.getByRole("button", { name: /10\+0 Rapid/ }));
  fireEvent.click(ui.getByRole("button", { name: /5\+5 Rapid/ }));
  expect(ui.getByRole("button", { name: /5\+5 Rapid/ }).getAttribute("aria-expanded")).toBe("false");
  expect(ui.queryByText("Powered by Lichess")).toBeNull();
  expect(ui.getByRole("link", { name: "Manage connection" })).toBeTruthy();
  expect(ui.container.querySelector(".gr-board-player-bottom .lp-clock").textContent).toBe("5:00");
  fireEvent.click(ui.getByRole("button", { name: "Start Game" }));
  await wait(() => expect(events).toBeDefined());
  expect(ui.getByText("Finding opponent…")).toBeTruthy();
  await act(async () => { events({ type: "gameStart", game: { gameId, speed: "rapid", variant: { key: "standard" } } }); });
  await wait(() => expect(game).toBeDefined());
  act(() => game(full));
  expect(ui.container.querySelector(".gr-board-stack")).toBe(board);
  expect(square("e2")).toBe(firstSquare);
  fireEvent.click(square("e2"));
  fireEvent.click(square("e4"));
  await wait(() => expect(ui.container.querySelector('[data-testid="wP-e4"]')).toBeTruthy());
  act(() => game({ ...state, moves: "e2e4" }));
  fireEvent.click(square("g1"));
  fireEvent.click(square("f3"));
  expect(ui.getByText("Premove g1 to f3 · Cancel")).toBeTruthy();
  await act(async () => { game({ ...state, moves: "e2e4 e7e5" }); });
  await wait(() => expect(ui.container.querySelector('[data-testid="wN-f3"]')).toBeTruthy());
  expect(lichessRequest.mock.calls.filter(call => call[0].endsWith("/move/g1f3"))).toHaveLength(1);
  expect(ui.container.querySelector(".gr-board-stack")).toBe(board);
  act(() => game({ ...state, moves: "e2e4 e7e5 g1f3 b8c6" }));
  fireEvent.click(square("d2"));
  fireEvent.click(square("d4"));
  await wait(() => expect(ui.container.querySelector('[data-testid="wP-d4"]')).toBeTruthy());
  act(() => game({ ...state, moves: "e2e4 e7e5 g1f3 b8c6 d2d4" }));
  fireEvent.click(square("f3"));
  fireEvent.click(square("d4")); // Recapture onto a square still occupied by our pawn.
  expect(ui.getByText("Premove f3 to d4 · Cancel")).toBeTruthy();
  expect(ui.container.querySelector('[data-testid="wP-d4"]')).toBeTruthy();
  await act(async () => { game({ ...state, moves: "e2e4 e7e5 g1f3 b8c6 d2d4 e5d4" }); });
  await wait(() => expect(ui.container.querySelector('[data-testid="wN-d4"]')).toBeTruthy());
  expect(lichessRequest.mock.calls.filter(call => call[0].endsWith("/move/f3d4"))).toHaveLength(1);
  act(() => game({ ...state, moves: "e2e4 e7e5 g1f3 b8c6 d2d4 e5d4 f3d4", status: "resign", winner: "white" }));
  expect(ui.getByText("You won").closest(".lp-game-panel")).toBeTruthy();
  expect(ui.container.querySelector(".gr-board-stack")).toBe(board);
  expect(board.querySelector("button")).toBeNull();
  expect(ui.getByRole("button", { name: "Game Review" }).closest(".lp-game-panel")).toBeTruthy();
  expect(ui.getByRole("button", { name: "New Game" }).closest(".lp-game-panel")).toBeTruthy();
  fireEvent.click(square("d4")); // A late board click is harmless.
  expect(ui.getByText("You won")).toBeTruthy();
  await wait(() => expect(ui.getByText("Review route ?onlineGame=abcd1234")).toBeTruthy(), { timeout: 3500 });
});

test("cancel returns to settings immediately and a replacement search starts only after release", async () => {
  jest.useFakeTimers();
  try {
    sessionStorage.setItem("chessdrills.lichessPilot.session.v1", JSON.stringify(session));
    const ui = render(<MemoryRouter initialEntries={["/online-play"]}><LichessPilot /></MemoryRouter>);
    const flush = async () => { for (let i = 0; i < 15; i += 1) await Promise.resolve(); };
    await act(flush);
    const board = ui.container.querySelector(".gr-board-stack");
    fireEvent.click(ui.getByRole("button", { name: /Play Online/ }));
    fireEvent.click(ui.getByRole("button", { name: "Start Game" }));
    await act(flush);
    fireEvent.click(ui.getByRole("button", { name: "Cancel matchmaking" }));
    expect(ui.getByRole("button", { name: "Start Game" })).toBeTruthy();
    expect(ui.queryByText("Canceling matchmaking…")).toBeNull();
    fireEvent.click(ui.getByRole("button", { name: /10\+0 Rapid/ }));
    fireEvent.click(ui.getByRole("button", { name: /15\+0 Rapid/ }));
    fireEvent.click(ui.getByRole("button", { name: "Rated" }));
    fireEvent.click(ui.getByRole("button", { name: "Start Game" }));
    expect(ui.getByText("Finding opponent…")).toBeTruthy();
    expect(ui.getByText("Preparing search…")).toBeTruthy();
    await act(flush);
    expect(lichessRequest.mock.calls.filter(call => call[0] === "/api/board/seek")).toHaveLength(1);
    fireEvent.click(ui.getByRole("button", { name: "Cancel matchmaking" }));
    expect(ui.getByRole("button", { name: "Start Game" })).toBeTruthy();
    fireEvent.click(ui.getByRole("button", { name: "Start Game" }));
    await act(async () => { jest.advanceTimersByTime(9999); await flush(); });
    expect(lichessRequest.mock.calls.filter(call => call[0] === "/api/board/seek")).toHaveLength(1);
    await act(async () => { jest.advanceTimersByTime(1); await flush(); });
    const seeks = lichessRequest.mock.calls.filter(call => call[0] === "/api/board/seek");
    expect(seeks).toHaveLength(2);
    expect(seeks[1][1].body.get("time")).toBe("15");
    expect(seeks[1][1].body.get("rated")).toBe("true");
    expect(ui.queryByText("Preparing search…")).toBeNull();
    expect(ui.getByText("Finding opponent…")).toBeTruthy();
    expect(ui.container.querySelector(".gr-board-stack")).toBe(board);
    ui.unmount();
  } finally { jest.useRealTimers(); }
});

test("429 recovery remains a cancellable search and does not require reconnection", async () => {
  jest.useFakeTimers();
  let now = Date.now();
  const clock = jest.spyOn(Date, "now").mockImplementation(() => now);
  try {
    sessionStorage.setItem("chessdrills.lichessPilot.session.v1", JSON.stringify(session));
    const ui = render(<MemoryRouter initialEntries={["/online-play"]}><LichessPilot /></MemoryRouter>);
    const flush = async () => { for (let i = 0; i < 15; i += 1) await Promise.resolve(); };
    await act(flush);
    fireEvent.click(ui.getByRole("button", { name: /Play Online/ }));
    lichessRequest.mockImplementationOnce(async path => ({ path }))
      .mockImplementationOnce(async () => {
        sessionStorage.setItem("chessdrills.lichessPilot.cooldown.v1", JSON.stringify(now + 60000));
        throw Object.assign(new Error("Rate limited"), { status: 429 });
      });
    fireEvent.click(ui.getByRole("button", { name: "Start Game" }));
    await act(flush);
    expect(ui.getByText("Finding opponent…")).toBeTruthy();
    expect(ui.queryByRole("button", { name: /Reconnect/ })).toBeNull();
    now += 1000;
    await act(async () => { jest.advanceTimersByTime(1000); await flush(); });
    expect(ui.getByText("Retrying in 59s")).toBeTruthy();
    fireEvent.click(ui.getByRole("button", { name: "Cancel matchmaking" }));
    expect(ui.queryByText("Finding opponent…")).toBeNull();
    expect(ui.getByRole("button", { name: "Try again in 59s" }).disabled).toBe(true);
    now += 59000;
    await act(async () => { jest.advanceTimersByTime(59000); await flush(); });
    expect(ui.getByRole("button", { name: "Start Game" }).disabled).toBe(false);
    expect(lichessRequest.mock.calls.filter(call => call[0] === "/api/board/seek")).toHaveLength(1);
    ui.unmount();
  } finally { clock.mockRestore(); jest.useRealTimers(); }
});
