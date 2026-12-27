import React from "react";
import { act, render } from "@testing-library/react";
import { submitMultiplayerProgression } from "../training/progressionClient";
import { enqueueMultiplayerGame, useMultiplayerProgression } from "./multiplayerProgression";

jest.mock("../firebase", () => ({ auth: { currentUser: { uid: "member" } } }));
jest.mock("../training/progressionClient", () => ({ submitMultiplayerProgression: jest.fn() }));
const session = { uid: "member", account: { id: "player" } };
const key = "chessdrills.onlineProgression.pending.v1.member.player";
const finished = { phase: "finished", gameId: "abcd1234", position: { ply: 10 }, game: { state: { status: "resign" } } };
const Harness = ({ view }) => { useMultiplayerProgression(session, view); return null; };

beforeEach(() => { localStorage.clear(); jest.clearAllMocks(); });

test("completed claims retry after a reload and never send during a live game", async () => {
  submitMultiplayerProgression.mockResolvedValueOnce(undefined).mockResolvedValueOnce({ counted: true });
  const ui = render(<Harness view={finished} />);
  await act(async () => {});
  expect(submitMultiplayerProgression).toHaveBeenCalledTimes(1);
  expect(JSON.parse(localStorage.getItem(key))[0].id).toBe(finished.gameId);
  ui.unmount();
  const next = render(<Harness view={{ phase: "playing" }} />);
  await act(async () => {});
  expect(submitMultiplayerProgression).toHaveBeenCalledTimes(1);
  next.rerender(<Harness view={{ phase: "idle" }} />);
  await act(async () => {});
  expect(submitMultiplayerProgression).toHaveBeenCalledTimes(2);
  expect(JSON.parse(localStorage.getItem(key))).toEqual([]);
});

test("aborted games are not queued and repeated game IDs are deduplicated locally", async () => {
  const ui = render(<Harness view={{ ...finished, game: { state: { status: "aborted" } } }} />);
  await act(async () => {});
  expect(submitMultiplayerProgression).not.toHaveBeenCalled();
  ui.unmount();
  enqueueMultiplayerGame(session, finished.gameId);
  enqueueMultiplayerGame(session, finished.gameId);
  expect(JSON.parse(localStorage.getItem(key))).toHaveLength(1);
});
