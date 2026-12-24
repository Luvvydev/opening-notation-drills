import { auth } from "../firebase";
import { httpsCallable } from "firebase/functions";
import { submitVisionProgression, submitPracticeProgression } from "./progressionClient";

jest.mock("../firebase", () => ({ auth: { currentUser: { uid: "player" } }, functions: {} }));
jest.mock("firebase/functions", () => ({ httpsCallable: jest.fn() }));
test("disabled or signed-out users never send position claims, enabled users send only solutions", async () => {
  const status = jest.fn().mockResolvedValue({ data: { enabled: false } });
  const claim = jest.fn().mockResolvedValue({ data: {} });
  httpsCallable.mockImplementation((_, name) => name === "progressionStatus" ? status : claim);
  await submitVisionProgression(undefined, "a", "hanging", ["a1"]);
  expect(httpsCallable).not.toHaveBeenCalled();
  await submitVisionProgression("player", "a", "hanging", ["a1"]);
  await submitVisionProgression("player", "b", "hanging", ["a2"]);
  expect(status).toHaveBeenCalledTimes(1);
  expect(claim).not.toHaveBeenCalled();
  auth.currentUser = { uid: "other" };
  status.mockResolvedValue({ data: { enabled: true } });
  await submitVisionProgression("other", "a", "hanging", ["a1"]);
  expect(claim).toHaveBeenCalledWith({ id: "a", mode: "hanging", squares: ["a1"] });
});

test("enabled practice sends the actual transcript, never a locally calculated reward", async () => {
  auth.currentUser = { uid: "third" };
  const status = jest.fn().mockResolvedValue({ data: { enabled: true } });
  const claim = jest.fn().mockResolvedValue({ data: {} });
  httpsCallable.mockImplementation((_, name) => name === "progressionStatus" ? status : claim);
  const data = { category: "opening", opening: "london", id: "line", moves: ["d2d4", "d7d5"] };
  await submitPracticeProgression("third", data);
  expect(httpsCallable).toHaveBeenCalledWith({}, "progressionPractice");
  expect(claim).toHaveBeenCalledWith(data);
  await submitPracticeProgression("other", data);
  expect(claim).toHaveBeenCalledTimes(1);
});
