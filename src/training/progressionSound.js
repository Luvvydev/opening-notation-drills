import rewardSound from "../assets/sounds/progression-reward.mp3";

const SOUND_KEY = "chessdrills.rewardSounds.v1";
let rewardSounds = true;
export function readRewardSoundEnabled() {
  try {
    const saved = window.localStorage.getItem(SOUND_KEY);
    if (saved !== null) rewardSounds = saved !== "0";
  } catch (_) {}
  return rewardSounds;
}

export function setRewardSoundEnabled(enabled) {
  rewardSounds = Boolean(enabled);
  try { window.localStorage.setItem(SOUND_KEY, rewardSounds ? "1" : "0"); } catch (_) {}
  if (!rewardSounds && player) { try { player.pause(); } catch (_) {} }
}

let player;
let lastPlayed = -Infinity;

// Completion feedback shares the existing chess sound preference. No replay,
// overlapping coin sounds or retry loop if the browser blocks playback.
export function playProgressionSound(settings, kind) {
  if (!settings?.playSounds || !readRewardSoundEnabled() || typeof Audio !== "function" || document.hidden) return;
  const now = Date.now();
  if (now - lastPlayed < 1200) return;
  try {
    if (!player) player = new Audio(rewardSound);
    if (!player.paused) return;
    player.volume = kind === "daily" || kind === "level" ? 0.55 : 0.35;
    player.currentTime = 0;
    lastPlayed = now;
    const playing = player.play();
    if (playing?.catch) playing.catch(() => {});
  } catch (_) {}
}
