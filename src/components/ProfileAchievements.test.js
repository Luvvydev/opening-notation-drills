import React from "react";
import { fireEvent, render } from "@testing-library/react";
import ProfileAchievements from "./ProfileAchievements";

test("private profile opens a bounded collection and explains locked milestones", () => {
  const view = render(<ProfileAchievements metrics={{ streakBest: 7, linesLearned: 4 }} />);
  const trigger = view.getByRole("button", { name: /Achievements/ });
  expect(view.queryByRole("dialog")).toBeNull();
  expect(view.getByText("1/4")).toBeTruthy();
  fireEvent.click(trigger);
  expect(view.getByRole("dialog")).toBeTruthy();
  expect(view.getByText("Complete 10 different opening lines in practice.")).toBeTruthy();
  expect(view.getByRole("progressbar", { name: "Repertoire progress" }).getAttribute("aria-valuenow")).toBe("4");
  fireEvent.click(view.getByRole("button", { name: "Locked" }));
  expect(view.queryByText("Consistency")).toBeNull();
  fireEvent.click(view.getByRole("button", { name: "Earned" }));
  expect(view.getByText("Consistency")).toBeTruthy();
  expect(view.queryByText("Repertoire")).toBeNull();
  fireEvent.keyDown(view.getByRole("dialog"), { key: "Escape" });
  expect(view.queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(trigger);
});

test("public profile displays earned awards only and hides the empty summary", () => {
  const view = render(<ProfileAchievements publicView metrics={{ linesLearned: 10 }} />);
  fireEvent.click(view.getByRole("button", { name: /Achievements/ }));
  expect(view.getByText("Repertoire")).toBeTruthy();
  expect(view.queryByText("Precision")).toBeNull();
  expect(view.queryByRole("button", { name: "Locked" })).toBeNull();
  fireEvent.click(view.getByRole("button", { name: "Close achievements" }));
  view.rerender(<ProfileAchievements publicView metrics={{}} />);
  expect(view.queryByRole("button", { name: /Achievements/ })).toBeNull();
});
