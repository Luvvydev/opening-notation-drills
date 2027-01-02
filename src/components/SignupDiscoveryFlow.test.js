import React from "react";
import { MemoryRouter, Route } from "react-router-dom";
import { cleanup, fireEvent, render, wait } from "@testing-library/react";
import Signup from "./Signup";
import SignupDiscoveryProvider from "./SignupDiscoveryProvider";
import { useAuth } from "../auth/AuthProvider";
import { saveSignupDiscovery, trackSignupDiscoverySkip } from "../utils/signupDiscovery";
import { trackEvent } from "../utils/trackEvent";

jest.mock("./TopNav", () => () => null);
jest.mock("../auth/AuthProvider", () => ({ useAuth: jest.fn() }));
jest.mock("../utils/signupDiscovery", () => ({
  saveSignupDiscovery: jest.fn(),
  trackSignupDiscoverySkip: jest.fn()
}));
jest.mock("../utils/trackEvent", () => ({
  getSignupSourceFromReason: jest.fn(() => "direct"),
  trackEvent: jest.fn()
}));

const user = { uid: "new-account" };

beforeEach(() => {
  jest.clearAllMocks();
  useAuth.mockReturnValue({ user, signUp: jest.fn().mockResolvedValue({ user }) });
  saveSignupDiscovery.mockResolvedValue(undefined);
});
afterEach(() => { cleanup(); sessionStorage.clear(); });

function signup() {
  const screen = render(<MemoryRouter initialEntries={["/signup?source=my_games&reason=my_games_requires_account&from=%2Fmy-games%3Fmode%3Dreview"]}>
    <SignupDiscoveryProvider>
      <Route path="/signup" component={Signup} />
      <Route path="/my-games" render={({ location }) => <h1>Game Review {location.search}</h1>} />
    </SignupDiscoveryProvider>
  </MemoryRouter>);
  fireEvent.change(screen.getByLabelText("Email"), { target: { value: "new@example.test" } });
  fireEvent.change(screen.getByLabelText("Password"), { target: { value: "some-password" } });
  fireEvent.click(screen.getByRole("button", { name: "Create free account" }));
  return screen;
}

test("successful signup opens the destination before the survey is answered", async () => {
  sessionStorage.setItem("chessdrills.guest_review", JSON.stringify({ game: "example" }));
  const screen = signup();
  await screen.findByRole("dialog");
  expect(trackEvent).toHaveBeenCalledWith("signup_complete", {
    source: "my_games", reason: "my_games_requires_account", from: "/my-games?mode=review", had_onboarding: false
  }, user);
  expect(JSON.parse(sessionStorage.getItem("chessdrills.guest_review")).uid).toBe(user.uid);
  expect(screen.getByText("Game Review ?mode=review")).toBeTruthy();
  expect(screen.queryByLabelText("Password")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "YouTube" }));
  await wait(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(screen.getByText("Game Review ?mode=review")).toBeTruthy();
  expect(saveSignupDiscovery).toHaveBeenCalledWith(user, { source: "youtube", other: "" });
  expect(trackSignupDiscoverySkip).not.toHaveBeenCalled();
});

test("skip does not save an answer and preserves the signup destination", async () => {
  const screen = signup();
  await screen.findByRole("dialog");
  fireEvent.click(screen.getByRole("button", { name: "Skip" }));
  expect(screen.getByText("Game Review ?mode=review")).toBeTruthy();
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(saveSignupDiscovery).not.toHaveBeenCalled();
  expect(trackSignupDiscoverySkip).toHaveBeenCalledWith(user);
});

test("failed registration does not display the survey", async () => {
  useAuth.mockReturnValue({ signUp: jest.fn().mockRejectedValue(new Error("Account already exists")) });
  const screen = signup();
  expect(await screen.findByRole("alert")).toHaveTextContent("Account already exists");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.queryByText("Game Review ?mode=review")).toBeNull();
});

test("the popup stays hidden until the newly registered account is active", async () => {
  const signUp = jest.fn().mockResolvedValue({ user });
  useAuth.mockReturnValue({ user: null, signUp });
  const screen = signup();
  await screen.findByText("Game Review ?mode=review");
  expect(screen.queryByRole("dialog")).toBeNull();
  const destination = () => <MemoryRouter initialEntries={["/my-games?mode=review"]}>
    <SignupDiscoveryProvider><Route path="/my-games" render={() => <h1>Game Review</h1>} /></SignupDiscoveryProvider>
  </MemoryRouter>;
  useAuth.mockReturnValue({ user, signUp });
  screen.rerender(destination());
  await screen.findByRole("dialog");
  useAuth.mockReturnValue({ user: { uid: "different-account" }, signUp });
  screen.rerender(destination());
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(saveSignupDiscovery).not.toHaveBeenCalled();
});
