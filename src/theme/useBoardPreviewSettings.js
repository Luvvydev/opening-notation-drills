import { useEffect, useState } from "react";
import { DEFAULT_THEME, getPublicBoardAppearance } from "./boardThemes";
import { loadSettings } from "../components/openingTrainer/otStorage";

export function readBoardPreviewSettings() {
  return getPublicBoardAppearance(loadSettings(DEFAULT_THEME));
}

export default function useBoardPreviewSettings() {
  const [settings, setSettings] = useState(readBoardPreviewSettings);
  useEffect(() => {
    const sync = () => setSettings(previous => {
      const next = readBoardPreviewSettings();
      return previous.boardTheme === next.boardTheme && previous.pieceTheme === next.pieceTheme ? previous : next;
    });
    const events = ["focus", "storage", "account:synced"];
    events.forEach(event => window.addEventListener(event, sync));
    sync();
    return () => events.forEach(event => window.removeEventListener(event, sync));
  }, []);
  return settings;
}
