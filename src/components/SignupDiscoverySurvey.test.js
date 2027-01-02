import React from "react";
import { act, cleanup, fireEvent, render, wait } from "@testing-library/react";
import SignupDiscoverySurvey from "./SignupDiscoverySurvey";
import SignupDiscoveryPreview from "./SignupDiscoveryPreview";

afterEach(cleanup);

function survey(onAnswer = jest.fn().mockResolvedValue(undefined)) {
  const onComplete = jest.fn();
  const onSkip = jest.fn();
  const screen = render(<SignupDiscoverySurvey onAnswer={onAnswer} onComplete={onComplete} onSkip={onSkip} />);
  return { ...screen, onAnswer, onComplete, onSkip };
}

test("one click saves a standard source, without a Continue step", async () => {
  const screen = survey();
  expect(screen.queryByRole("button", { name: "Continue" })).toBeNull();
  expect(screen.getByRole("dialog")).toHaveAttribute("aria-modal", "true");
  expect(screen.getByRole("heading")).toHaveFocus();
  fireEvent.click(screen.getByRole("button", { name: "Other" }));
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "A newsletter" } });
  fireEvent.click(screen.getByRole("button", { name: "YouTube" }));
  expect(screen.queryByRole("textbox")).toBeNull();
  await wait(() => expect(screen.onComplete).toHaveBeenCalledTimes(1));
  expect(screen.onAnswer).toHaveBeenCalledWith({ source: "youtube", other: "" });
});

test("other text is optional and bounded", async () => {
  const screen = survey();
  fireEvent.click(screen.getByRole("button", { name: "Other" }));
  expect(screen.getByRole("textbox")).toHaveAttribute("maxlength", "120");
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "  A newsletter  " } });
  fireEvent.click(screen.getByRole("button", { name: "Continue" }));
  await wait(() => expect(screen.onAnswer).toHaveBeenCalledWith({ source: "other", other: "A newsletter" }));
});

test("skipping or pressing Escape never saves a response", () => {
  const screen = survey();
  fireEvent.keyDown(document, { key: "Escape" });
  fireEvent.click(screen.getByRole("button", { name: "Skip" }));
  expect(screen.onSkip).toHaveBeenCalledTimes(1);
  expect(screen.onSkip).toHaveBeenCalledWith(false);
  expect(screen.onAnswer).not.toHaveBeenCalled();
});

test("saving failure allows retry and skip", async () => {
  const save = jest.fn().mockRejectedValueOnce(new Error("denied")).mockResolvedValueOnce(undefined);
  const screen = survey(save);
  fireEvent.click(screen.getByRole("button", { name: "Reddit" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Try again or skip");
  expect(screen.getByRole("button", { name: "Skip" })).toBeEnabled();
  fireEvent.click(screen.getByRole("button", { name: "Reddit" }));
  await wait(() => expect(screen.onComplete).toHaveBeenCalledTimes(1));
  expect(save).toHaveBeenCalledTimes(2);
});

test("slow save cannot block or navigate twice", async () => {
  let resolve;
  const screen = survey(jest.fn(() => new Promise(done => { resolve = done; })));
  fireEvent.click(screen.getByRole("button", { name: "TikTok" }));
  expect(screen.getByRole("button", { name: "TikTok" })).toBeDisabled();
  expect(screen.getByRole("status")).toHaveTextContent("Saving...");
  fireEvent.click(screen.getByRole("button", { name: "Continue without waiting" }));
  await act(async () => resolve());
  expect(screen.onSkip).toHaveBeenCalledWith(true);
  expect(screen.onComplete).not.toHaveBeenCalled();
});

test("preview can submit, reset and skip without an account", async () => {
  const screen = render(<SignupDiscoveryPreview />);
  fireEvent.click(screen.getByRole("button", { name: "Discord" }));
  expect(await screen.findByText("Survey completed: Discord")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Reset preview" }));
  expect(screen.queryByRole("button", { name: "Continue" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Skip" }));
  expect(screen.getByRole("status")).toHaveTextContent("Survey skipped.");
});

test("clicking the backdrop dismisses the optional survey without saving", () => {
  const screen = survey();
  fireEvent.click(screen.getByRole("dialog").parentElement);
  expect(screen.onSkip).toHaveBeenCalledWith(false);
  expect(screen.onAnswer).not.toHaveBeenCalled();
});
