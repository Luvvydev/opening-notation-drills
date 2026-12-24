import { playProgressionSound, readRewardSoundEnabled, setRewardSoundEnabled } from "./progressionSound";

test("separate reward sound preference persists and respects global mute and cooldown", () => {
  const play = jest.fn().mockResolvedValue(undefined);
  const pause = jest.fn();
  const originalAudio = window.Audio;
  window.Audio = jest.fn(() => ({ paused: true, play, pause }));
  const clock = jest.spyOn(Date, "now").mockReturnValue(10000);
  const hidden = jest.spyOn(document, "hidden", "get").mockReturnValue(false);
  try {
    setRewardSoundEnabled(false);
    expect(readRewardSoundEnabled()).toBe(false);
    playProgressionSound({ playSounds: true }, "daily");
    expect(play).not.toHaveBeenCalled();
    setRewardSoundEnabled(true);
    playProgressionSound({ playSounds: false }, "daily");
    expect(play).not.toHaveBeenCalled();
    playProgressionSound({ playSounds: true }, "daily");
    playProgressionSound({ playSounds: true }, "level");
    expect(play).toHaveBeenCalledTimes(1);
    clock.mockReturnValue(12000);
    playProgressionSound({ playSounds: true }, "level");
    expect(play).toHaveBeenCalledTimes(2);
    setRewardSoundEnabled(false);
    expect(pause).toHaveBeenCalledTimes(1);
  } finally {
    setRewardSoundEnabled(true);
    clock.mockRestore();
    hidden.mockRestore();
    window.Audio = originalAudio;
  }
});
