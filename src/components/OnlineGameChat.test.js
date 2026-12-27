import React from "react";
import { fireEvent, render, wait } from "@testing-library/react";
import OnlineGameChat from "./OnlineGameChat";

test("chat stays collapsed, reveals incoming text, and allows sending only while connected", async () => {
  const controller = { sendChat: jest.fn(async () => true) };
  const view = { phase: "playing", connected: true, chat: [{ id: 1, username: "Other", text: "<script>hello</script>" }] };
  const ui = render(<OnlineGameChat view={view} controller={controller} ownName="Own" />);
  expect(ui.queryByRole("log")).toBeNull();
  fireEvent.click(ui.getByRole("button", { name: /Game chat/ }));
  expect(ui.getByRole("log").textContent).toContain("<script>hello</script>");
  fireEvent.change(ui.getByLabelText("Chat message"), { target: { value: "Good luck" } });
  fireEvent.click(ui.getByRole("button", { name: "Send message" }));
  await wait(() => expect(controller.sendChat).toHaveBeenCalledWith("Good luck"));
  fireEvent.click(ui.getByLabelText("Mute chat locally"));
  expect(ui.queryByRole("log")).toBeNull();
});

test("chat audio is opt-in, only new opponent messages trigger it", () => {
  const controller = { sendChat: jest.fn() };
  const playAudio = jest.fn();
  const initial = { phase: "playing", connected: true, chat: [{ id: 1, username: "Other", text: "Old" }] };
  const ui = render(<OnlineGameChat view={initial} controller={controller} ownName="Own" playAudio={playAudio} />);
  fireEvent.click(ui.getByRole("button", { name: /Game chat/ }));
  fireEvent.click(ui.getByLabelText("Chat notification sound"));
  expect(playAudio).not.toHaveBeenCalled();
  ui.rerender(<OnlineGameChat view={{ ...initial, chat: [...initial.chat, { id: 2, username: "Other", text: "New" }] }} controller={controller} ownName="Own" playAudio={playAudio} />);
  expect(playAudio).toHaveBeenCalledWith("notification");
  ui.rerender(<OnlineGameChat view={{ ...initial, chat: [...initial.chat, { id: 3, username: "Own", text: "Reply" }] }} controller={controller} ownName="Own" playAudio={playAudio} />);
  expect(playAudio).toHaveBeenCalledTimes(1);
});
