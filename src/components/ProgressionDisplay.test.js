import React from "react";
import { act, render, waitForElement } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { getDoc } from "firebase/firestore";
import { NavigationProgression, ProfileProgression, PublicProgression } from "./ProgressionDisplay";
import { publishProgressionDisplay, clearProgressionDisplay } from "../training/progressionPresentation";

jest.mock("../firebase", () => ({ db: {} }));
jest.mock("firebase/firestore", () => ({ doc: (_, ...parts) => parts.join("/"), getDoc: jest.fn() }));
const sample = { enabled: true, level: 8, xp: 1215, levelXp: 165, levelTargetXp: 250 };

test("disabled users see no experience controls, server data updates both displays", () => {
  const view = render(<MemoryRouter><NavigationProgression uid="display" /><ProfileProgression uid="display" /></MemoryRouter>);
  expect(view.queryByRole("progressbar")).toBeNull();
  act(() => publishProgressionDisplay("display", sample));
  expect(view.getByRole("link", { name: /Level 8/ }).getAttribute("href")).toBe("/profile");
  expect(view.getByRole("progressbar").getAttribute("aria-valuenow")).toBe("165");
  expect(view.getByText("85 to Level 9")).toBeTruthy();
  act(() => clearProgressionDisplay("display"));
  expect(view.queryByRole("progressbar")).toBeNull();
});

test("public summary uses only the server-owned progression document and hides when absent", async () => {
  getDoc.mockResolvedValue({ exists: () => true, data: () => ({ schemaVersion: 1, level: 8, xp: 1215 }) });
  const view = render(<PublicProgression uid="public-user" publicEnabled />);
  expect(await waitForElement(() => view.getByText("Level 8 · Silver"))).toBeTruthy();
  expect(getDoc).toHaveBeenCalledWith("publicProgression/public-user");
  getDoc.mockResolvedValue({ exists: () => false });
  view.rerender(<PublicProgression uid="no-summary" publicEnabled />);
  expect(view.queryByText("Level 8 · Silver")).toBeNull();
});


test("public profile has no extra database reads before release", () => {
  getDoc.mockClear();
  const view = render(<PublicProgression uid="not-launched" />);
  expect(getDoc).not.toHaveBeenCalled();
  expect(view.container.textContent).toBe("");
});


test("ordinary earned XP accumulates briefly in the navigation without shifting the level", () => {
  const uid = "bank";
  const view = render(<MemoryRouter><NavigationProgression uid={uid} /><ProfileProgression uid={uid} /></MemoryRouter>);
  act(() => publishProgressionDisplay(uid, sample));
  act(() => publishProgressionDisplay(uid, { ...sample, xp: 1220, levelXp: 170, awarded: true, awardedXp: 5 }, true));
  act(() => publishProgressionDisplay(uid, { ...sample, xp: 1225, levelXp: 175, awarded: true, awardedXp: 5 }, true));
  expect(view.getByText("+10 XP")).toBeTruthy();
  expect(view.queryByText(/Local preview/)).toBeNull();
  act(() => clearProgressionDisplay(uid));
});


test("returning account displays cached XP immediately and disabled response removes it", () => {
  const uid = "cached-display";
  localStorage.setItem("chessdrills.progressionDisplay.v1", JSON.stringify({ uid, savedAt: Date.now(), view: sample }));
  const view = render(<MemoryRouter><NavigationProgression uid={uid} /><ProfileProgression uid={uid} /></MemoryRouter>);
  expect(view.getByRole("link", { name: /Level 8/ })).toBeTruthy();
  expect(view.getByRole("progressbar")).toBeTruthy();
  act(() => publishProgressionDisplay(uid, { enabled: false }));
  expect(view.queryByRole("link", { name: /Level 8/ })).toBeNull();
  expect(view.queryByRole("progressbar")).toBeNull();
});
