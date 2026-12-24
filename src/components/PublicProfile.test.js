import React from "react";
import { fireEvent, render, waitForElement } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { getDoc, getDocs } from "firebase/firestore";
import { useAuth } from "../auth/AuthProvider";
import PublicProfile from "./PublicProfile";

jest.mock("../auth/AuthProvider", () => ({ useAuth: jest.fn() }));
jest.mock("../firebase", () => ({ db: {} }));
jest.mock("./TopNav", () => () => null);
jest.mock("chessboardjsx", () => () => <div>Board preview</div>);
jest.mock("firebase/firestore", () => ({
  collection: jest.fn((db, name) => name),
  doc: jest.fn((db, ...path) => path.join("/")),
  getDoc: jest.fn(),
  getDocs: jest.fn(),
  limit: jest.fn(),
  orderBy: jest.fn(),
  query: jest.fn(name => name)
}));

const publicData = {
  uid: "player-uid",
  username: "chessplayer",
  displayName: "Chess Player",
  activityDays: { "2026-12-06": 3 }
};
const snapshot = data => ({ exists: () => Boolean(data), data: () => data });

beforeEach(() => {
  jest.clearAllMocks();
  useAuth.mockReturnValue({ user: null, isMember: false });
  getDoc.mockImplementation(async path => snapshot(path === "publicProfiles/chessplayer" ? publicData : null));
  getDocs.mockResolvedValue({ forEach: () => {} });
});

function showProfile(path = "/u/?username=chessplayer") {
  return render(<MemoryRouter initialEntries={[path]}><PublicProfile /></MemoryRouter>);
}

test.each([null, { uid: "free-viewer" }])("shows public activity without inventing member stats for viewer %p", async user => {
  useAuth.mockReturnValue({ user, isMember: false });
  const view = showProfile();

  await waitForElement(() => view.getByText("Chess Player"));
  expect(view.getByText("Activity")).toBeTruthy();
  expect(view.getByText("Board preview")).toBeTruthy();
  expect(view.getByText("Detailed training stats are visible to members.")).toBeTruthy();
  expect(view.queryByText("Unranked")).toBeNull();
  expect(view.queryByText("Lines completed in practice")).toBeNull();
  expect(getDoc).toHaveBeenCalledTimes(2);
  expect(getDocs).not.toHaveBeenCalled();
});

test("shows saved stats, including a real zero, to members", async () => {
  useAuth.mockReturnValue({ user: { uid: "member-viewer" }, isMember: true });
  getDoc.mockImplementation(async path => snapshot(
    path === "publicProfiles/chessplayer" ? publicData : { linesLearned: 53, streakCurrent: 0 }
  ));
  const view = showProfile();

  await waitForElement(() => view.getByText("53"));
  expect(view.getByText("Current streak").querySelector("strong").textContent).toBe("0");
  expect(view.queryByText("Best streak")).toBeNull();
});

test("keeps the public profile visible when member reads fail", async () => {
  useAuth.mockReturnValue({ user: { uid: "member-viewer" }, isMember: true });
  getDoc.mockImplementation(async path => {
    if (path === "publicProfiles/chessplayer") return snapshot(publicData);
    throw new Error("Offline");
  });
  getDocs.mockRejectedValue(new Error("Offline"));
  const view = showProfile();

  await waitForElement(() => view.getByText("Training stats unavailable."));
  expect(view.getByText("Activity")).toBeTruthy();
  expect(view.queryByText("Unranked")).toBeNull();
  expect(view.queryByText("Lines completed in practice")).toBeNull();
});

test("a bare profile route has a missing profile message and makes no database request", () => {
  const view = showProfile("/u/");
  expect(view.getByText("Profile not found")).toBeTruthy();
  expect(getDoc).not.toHaveBeenCalled();
});

test("public achievements preserve the existing member-only stats boundary", async () => {
  useAuth.mockReturnValue({ user: { uid: "member-viewer" }, isMember: true });
  getDoc.mockImplementation(async path => snapshot(path === "publicProfiles/chessplayer" ? publicData : { linesLearned: 10, streakBest: 7 }));
  const view = showProfile();
  const button = await waitForElement(() => view.getByRole("button", { name: /Achievements/ }));
  fireEvent.click(button);
  expect(view.getByText("Consistency")).toBeTruthy();
  expect(view.getByText("Repertoire")).toBeTruthy();
  expect(view.queryByText("Precision")).toBeNull();
});

test("visitors can see earned activity awards without member stats reads", async () => {
  const activityDays = Object.fromEntries(Array.from({ length: 30 }, (_, i) => ["2026-11-" + String(i + 1).padStart(2, "0"), 1]));
  getDoc.mockImplementation(async path => snapshot(path === "publicProfiles/chessplayer" ? { ...publicData, activityDays } : null));
  const view = showProfile();
  const button = await waitForElement(() => view.getByRole("button", { name: /Achievements/ }));
  fireEvent.click(button);
  expect(view.getByText("Regular")).toBeTruthy();
  expect(view.queryByText("Repertoire")).toBeNull();
  expect(getDoc).toHaveBeenCalledTimes(2);
});
