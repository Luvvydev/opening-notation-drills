import React from "react";
import { act, fireEvent, render, waitForElement } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { getDoc } from "firebase/firestore";
import { NavigationProgression, ProfileProgression, PublicProgression, ProgressionAvatarFrame, TRAINING_RANKS } from "./ProgressionDisplay";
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
  expect(view.getByText("Silver")).toBeTruthy();
  expect(view.queryByText(/Training rank/)).toBeNull();
  expect(view.queryByRole("tooltip")).toBeNull();
  const details = view.getByRole("button", { name: "Experience details" });
  fireEvent.focus(details);
  expect(view.getByRole("tooltip").textContent).toContain("85 XP to Level 9");
  expect(view.getByRole("tooltip").textContent).toContain("Gold unlocks at Level 10");
  fireEvent.keyDown(document, { key: "Escape" });
  expect(view.queryByRole("tooltip")).toBeNull();
  fireEvent.click(details);
  expect(view.getByRole("tooltip")).toBeTruthy();
  fireEvent.click(details);
  expect(view.queryByRole("tooltip")).toBeNull();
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

test("all eight avatar frames use the earned rank without changing the portrait or preview behavior", () => {
  const view = render(<ProgressionAvatarFrame progress={null}><img src="portrait.png" alt="Player portrait" /></ProgressionAvatarFrame>);
  const portrait = view.getByAltText("Player portrait");
  expect(portrait.parentElement.className).toBe("progression-avatar-frame");
  TRAINING_RANKS.forEach(([level, , rank]) => {
    view.rerender(<ProgressionAvatarFrame progress={{ level }}><img src="portrait.png" alt="Player portrait" /></ProgressionAvatarFrame>);
    expect(portrait.parentElement.classList.contains("progression-rank-" + rank)).toBe(true);
    expect(view.getByAltText("Player portrait")).toBe(portrait);
  });
  view.rerender(<ProgressionAvatarFrame progress={{ level: 100, preview: true }}><img src="portrait.png" alt="Player portrait" /></ProgressionAvatarFrame>);
  expect(portrait.parentElement.className).toBe("progression-avatar-frame");
});

test("highest rank retains the current experience and does not promise another rank", () => {
  const uid = "highest-rank";
  const view = render(<ProfileProgression uid={uid} />);
  act(() => publishProgressionDisplay(uid, { ...sample, level: 100 }));
  expect(view.getByText("Challenger")).toBeTruthy();
  fireEvent.click(view.getByRole("button", { name: "Experience details" }));
  expect(view.getByRole("tooltip").textContent).toContain("85 XP to Level 101");
  expect(view.getByRole("tooltip").textContent).toContain("Highest rank unlocked");
  expect(view.queryByText(/Training rank/)).toBeNull();
  act(() => clearProgressionDisplay(uid));
});

test("navigation, private profile and public summary stay on the same rank across all eight tiers", () => {
  const uid = "rank-surfaces";
  act(() => publishProgressionDisplay(uid, { ...sample, level: 1, xp: 1000 }));
  const view = render(<MemoryRouter>
    <NavigationProgression uid={uid} />
    <ProfileProgression uid={uid} />
    <PublicProgression uid={uid} viewerUid={uid} publicEnabled />
  </MemoryRouter>);
  try {
    const nav = view.container.querySelector(".progression-nav");
    const profile = view.container.querySelector(".progression-profile");
    const publicSummary = view.container.querySelector(".progression-public");
    const navFill = nav.querySelector(".progression-nav-track i");
    const profileFill = profile.querySelector(".progression-track i");
    for (const [level, name, rank] of TRAINING_RANKS) {
      act(() => publishProgressionDisplay(uid, { ...sample, level, xp: level * 1000 }));
      for (const element of [nav, profile, publicSummary]) {
        expect(element.classList.contains("progression-rank-" + rank)).toBe(true);
        expect(element.className.match(/progression-rank-/g)).toHaveLength(1);
      }
      expect(publicSummary.textContent).toContain("Level " + level + " · " + name);
      expect(navFill.style.width).toBe("66%");
      expect(profileFill.style.width).toBe("66%");
    }
  } finally {
    act(() => clearProgressionDisplay(uid));
  }
});
