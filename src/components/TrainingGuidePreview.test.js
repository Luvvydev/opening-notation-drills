import React from "react";
import { fireEvent, render } from "@testing-library/react";
import TrainingGuidePreview from "./TrainingGuidePreview";

beforeEach(() => {
  jest.spyOn(HTMLMediaElement.prototype, "play").mockClear().mockResolvedValue();
  jest.spyOn(HTMLMediaElement.prototype, "pause").mockClear().mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

test("hovering leaves the original board static with no inline video or audio", () => {
  const view = render(<TrainingGuidePreview><div>Board preview</div></TrainingGuidePreview>);
  const preview = view.container.querySelector(".training-guide-preview");
  fireEvent.mouseEnter(preview);
  expect(view.getByText("Board preview")).toBeTruthy();
  expect(preview.querySelector("video")).toBeNull();
  expect(view.queryByRole("dialog")).toBeNull();
  expect(HTMLMediaElement.prototype.play).not.toHaveBeenCalled();
  fireEvent.mouseLeave(preview);
  expect(preview.querySelector("video")).toBeNull();
});

test("clicking the preview opens the full player, escape closes it and leaving stops playback", () => {
  const view = render(<TrainingGuidePreview><div>Board preview</div></TrainingGuidePreview>);
  const trigger = view.getByRole("button", { name: "Watch guide: Pattern Recognition (2 minutes 7 seconds)" });
  const label = view.getByText("Watch guide · 2:07");
  expect(trigger.contains(label)).toBe(true);
  fireEvent.click(label);
  expect(view.getByRole("dialog", { name: "Pattern Recognition guide" })).toBeTruthy();
  const player = view.getByLabelText("Pattern Recognition guide video");
  expect(player.controls).toBe(true);
  expect(player.autoplay).toBe(true);
  expect(HTMLMediaElement.prototype.play).toHaveBeenCalled();
  fireEvent.keyDown(view.getByRole("button", { name: "Close" }), { key: "Escape" });
  expect(view.queryByRole("dialog")).toBeNull();
  expect(HTMLMediaElement.prototype.pause).toHaveBeenCalled();
  fireEvent.click(view.getByRole("button", { name: "Watch guide: Pattern Recognition (2 minutes 7 seconds)" }));
  HTMLMediaElement.prototype.pause.mockClear();
  view.unmount();
  expect(HTMLMediaElement.prototype.pause).toHaveBeenCalled();
});
