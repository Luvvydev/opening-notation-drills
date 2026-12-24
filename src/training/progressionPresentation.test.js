import { clearProgressionDisplay, previewProgression, publishProgressionDisplay, readProgressionDisplay, PROGRESSION_DISPLAY_UPDATED } from "./progressionPresentation";

const initial = { enabled: true, level: 1, xp: 70, levelXp: 70, levelTargetXp: 75 };
const earned = { enabled: true, level: 2, xp: 75, levelXp: 0, levelTargetXp: 100, awarded: true, awardedXp: 5 };

test("only validated enabled server results populate progression, never a disabled response", () => {
  publishProgressionDisplay("a", { ...initial, enabled: false });
  expect(readProgressionDisplay("a")).toBeNull();
  publishProgressionDisplay("a", { ...initial, levelXp: 80 });
  expect(readProgressionDisplay("a")).toBeNull();
  publishProgressionDisplay("a", initial);
  expect(readProgressionDisplay("a")).toEqual({ level: 1, xp: 70, levelXp: 70, levelTargetXp: 75 });
  expect(readProgressionDisplay("b")).toBeNull();
  clearProgressionDisplay("a");
  expect(readProgressionDisplay("a")).toBeNull();
});

test("server award increments once and delayed refresh cannot roll back XP", () => {
  const listener = jest.fn();
  window.addEventListener(PROGRESSION_DISPLAY_UPDATED, listener);
  try {
    publishProgressionDisplay("award", initial);
    expect(listener.mock.calls[0][0].detail.levelUp).toBe(false);
    publishProgressionDisplay("award", earned, true);
    expect(listener.mock.calls[1][0].detail).toMatchObject({ awardedXp: 5, levelUp: true });
    publishProgressionDisplay("award", earned, true);
    expect(listener.mock.calls[2][0].detail).toMatchObject({ awardedXp: 0, levelUp: false });
    publishProgressionDisplay("award", initial);
    expect(readProgressionDisplay("award").xp).toBe(75);
    expect(listener).toHaveBeenCalledTimes(3);
  } finally { window.removeEventListener(PROGRESSION_DISPLAY_UPDATED, listener); }
});

test("visual preview cannot activate in a nondevelopment build", () => {
  sessionStorage.setItem("chessdrills.progressionPreview", "a");
  expect(previewProgression("a")).toBeNull();
});
