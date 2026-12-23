import React from "react";
import { fireEvent, render, wait } from "@testing-library/react";
import { doc, setDoc } from "firebase/firestore";
import TrainingAccountsSettings from "./TrainingAccountsSettings";

jest.mock("../firebase", () => ({ db: {}, serverTimestamp: () => "timestamp" }));
jest.mock("firebase/firestore", () => ({ doc: jest.fn(), setDoc: jest.fn() }));

beforeEach(() => {
  jest.clearAllMocks();
  setDoc.mockResolvedValue();
  doc.mockReturnValue("private-account");
});

test("suggestions do not automatically claim any scanned accounts", () => {
  const view = render(<TrainingAccountsSettings uid="member" accounts={{}} suggestions={[{ key: "1", source: "chesscom", username: "Other" }]} openRequested />);
  expect(view.getByLabelText("My Chess.com username").value).toBe("");
  expect(view.container.querySelector("#training-chesscom-names option").value).toBe("Other");
  expect(view.getByText("Save").disabled).toBe(true);
  expect(setDoc).not.toHaveBeenCalled();
});

test("saving and clearing a designation updates only the private user's document", async () => {
  const view = render(<TrainingAccountsSettings uid="member" accounts={{ chesscom: "Wrong", lichess: "Own" }} openRequested />);
  fireEvent.click(view.getByLabelText("Remove Chess.com account"));
  fireEvent.click(view.getByText("Save"));
  await wait(() => expect(setDoc).toHaveBeenCalledWith("private-account", {
    trainingAccounts: { chesscom: "", lichess: "Own" }, updatedAt: "timestamp"
  }, { merge: true }));
  expect(doc).toHaveBeenCalledWith({}, "users", "member");
});

test("failed saves remain editable and show an error", async () => {
  setDoc.mockRejectedValue(new Error("offline"));
  const view = render(<TrainingAccountsSettings uid="member" accounts={{}} openRequested />);
  fireEvent.change(view.getByLabelText("My Lichess username"), { target: { value: "Own" } });
  fireEvent.click(view.getByText("Save"));
  await view.findByRole("alert");
  expect(view.getByLabelText("My Lichess username").value).toBe("Own");
  expect(view.getByText("Save").disabled).toBe(false);
});
